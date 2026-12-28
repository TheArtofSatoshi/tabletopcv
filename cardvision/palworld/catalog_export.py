# SPDX-License-Identifier: Apache-2.0
"""Export Palworld Official Card Game data into a TabletopCV catalog.

Reads ``sets.json``, ``cards.json``, and ``printings.json`` (as structured in
PalworldCenter's ``src/db/seeds/`` directory) and produces a validated TabletopCV
``catalog.json`` with:

* ``"identity": "printing"`` — parallels, reprints, all Soul art variants, and
  bilingual EN/JP equivalents link directly to their canonical base card via
  ``printingOf``, while mechanically distinct cards that share a name (such as
  different printings with different Power or abilities) stay distinct identities.
* ``kinds`` tuned for Palworld TCG — ``structure`` cards marked ``landscape``,
  ``foilProbability`` per card type, ``dice`` on Pals and Structures, and board
  slot mapping for synthetic scene generation.
* ``facets`` for the TabletopCV labeling tool (color, element, cost, set, rarity,
  language).
* Rich ``extra`` metadata on every card (stats, elements, work suitability,
  keywords, clean formatted rules text, JP name, and PalworldCenter URLs) used
  by rich tooltip viewers and the Palworld broadcast/match tracker.
"""

from __future__ import annotations

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from cardvision.core.catalog import IDENTITY_PRINTING, parse_catalog

PALWORLD_HOMEPAGE = "https://palworldcenter.com"

PALWORLD_TWITCH_CATEGORIES: tuple[str, ...] = (
    "Palworld Official Card Game",
    "Palworld",
)

PALWORLD_YOUTUBE_PATTERNS: tuple[str, ...] = (
    "Palworld TCG",
    "Palworld Official Card Game",
    "Palworld Card Game",
    "Palworld OCG",
    "パルワールド カードゲーム",
    "パルワールドTCG",
)

# Palworld-specific kind settings for TabletopCV composites, augmentation, and labeling.
PALWORLD_KINDS: dict[str, Any] = {
    "landscape": ["structure"],
    "foilProbability": {
        "pal": 0.25,
        "structure": 0.15,
        "gear": 0.15,
        "event": 0.15,
        "soul": 0.2,
    },
    "dice": ["pal", "structure"],
    "board": {
        "leader": "pal",
        "unit": "pal",
        "attachment": "gear",
        "resource": "soul",
    },
    "boost": {"shareKind": "structure", "share": 0.15},
}

PALWORLD_FACETS: list[dict[str, Any]] = [
    {"key": "color", "label": "Color", "values": ["Red", "Blue", "Green", "Purple", "Colorless"]},
    {
        "key": "element",
        "label": "Element",
        "values": ["Neutral", "Fire", "Water", "Grass", "Electric", "Dark", "Dragon", "Ground", "Ice"],
    },
    {"key": "cost", "label": "Cost", "type": "number"},
    {"key": "set", "label": "Set"},
    {"key": "rarity", "label": "Rarity"},
    {"key": "language", "label": "Language", "values": ["en", "jp"]},
]

# Known prototype cards whose source seed mislabels a landscape Structure as gear.
_LANDSCAPE_STRUCTURE_OVERRIDES = frozenset({"PROMO-NFS-012"})

# Demo-deck prototype cards ("NOT FOR TOURNAMENT USAGE") whose artwork matches a released
# tournament card. Linking them to the released canonical printing prevents them from competing
# against tournament printings during margin gating (e.g. PROMO-NFS-008 vs EBP01-026).
# PROMO-NFS-009, 011, and 012 have distinct prototype art and remain independent identities.
_PROTOTYPE_CANONICAL_TARGETS: dict[str, str] = {
    "PROMO-NFS-001": "ETD01-023",
    "PROMO-NFS-002": "ETD02-023",
    "PROMO-NFS-003": "ETD01-004",
    "PROMO-NFS-004": "ETD01-001",
    "PROMO-NFS-005": "EBP01-028",
    "PROMO-NFS-006": "EBP01-025",
    "PROMO-NFS-007": "ETD02-024",
    "PROMO-NFS-008": "EBP01-026",
    "PROMO-NFS-013": "EBP01-020",
    "PROMO-NFS-014": "EBP01-016",
    "PROMO-NFS-015": "ETD01-010",
}

# Variant suffix pattern matching official Palworld parallel/foil collector suffixes.
_PARALLEL_BASE_RE = re.compile(r"^([A-Z0-9]+-\d+)(?:TSP|TSR|SSP|SSS|OSR|SR|SP|PR|S)$")

_PREFIX_TOKENS: tuple[tuple[str, str], ...] = (
    ("CONT@", "[CONT] "),
    ("ACT@", "[ACT] "),
    ("AUTO@", "[AUTO] "),
    ("1Turn@", "[1/Turn] "),
    ("Hand@", "[Hand] "),
    ("Quick@", "[Quick] "),
    ("OnDeploy@", "[On Deploy] "),
    ("OnAssign@", "[On Assign] "),
    ("OnAttack@", "[On Attack] "),
)

_INLINE_TOKENS: tuple[tuple[str, str], ...] = (
    ("Power@", "Power "),
    ("Durability@", "Durability "),
    ("Strike@", "Strike "),
    ("Damage@", "Damage "),
    ("Material@", "Material "),
    ("Ingredient@", "Ingredient "),
    ("Dragon@", "Dragon "),
)

_VALID_ELEMENTS = frozenset(
    {"Neutral", "Fire", "Water", "Grass", "Electric", "Dark", "Dragon", "Ground", "Ice"}
)


@dataclass(frozen=True)
class PalworldExportSummary:
    """Counts produced by :func:`export_palworld_catalog`."""

    out_path: Path
    total_cards: int
    en_cards: int
    jp_cards: int
    canonical_identities: int
    linked_printings: int
    landscape_cards: int
    soul_cards: int
    jp_linked_to_en: int
    jp_only_identities: int


def format_rules_text(raw: str | None) -> str:
    """Convert Palworld TCG ``@`` icon tokens into clean, human-readable rules prose."""
    if not raw:
        return ""
    lines: list[str] = []
    for raw_line in raw.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        for token, replacement in _PREFIX_TOKENS:
            line = line.replace(token, replacement)
        for token, replacement in _INLINE_TOKENS:
            line = line.replace(token, replacement)
        # Clean up spacing before punctuation or +/- signs introduced by inline tokens.
        line = re.sub(r"\s+([.,;:!?）)」』〉】])", r"\1", line)
        line = re.sub(r"Power\s+([+-]\d)", r"Power \1", line)
        line = re.sub(r"Durability\s+([+-]\d)", r"Durability \1", line)
        line = re.sub(r"Strike\s+([+-]\d)", r"Strike \1", line)
        line = re.sub(r"[ \t]{2,}", " ", line).strip()
        lines.append(line)
    return "\n".join(lines)


def _norm_ws(text: str | None) -> str:
    if not text:
        return ""
    return re.sub(r"\s+", " ", text).strip()


def _effective_hp(card: Mapping[str, Any]) -> int | None:
    power = card.get("power")
    if power is not None:
        return int(power)
    durability = card.get("durability")
    if durability is not None:
        return int(durability)
    return None


def _parse_elements(raw_element: str | None) -> list[str]:
    if not raw_element:
        return []
    out: list[str] = []
    for part in raw_element.split("|"):
        cleaned = part.strip()
        if cleaned in _VALID_ELEMENTS and cleaned not in out:
            out.append(cleaned)
    return out


def _effective_kind(card: Mapping[str, Any]) -> str:
    cn = str(card["cardNumber"])
    if cn in _LANDSCAPE_STRUCTURE_OVERRIDES:
        return "structure"
    raw_kind = str(card.get("cardType") or "pal").strip().lower()
    return raw_kind if raw_kind in {"pal", "structure", "gear", "event", "soul"} else "pal"


def _stats_signature(card: Mapping[str, Any]) -> tuple[Any, ...]:
    return (
        _effective_kind(card),
        card.get("color"),
        card.get("cost"),
        _effective_hp(card),
        card.get("strike"),
    )


def _strip_parallel_suffix(card_number: str) -> str | None:
    match = _PARALLEL_BASE_RE.match(card_number)
    return match.group(1) if match else None


def _relative_art_path(image_url: str | None) -> str | None:
    if not image_url:
        return None
    clean = image_url.strip()
    if clean.startswith("/images/cards/"):
        return clean[len("/images/cards/") :]
    return clean.lstrip("/")


def _set_priority(set_code: str, is_parallel: bool) -> tuple[int, int, str]:
    """Lower tuple sorts first when choosing the canonical base printing of a card."""
    parallel_rank = 1 if is_parallel else 0
    if set_code.startswith(("EBP", "ETD", "ESCS", "EX")):
        set_rank = 0
    elif set_code.startswith("PR"):
        set_rank = 1
    elif set_code == "PROMO-NFS":
        set_rank = 3
    elif set_code.startswith(("BP", "TD", "SS")):
        set_rank = 2
    else:
        set_rank = 2
    return (parallel_rank, set_rank, set_code)


def resolve_seeds_dir(source_dir: Path) -> Path:
    """Accept either a PalworldCenter repo root or a direct ``seeds/`` directory."""
    resolved = source_dir.resolve()
    if (resolved / "cards.json").is_file() and (resolved / "sets.json").is_file():
        return resolved
    nested = resolved / "src" / "db" / "seeds"
    if (nested / "cards.json").is_file() and (nested / "sets.json").is_file():
        return nested
    raise FileNotFoundError(
        f"cannot find PalworldCenter seed files (sets.json, cards.json, printings.json) under {source_dir}"
    )


def build_palworld_catalog_document(
    sets_data: list[dict[str, Any]],
    cards_data: list[dict[str, Any]],
    printings_data: list[dict[str, Any]],
    *,
    region: str = "all",
    include_prototypes: bool = True,
    art_base_url: str | None = PALWORLD_HOMEPAGE,
) -> tuple[dict[str, Any], dict[str, int]]:
    """Build a validated TabletopCV catalog dict and summary counts from PalworldCenter seed lists."""
    if region not in {"all", "en", "jp"}:
        raise ValueError(f"region must be 'all', 'en', or 'jp' (got {region!r})")

    sets_by_id = {int(s["id"]): s for s in sets_data}
    printing_by_card_id = {int(p["cardId"]): p for p in printings_data}

    # Filter records by requested region and prototype inclusion.
    selected: list[dict[str, Any]] = []
    for card in cards_data:
        set_row = sets_by_id[int(card["setId"])]
        set_region = str(set_row.get("region") or "en").lower()
        set_code = str(set_row["code"])
        if region != "all" and set_region != region:
            continue
        if not include_prototypes and set_code == "PROMO-NFS":
            continue
        selected.append(card)

    en_rows = [c for c in selected if str(sets_by_id[int(c["setId"])]["region"]).lower() == "en"]
    jp_rows = [c for c in selected if str(sets_by_id[int(c["setId"])]["region"]).lower() == "jp"]

    en_by_cn = {str(c["cardNumber"]): c for c in en_rows}
    jp_by_cn = {str(c["cardNumber"]): c for c in jp_rows}

    # 1. Pick canonical Soul card id (ESOUL-001 when EN is included, else SOUL-001 / first soul).
    soul_canonical: str | None = None
    if "ESOUL-001" in en_by_cn:
        soul_canonical = "ESOUL-001"
    elif "SOUL-001" in jp_by_cn:
        soul_canonical = "SOUL-001"
    else:
        for row in selected:
            if _effective_kind(row) == "soul":
                soul_canonical = str(row["cardNumber"])
                break

    # 2. Resolve canonical EN roots (non-prototype EN cards with matching name + stats share one root).
    en_root_by_cn: dict[str, str] = {}
    en_root_by_name_sig: dict[tuple[str, tuple[Any, ...]], str] = {}
    en_sorted = sorted(
        en_rows,
        key=lambda c: (
            _set_priority(str(sets_by_id[int(c["setId"])]["code"]), bool(printing_by_card_id[int(c["id"])].get("isParallel"))),
            str(c["cardNumber"]),
        ),
    )
    for row in en_sorted:
        cn = str(row["cardNumber"])
        set_code = str(sets_by_id[int(row["setId"])]["code"])
        kind = _effective_kind(row)
        if kind == "soul" and soul_canonical is not None:
            en_root_by_cn[cn] = soul_canonical
            continue
        if set_code == "PROMO-NFS":
            target_cn = _PROTOTYPE_CANONICAL_TARGETS.get(cn)
            if target_cn and target_cn in en_root_by_cn:
                en_root_by_cn[cn] = en_root_by_cn[target_cn]
            else:
                en_root_by_cn[cn] = cn
            continue
        base_cn = _strip_parallel_suffix(cn)
        if base_cn and base_cn in en_root_by_cn and en_by_cn[base_cn]["name"] == row["name"]:
            en_root_by_cn[cn] = en_root_by_cn[base_cn]
            continue
        key = (_norm_ws(str(row["name"])), _stats_signature(row))
        existing_root = en_root_by_name_sig.get(key)
        if existing_root is not None:
            en_root_by_cn[cn] = existing_root
        else:
            en_root_by_cn[cn] = cn
            en_root_by_name_sig[key] = cn

    # Build lookup from normalized Japanese name -> EN canonical root candidates.
    en_roots_by_jpname: dict[str, list[dict[str, Any]]] = {}
    for row in en_sorted:
        set_code = str(sets_by_id[int(row["setId"])]["code"])
        if set_code == "PROMO-NFS" or _effective_kind(row) == "soul":
            continue
        nj = _norm_ws(row.get("nameJp"))
        if nj:
            en_roots_by_jpname.setdefault(nj, []).append(row)

    # 3. Resolve JP rows -> EN canonical root when matched, else JP canonical root.
    jp_root_by_cn: dict[str, str] = {}
    jp_linked_to_en = 0
    jp_only_roots: set[str] = set()
    jp_root_by_name_sig: dict[tuple[str, tuple[Any, ...]], str] = {}

    jp_sorted = sorted(
        jp_rows,
        key=lambda c: (
            1 if str(sets_by_id[int(c["setId"])]["code"]) == "PR2026-JP" else 0,
            _set_priority(str(sets_by_id[int(c["setId"])]["code"]), bool(printing_by_card_id[int(c["id"])].get("isParallel"))),
            str(c["cardNumber"]),
        ),
    )
    jp_en_root_by_name_sig: dict[tuple[str, tuple[Any, ...]], str] = {}

    for row in jp_sorted:
        cn = str(row["cardNumber"])
        set_code = str(sets_by_id[int(row["setId"])]["code"])
        kind = _effective_kind(row)
        if kind == "soul" and soul_canonical is not None:
            jp_root_by_cn[cn] = soul_canonical
            if soul_canonical in en_by_cn:
                jp_linked_to_en += 1
            continue

        matched_en_root: str | None = None
        if region == "all":
            # (a) Non-promo JP sets correspond directly to EN via 'E' + cardNumber (or 'E' + baseNumber).
            if set_code != "PR2026-JP":
                for candidate_cn in (f"E{cn}", f"E{_strip_parallel_suffix(cn)}" if _strip_parallel_suffix(cn) else None):
                    if candidate_cn and candidate_cn in en_by_cn:
                        en_card = en_by_cn[candidate_cn]
                        if _stats_signature(en_card) == _stats_signature(row):
                            matched_en_root = en_root_by_cn[candidate_cn]
                            break

            # (b) Match by normalized JP name + identical stats (handles JP promos whose numbering differs).
            if matched_en_root is None:
                nj = _norm_ws(row.get("name"))
                for en_card in en_roots_by_jpname.get(nj, ()):
                    if _stats_signature(en_card) == _stats_signature(row):
                        matched_en_root = en_root_by_cn[str(en_card["cardNumber"])]
                        break

            # (c) Match JP promos via an already-linked JP base printing when the EN seed omits nameJp.
            if matched_en_root is None:
                jp_key = (_norm_ws(str(row["name"])), _stats_signature(row))
                matched_en_root = jp_en_root_by_name_sig.get(jp_key)

        if matched_en_root is not None:
            jp_root_by_cn[cn] = matched_en_root
            jp_en_root_by_name_sig.setdefault((_norm_ws(str(row["name"])), _stats_signature(row)), matched_en_root)
            jp_linked_to_en += 1
            continue

        # JP-only card (or jp-only export): link JP parallels/reprints to their own JP canonical root.
        base_cn = _strip_parallel_suffix(cn)
        if base_cn and base_cn in jp_root_by_cn and jp_by_cn[base_cn]["name"] == row["name"]:
            jp_root_by_cn[cn] = jp_root_by_cn[base_cn]
            continue
        key = (_norm_ws(str(row["name"])), _stats_signature(row))
        existing_jp_root = jp_root_by_name_sig.get(key)
        if existing_jp_root is not None:
            jp_root_by_cn[cn] = existing_jp_root
        else:
            jp_root_by_cn[cn] = cn
            jp_root_by_name_sig[key] = cn
            jp_only_roots.add(cn)

    all_roots = {**en_root_by_cn, **jp_root_by_cn}
    all_by_cn = {**en_by_cn, **jp_by_cn}

    # Emit cards in deterministic order: EN first (canonical bases first), then JP.
    ordered_rows = [*en_rows, *jp_rows]
    catalog_cards: list[dict[str, Any]] = []
    landscape_count = 0
    soul_count = 0
    linked_count = 0

    for row in ordered_rows:
        cn = str(row["cardNumber"])
        set_row = sets_by_id[int(row["setId"])]
        set_code = str(set_row["code"])
        set_name = str(set_row["name"])
        lang = str(set_row.get("region") or "en").lower()
        printing = printing_by_card_id[int(row["id"])]
        kind = _effective_kind(row)
        if kind == "structure":
            landscape_count += 1
        if kind == "soul":
            soul_count += 1

        root_cn = all_roots[cn]
        printing_of: str | None = None if root_cn == cn else root_cn
        if printing_of is not None:
            linked_count += 1

        # Display name & rules: when a JP printing or linked demo prototype maps to a canonical
        # EN card, surface the canonical EN name and rules text while keeping printing details in extra.
        root_row = all_by_cn[root_cn]
        use_root_text = (lang == "jp" and root_cn in en_by_cn) or (
            set_code == "PROMO-NFS" and printing_of is not None
        )
        display_name = str(root_row["name"]) if use_root_text else str(row["name"])

        elements = _parse_elements(row.get("element"))
        work_suitability = [str(w) for w in (row.get("workSuitability") or []) if str(w).strip()]
        keywords = [str(k) for k in (row.get("keywords") or []) if str(k).strip()]
        raw_rules = str(row.get("rulesText") or "")
        en_rules_raw = str(root_row.get("rulesText") or "") if use_root_text else raw_rules
        formatted_rules = format_rules_text(en_rules_raw)
        is_quick = bool("Quick@" in en_rules_raw or "Interrupt" in keywords)

        power_val = int(row["power"]) if (row.get("power") is not None and kind != "structure") else None
        durability_val = _effective_hp(row) if kind == "structure" else (
            int(row["durability"]) if row.get("durability") is not None else None
        )
        strike_val = int(row["strike"]) if row.get("strike") is not None else None
        cost_val = int(row["cost"]) if row.get("cost") is not None else None
        color_val = str(row["color"]) if row.get("color") else None
        rarity_val = str(printing.get("rarity") or "")
        image_url = printing.get("imageUrl")
        rel_art = _relative_art_path(image_url)
        slug = str(row.get("slug") or "")
        base_url = art_base_url.rstrip("/") if art_base_url else None

        facets: dict[str, Any] = {"set": set_code, "language": lang}
        if color_val in {"Red", "Blue", "Green", "Purple", "Colorless"}:
            facets["color"] = color_val
        if elements:
            facets["element"] = elements
        if cost_val is not None:
            facets["cost"] = cost_val
        if rarity_val:
            facets["rarity"] = rarity_val

        extra: dict[str, Any] = {
            "cardNumber": cn,
            "setCode": set_code,
            "setName": set_name,
            "rarity": rarity_val or None,
            "language": lang,
            "isParallel": bool(printing.get("isParallel", False)),
            "color": color_val,
            "elements": elements,
            "cost": cost_val,
            "power": power_val,
            "durability": durability_val,
            "strike": strike_val,
            "lucky": bool(row.get("lucky", False)),
            "quick": is_quick,
            "workSuitability": work_suitability,
            "keywords": keywords,
            "rulesText": formatted_rules,
            "nameJp": row.get("nameJp") or (row["name"] if lang == "jp" else None),
            "slug": slug or None,
            "palworldCenterUrl": f"{base_url}/cards/{slug}" if (base_url and slug) else None,
            "artUrl": f"{base_url}{image_url}" if (base_url and image_url) else None,
        }

        catalog_cards.append(
            {
                "id": cn,
                "name": display_name,
                "kind": kind,
                "printingOf": printing_of,
                "art": rel_art,
                "facets": facets,
                "extra": extra,
            }
        )

    locale = "en" if region in {"all", "en"} else "ja"
    document: dict[str, Any] = {
        "game": "palworld",
        "locale": locale,
        "identity": IDENTITY_PRINTING,
        "kinds": PALWORLD_KINDS,
        "facets": PALWORLD_FACETS,
        "cards": catalog_cards,
    }

    # Validate strictly against TabletopCV's catalog schema before returning.
    parsed = parse_catalog(document, source="palworld-catalog.json")
    counts = {
        "total_cards": len(parsed.cards),
        "en_cards": len(en_rows),
        "jp_cards": len(jp_rows),
        "canonical_identities": len(set(parsed.identities().values())),
        "linked_printings": linked_count,
        "landscape_cards": landscape_count,
        "soul_cards": soul_count,
        "jp_linked_to_en": jp_linked_to_en,
        "jp_only_identities": len(jp_only_roots),
    }
    return document, counts


def export_palworld_catalog(
    source_dir: Path,
    out_path: Path,
    *,
    region: str = "all",
    include_prototypes: bool = True,
    art_base_url: str | None = PALWORLD_HOMEPAGE,
    overwrite: bool = False,
) -> PalworldExportSummary:
    """Export PalworldCenter seed JSON files to a validated TabletopCV ``catalog.json``."""
    out_resolved = out_path.resolve()
    if out_resolved.exists() and not overwrite:
        raise FileExistsError(f"{out_resolved} already exists (pass --overwrite to replace)")

    seeds_dir = resolve_seeds_dir(source_dir)
    sets_data = json.loads((seeds_dir / "sets.json").read_text(encoding="utf-8"))
    cards_data = json.loads((seeds_dir / "cards.json").read_text(encoding="utf-8"))
    printings_data = json.loads((seeds_dir / "printings.json").read_text(encoding="utf-8"))

    document, counts = build_palworld_catalog_document(
        sets_data,
        cards_data,
        printings_data,
        region=region,
        include_prototypes=include_prototypes,
        art_base_url=art_base_url,
    )

    out_resolved.parent.mkdir(parents=True, exist_ok=True)
    out_resolved.write_text(json.dumps(document, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return PalworldExportSummary(
        out_path=out_resolved,
        **counts,
    )
