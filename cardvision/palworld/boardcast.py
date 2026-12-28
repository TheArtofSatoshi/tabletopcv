# SPDX-License-Identifier: Apache-2.0
"""Offline Palworld Official Card Game Boardcast replay builder.

Converts a Palworld match video (or directory of frames) + calibrated TabletopCV release into a
synchronized ``PalworldBoardcastV1`` replay JSON bundle:

* Runs ``tabletopcv`` detection, bilingual EN+JP recognition, optional ``spatial.bin`` patch
  reranking, and bidirectional ``BoardGraph`` track consolidation.
* Tracks Palworld tabletop zones (Base Pals up to 5, landscape Structures, Gears, Standing vs.
  Rested Souls, Graveyard) and per-player inferred copy counts (with portable ``PWC.`` deck codes).
* Automatically segments turns (refresh/stand-up transitions & Soul economy shifts), annotates
  play-by-play events with card rules effects, and encodes per-turn ``PWCF.<base64url>`` fork
  codes compatible with PalworldCenter's ``/play/local?fork=...`` simulator.
"""

from __future__ import annotations

import base64
import json
import math
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from cardvision.core.catalog import Catalog, load_catalog

DECK_CODE_PREFIX = "PWC."
FORK_CODE_PREFIX = "PWCF."
DECK_CODE_VERSION = 0x01
PALWORLD_DEFAULT_HOMEPAGE = "https://palworldcenter.com"

# Default two-player overhead layout matching examples/palworld-tracker/zones.ts.
DEFAULT_ZONES: dict[str, dict[str, tuple[float, float, float, float]]] = {
    "p1": {
        "base": (0.04, 0.50, 0.80, 0.77),
        "soul-area": (0.04, 0.77, 0.80, 0.98),
        "graveyard": (0.80, 0.50, 0.98, 0.74),
        "deck": (0.80, 0.74, 0.98, 0.98),
    },
    "p2": {
        "base": (0.20, 0.23, 0.96, 0.50),
        "soul-area": (0.20, 0.02, 0.96, 0.23),
        "graveyard": (0.02, 0.26, 0.20, 0.50),
        "deck": (0.02, 0.02, 0.20, 0.26),
    },
}


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _b64url_decode(text: str) -> bytes:
    pad = "=" * ((4 - len(text) % 4) % 4)
    return base64.urlsafe_b64decode((text + pad).encode("ascii"))


def _checksum_byte(data: bytes | bytearray) -> int:
    return sum(data) & 0xFF


def encode_pwc_deck_code(
    main_deck: list[str],
    soul_deck: list[str],
    metadata: dict[str, str] | None = None,
) -> str:
    """Encode a portable ``PWC.<base64url>`` deck code byte-for-byte compatible with PalworldCenter."""
    meta_pairs: list[tuple[str, str]] = []
    if metadata:
        for k, v in metadata.items():
            key = k.strip().lower()
            val = str(v)
            if not key or not val:
                continue
            if not all(0x20 <= ord(ch) <= 0x7E for ch in key):
                continue
            if len(key.encode("utf-8")) > 255 or len(val.encode("utf-8")) > 255:
                continue
            meta_pairs.append((key, val))
        meta_pairs = sorted(meta_pairs, key=lambda kv: kv[0])[:255]

    def _counts(items: list[str]) -> list[tuple[str, int]]:
        c: Counter[str] = Counter()
        for raw in items:
            num = raw.strip().upper()
            if num:
                c[num] += 1
        return sorted(c.items(), key=lambda kv: kv[0])

    buf = bytearray([DECK_CODE_VERSION, len(meta_pairs)])
    for key, val in meta_pairs:
        kb = key.encode("utf-8")
        vb = val.encode("utf-8")
        buf.append(len(kb))
        buf.extend(kb)
        buf.append(len(vb))
        buf.extend(vb)

    for section in (_counts(main_deck), _counts(soul_deck)):
        buf.append(len(section))
        for num, count in section:
            buf.append(min(count, 255))
            buf.append(len(num))
            buf.extend(ord(ch) & 0xFF for ch in num)

    buf.append(_checksum_byte(buf))
    return DECK_CODE_PREFIX + _b64url_encode(bytes(buf))


def encode_boardcast_fork_code(payload: dict[str, Any]) -> str:
    """Encode a ``PWCF.<base64url>`` board-state fork code matching PalworldCenter's ``boardcastFork.ts``."""
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    framed = raw + bytes([_checksum_byte(raw)])
    return FORK_CODE_PREFIX + _b64url_encode(framed)


def decode_boardcast_fork_code(code: str) -> dict[str, Any] | None:
    """Decode and checksum-verify a ``PWCF.<base64url>`` board-state fork code."""
    clean = "".join(code.split())
    if not clean.lower().startswith("pwcf."):
        return None
    try:
        raw = _b64url_decode(clean.split(".", 1)[1])
    except Exception:
        return None
    if len(raw) < 3:
        return None
    body, chk = raw[:-1], raw[-1]
    if _checksum_byte(body) != chk:
        return None
    try:
        doc = json.loads(body.decode("utf-8"))
    except Exception:
        return None
    if not isinstance(doc, dict) or doc.get("v") != 1:
        return None
    if not isinstance(doc.get("p"), list) or len(doc["p"]) != 2:
        return None
    if doc.get("a") not in (0, 1) or not isinstance(doc.get("t"), int) or doc["t"] < 1:
        return None
    return doc


def _point_in_box(nx: float, ny: float, rect: tuple[float, float, float, float]) -> bool:
    return rect[0] <= nx <= rect[2] and rect[1] <= ny <= rect[3]


def classify_table_zone(nx: float, ny: float, split: str = "vertical") -> tuple[str, str]:
    """Classify a normalized ``(nx, ny)`` point into ``(side, zone)``."""
    if split == "horizontal":
        side = "p1" if nx < 0.5 else "p2"
        # Side-by-side table cameras (e.g. left player = P1, right player = P2):
        # outer flanks hold Soul Area / Graveyard, center holds Base.
        rel_x = nx * 2.0 if side == "p1" else (1.0 - nx) * 2.0
        if rel_x < 0.36:
            return side, "soul-area"
        if ny > 0.78 and rel_x < 0.55:
            return side, "graveyard"
        return side, "base"

    for side in ("p1", "p2"):
        rects = DEFAULT_ZONES[side]
        for zone_name in ("soul-area", "graveyard", "deck", "base"):
            if _point_in_box(nx, ny, rects[zone_name]):
                return side, zone_name
    return ("p1" if ny >= 0.5 else "p2"), "base"


def classify_orientation(
    box: list[float] | tuple[float, float, float, float],
    kind: str,
    quad: list[list[float]] | None = None,
) -> str:
    """Return ``'stand'`` or ``'rest'`` from quad long-axis angle (falling back to box ratio)."""
    if quad and len(quad) == 4:
        p0, p1, p2, p3 = quad
        e01 = (p1[0] - p0[0], p1[1] - p0[1])
        e23 = (p2[0] - p3[0], p2[1] - p3[1])
        e12 = (p2[0] - p1[0], p2[1] - p1[1])
        e03 = (p3[0] - p0[0], p3[1] - p0[1])
        len_a = 0.5 * (math.hypot(*e01) + math.hypot(*e23))
        len_b = 0.5 * (math.hypot(*e12) + math.hypot(*e03))
        if len_a > 1.0 and len_b > 1.0 and max(len_a, len_b) / min(len_a, len_b) >= 1.05:
            dx = 0.5 * (e01[0] + e23[0]) if len_a >= len_b else 0.5 * (e12[0] + e03[0])
            dy = 0.5 * (e01[1] + e23[1]) if len_a >= len_b else 0.5 * (e12[1] + e03[1])
            adx, ady = abs(dx), abs(dy)
            if adx > ady * 1.15:
                return "stand" if kind == "structure" else "rest"
            if ady > adx * 1.15:
                return "rest" if kind == "structure" else "stand"

    w = max(1.0, float(box[2]))
    h = max(1.0, float(box[3]))
    ratio = w / h
    if kind == "structure":
        return "rest" if ratio < (1.0 / 1.08) else "stand"
    return "rest" if ratio > 1.08 else "stand"


def _card_meta_dict(catalog: Catalog, card_id: str) -> dict[str, Any]:
    if card_id in catalog:
        c = catalog.card(card_id)
        ex = dict(c.extra or {})
        kind = (c.kind or "pal").lower()
        return {
            "id": c.id,
            "name": c.name,
            "kind": kind if kind in {"pal", "structure", "gear", "event", "soul"} else "pal",
            "color": ex.get("color"),
            "cost": ex.get("cost"),
            "power": ex.get("power"),
            "durability": ex.get("durability"),
            "strike": ex.get("strike"),
            "elements": ex.get("elements") or [],
            "workSuitability": ex.get("workSuitability") or [],
            "keywords": ex.get("keywords") or [],
            "lucky": bool(ex.get("lucky", False)),
            "quick": bool(ex.get("quick", False)),
            "rulesText": ex.get("rulesText") or None,
            "nameJp": ex.get("nameJp") or None,
            "setCode": ex.get("setCode") or None,
            "rarity": ex.get("rarity") or None,
            "palworldCenterUrl": ex.get("palworldCenterUrl") or None,
            "art": c.art,
            "artUrl": ex.get("artUrl") or None,
        }
    is_soul = "SOUL" in card_id.upper()
    return {"id": card_id, "name": card_id, "kind": "soul" if is_soul else "pal"}


def _build_inferred_deck(
    counts: dict[str, int],
    catalog: Catalog,
    label: str,
    homepage: str,
) -> dict[str, Any]:
    main_entries: list[dict[str, Any]] = []
    soul_entries: list[dict[str, Any]] = []
    main_flat: list[str] = []
    soul_flat: list[str] = []

    for cid, count in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0])):
        meta = _card_meta_dict(catalog, cid)
        entry = {
            "cardId": cid,
            "name": meta["name"],
            "kind": meta["kind"],
            "count": count,
            "palworldCenterUrl": meta.get("palworldCenterUrl"),
        }
        if meta["kind"] == "soul":
            soul_entries.append(entry)
            soul_flat.extend([cid] * count)
        else:
            main_entries.append(entry)
            main_flat.extend([cid] * count)

    pwc_code = (
        encode_pwc_deck_code(main_flat, soul_flat, {"name": f"{label} (Boardcast)", "region": "en"})
        if (main_flat or soul_flat)
        else None
    )
    import_url = f"{homepage.rstrip('/')}/decks/builder?import={pwc_code}" if pwc_code else None
    lines: list[str] = []
    if main_entries:
        lines.append("// Main Deck")
        lines.extend(f"{e['count']}x {e['cardId']} {e['name']}" for e in main_entries)
    if soul_entries:
        if lines:
            lines.append("")
        lines.append("// Soul Deck")
        lines.extend(f"{e['count']}x {e['cardId']} {e['name']}" for e in soul_entries)
    return {
        "main": main_entries,
        "soul": soul_entries,
        "totalMainCopies": len(main_flat),
        "totalSoulCopies": len(soul_flat),
        "pwcCode": pwc_code,
        "palworldCenterImportUrl": import_url,
        "textList": "\n".join(lines),
    }


def _side_to_fork_compact(
    side_board: dict[str, Any],
    inferred_deck: dict[str, Any],
) -> dict[str, Any]:
    pals = [
        [c["cardId"], 1 if c["orientation"] == "rest" else 0, 0]
        for c in side_board["pals"][:5]
    ]
    structs = [
        [c["cardId"], 1 if c["orientation"] == "rest" else 0, 0]
        for c in side_board["structures"]
    ]
    gears = [
        [c["cardId"], 1 if c["orientation"] == "rest" else 0]
        for c in side_board["gears"]
    ]
    standing = min(10, int(side_board["souls"]["standing"]))
    rested = min(10 - standing, int(side_board["souls"]["rested"]))
    deck_pairs = [[e["cardId"], int(e["count"])] for e in inferred_deck["main"][:30]]
    out: dict[str, Any] = {
        "name": side_board["label"][:32],
        "life": int(side_board.get("life", 10)),
        "pals": pals,
        "structs": structs,
        "souls": [standing, rested],
    }
    if gears:
        out["gears"] = gears
    if side_board.get("graveyardSeen"):
        out["grave"] = list(side_board["graveyardSeen"][-12:])
    if deck_pairs:
        out["deck"] = deck_pairs
    return out


def build_boardcast_from_records(
    records: list[dict[str, Any]],
    catalog: Catalog,
    *,
    boardcast_id: str = "palworld-match",
    title: str = "Palworld TCG Match Replay",
    event_name: str | None = None,
    youtube_id: str | None = None,
    video_url: str | None = None,
    p1_label: str = "Player 1",
    p2_label: str = "Player 2",
    split: str = "vertical",
    min_turn_gap_sec: float = 12.0,
    sample_every_sec: float | None = None,
    homepage: str = PALWORLD_DEFAULT_HOMEPAGE,
) -> dict[str, Any]:
    """Convert ``tabletopcv infer --board-graph`` frame records into ``PalworldBoardcastV1``."""
    prev_tracks: dict[str, dict[str, Any]] = {}
    prev_souls: dict[str, tuple[int, int, int]] = {"p1": (0, 0, 0), "p2": (0, 0, 0)}
    max_copies: dict[str, dict[str, int]] = {"p1": {}, "p2": {}}
    grave_seen: dict[str, list[str]] = {"p1": [], "p2": []}
    seen_card_ids: set[str] = set()

    frame_states: list[dict[str, Any]] = []
    all_events: list[dict[str, Any]] = []

    for rec_idx, rec in enumerate(records):
        t_sec = float(rec.get("t", rec_idx * (sample_every_sec or 1.0)))
        fw = float(rec.get("analysisW") or rec.get("frameW") or 1280)
        fh = float(rec.get("analysisH") or rec.get("frameH") or 720)
        bg = rec.get("boardGraph") or {}
        tracks = bg.get("tracks") or []

        # Fallback to accepted face boxes if records came without boardGraph.
        if not tracks and rec.get("boxes"):
            tracks = [
                {
                    "trackId": f"B{b['i']}",
                    "state": "VISIBLE",
                    "box": b["box"],
                    "quad": b.get("quad"),
                    "lockedCardId": b.get("cardId"),
                    "lockedName": b.get("name"),
                }
                for b in rec["boxes"]
                if b.get("class") == "face" and b.get("accepted")
            ]

        live_ids: set[str] = set()
        side_cards: dict[str, list[dict[str, Any]]] = {"p1": [], "p2": []}
        frame_counts: dict[str, Counter[str]] = {"p1": Counter(), "p2": Counter()}
        frame_events: list[dict[str, Any]] = []
        stood_by_side: Counter[str] = Counter()

        for tr in tracks:
            state = tr.get("state")
            if state not in ("VISIBLE", "OCCLUDED_BY", "MOVING"):
                continue
            cid = tr.get("lockedCardId") or (tr.get("rawTopId") if tr.get("rawAccepted") else None)
            if not cid:
                continue
            tid = str(tr.get("trackId") or tr.get("id") or f"T{len(live_ids)}")
            live_ids.add(tid)
            seen_card_ids.add(cid)
            meta = _card_meta_dict(catalog, cid)
            box = tr.get("box") or [0, 0, 1, 1]
            quad = tr.get("quad")
            nx = (float(box[0]) + 0.5 * float(box[2])) / max(1.0, fw)
            ny = (float(box[1]) + 0.5 * float(box[3])) / max(1.0, fh)
            side, zone = classify_table_zone(nx, ny, split=split)
            orient = classify_orientation(box, meta["kind"], quad)

            card_entry = {
                "trackId": tid,
                "cardId": cid,
                "name": meta["name"],
                "kind": meta["kind"],
                "side": side,
                "zone": zone,
                "nx": nx,
                "ny": ny,
                "orientation": orient,
                "power": meta.get("power"),
                "durability": meta.get("durability"),
                "strike": meta.get("strike"),
                "rulesText": meta.get("rulesText"),
            }
            side_cards[side].append(card_entry)
            frame_counts[side][cid] += 1
            if zone == "graveyard" and cid not in grave_seen[side]:
                grave_seen[side].append(cid)

            prev = prev_tracks.get(tid)
            if prev is None:
                effect_text = meta.get("rulesText") if meta.get("rulesText") and meta["kind"] != "soul" else None
                if meta["kind"] == "pal" and zone == "base":
                    frame_events.append(
                        {
                            "tSec": round(t_sec, 2),
                            "side": side,
                            "kind": "pal_deployed",
                            "cardId": cid,
                            "cardName": meta["name"],
                            "summary": f"{side.upper()} deployed {meta['name']}",
                            **({"effectText": effect_text} if effect_text else {}),
                        }
                    )
                elif meta["kind"] == "structure" and zone == "base":
                    frame_events.append(
                        {
                            "tSec": round(t_sec, 2),
                            "side": side,
                            "kind": "structure_built",
                            "cardId": cid,
                            "cardName": meta["name"],
                            "summary": f"{side.upper()} built {meta['name']}",
                            **({"effectText": effect_text} if effect_text else {}),
                        }
                    )
                elif meta["kind"] == "gear" and zone == "base":
                    frame_events.append(
                        {
                            "tSec": round(t_sec, 2),
                            "side": side,
                            "kind": "gear_played",
                            "cardId": cid,
                            "cardName": meta["name"],
                            "summary": f"{side.upper()} equipped {meta['name']}",
                            **({"effectText": effect_text} if effect_text else {}),
                        }
                    )
                elif meta["kind"] == "event":
                    frame_events.append(
                        {
                            "tSec": round(t_sec, 2),
                            "side": side,
                            "kind": "event_cast",
                            "cardId": cid,
                            "cardName": meta["name"],
                            "summary": f"{side.upper()} played {meta['name']}",
                            **({"effectText": effect_text} if effect_text else {}),
                        }
                    )
            else:
                if prev["orientation"] != orient:
                    if orient == "stand":
                        stood_by_side[side] += 1
                    if meta["kind"] != "soul":
                        ev_doc: dict[str, Any] = {
                            "tSec": round(t_sec, 2),
                            "side": side,
                            "kind": "card_rested" if orient == "rest" else "card_stood",
                            "cardId": cid,
                            "cardName": meta["name"],
                            "summary": f"{side.upper()} {'rested' if orient == 'rest' else 'stood'} {meta['name']}",
                        }
                        if orient == "rest" and meta["kind"] == "pal":
                            ev_doc["note"] = "attack_or_rest"
                        frame_events.append(ev_doc)
            prev_tracks[tid] = card_entry

        for tid in list(prev_tracks):
            if tid not in live_ids:
                prev = prev_tracks.pop(tid)
                if prev["kind"] != "soul" and prev["zone"] == "base":
                    left_ev: dict[str, Any] = {
                        "tSec": round(t_sec, 2),
                        "side": prev["side"],
                        "kind": "card_left_board",
                        "cardId": prev["cardId"],
                        "cardName": prev["name"],
                        "summary": f"{prev['side'].upper()} {prev['name']} left Base",
                    }
                    if prev["kind"] == "pal":
                        left_ev["note"] = "ko_or_left"
                    frame_events.append(left_ev)

        for side in ("p1", "p2"):
            for cid, cnt in frame_counts[side].items():
                if cnt > max_copies[side].get(cid, 0):
                    max_copies[side][cid] = cnt

        def _make_side(side: str, label: str) -> dict[str, Any]:
            mine = side_cards[side]
            pals = [c for c in mine if c["kind"] == "pal" and c["zone"] == "base"]
            structs = [c for c in mine if c["kind"] == "structure" and c["zone"] == "base"]
            gears = [c for c in mine if c["kind"] == "gear" and c["zone"] == "base"]
            souls = [c for c in mine if c["kind"] == "soul" or c["zone"] == "soul-area"]
            standing = sum(1 for c in souls if c["orientation"] == "stand")
            rested = len(souls) - standing
            soul_tuple = (len(souls), standing, rested)
            if soul_tuple != prev_souls[side]:
                prev_souls[side] = soul_tuple
                frame_events.append(
                    {
                        "tSec": round(t_sec, 2),
                        "side": side,
                        "kind": "soul_economy_changed",
                        "cardId": None,
                        "cardName": "Soul",
                        "summary": f"{side.upper()} Souls: {standing} ready / {rested} rested ({len(souls)} total)",
                    }
                )
            grave_cards = [c for c in mine if c["zone"] == "graveyard"]
            total_power = sum(int(c["power"] or 0) for c in pals)
            standing_strike = sum(int(c["strike"] or 0) for c in pals if c["orientation"] == "stand")
            # Proximity-based Pal -> Structure assignment matching examples/palworld-tracker/zones.ts.
            pal_docs: list[dict[str, Any]] = []
            for c in pals[:5]:
                assigned_to: str | None = None
                if structs:
                    nearest = min(
                        structs,
                        key=lambda s: math.hypot(float(c["nx"]) - float(s["nx"]), float(c["ny"]) - float(s["ny"])),
                    )
                    if math.hypot(float(c["nx"]) - float(nearest["nx"]), float(c["ny"]) - float(nearest["ny"])) <= 0.14:
                        assigned_to = nearest["cardId"]
                pal_doc: dict[str, Any] = {
                    "cardId": c["cardId"],
                    "name": c["name"],
                    "orientation": c["orientation"],
                    "power": c["power"],
                    "strike": c["strike"],
                }
                if assigned_to is not None:
                    pal_doc["assignedTo"] = assigned_to
                pal_docs.append(pal_doc)
            return {
                "label": label,
                "life": 10,
                "deckRemaining": max(0, 50 - sum(v for k, v in max_copies[side].items() if "SOUL" not in k)),
                "pals": pal_docs,
                "structures": [
                    {
                        "cardId": c["cardId"],
                        "name": c["name"],
                        "orientation": c["orientation"],
                        "durability": c["durability"],
                    }
                    for c in structs
                ],
                "gears": [
                    {"cardId": c["cardId"], "name": c["name"], "orientation": c["orientation"]}
                    for c in gears
                ],
                "souls": {"total": len(souls), "standing": standing, "rested": rested},
                "graveyardTop": grave_cards[-1]["cardId"] if grave_cards else (grave_seen[side][-1] if grave_seen[side] else None),
                "graveyardSeen": list(grave_seen[side]),
                "totalPower": total_power,
                "standingStrike": standing_strike,
            }

        p1_board = _make_side("p1", p1_label)
        p2_board = _make_side("p2", p2_label)
        frame_states.append(
            {
                "tSec": round(t_sec, 2),
                "p1": p1_board,
                "p2": p2_board,
                "events": frame_events,
                "stoodBySide": dict(stood_by_side),
            }
        )

    inferred_p1 = _build_inferred_deck(max_copies["p1"], catalog, p1_label, homepage)
    inferred_p2 = _build_inferred_deck(max_copies["p2"], catalog, p2_label, homepage)

    # Automatic turn segmentation: detect refresh/stand-up or opposite-side Soul growth / deployments.
    turns: list[dict[str, Any]] = []
    if frame_states:
        current_turn = 1
        active_player = "p1"
        turn_start_idx = 0
        last_turn_t = frame_states[0]["tSec"]
        prev_soul_total = {
            "p1": frame_states[0]["p1"]["souls"]["total"],
            "p2": frame_states[0]["p2"]["souls"]["total"],
        }

        def _flush_turn(start_i: int, end_i: int, turn_num: int, active: str) -> None:
            seg = frame_states[start_i : end_i + 1]
            # Pick the richest frame inside the turn window (most non-soul cards + souls) as canonical board view.
            best = max(
                seg,
                key=lambda fs: (
                    len(fs["p1"]["pals"])
                    + len(fs["p2"]["pals"])
                    + len(fs["p1"]["structures"])
                    + len(fs["p2"]["structures"])
                    + 0.25 * (fs["p1"]["souls"]["total"] + fs["p2"]["souls"]["total"])
                ),
            )
            raw_events_with_frame: list[tuple[dict[str, Any], dict[str, Any]]] = []
            for fs in seg:
                for ev in fs["events"]:
                    tagged = {**ev, "turnNumber": turn_num}
                    raw_events_with_frame.append((tagged, fs))

            # Enrich events with subEffects, Structure assignment targets, and combat/KO target arrows.
            turn_events: list[dict[str, Any]] = []
            steps: list[dict[str, Any]] = []
            seen_step_keys: set[str] = set()
            has_non_soul_ev = any(ev["kind"] != "soul_economy_changed" for ev, _ in raw_events_with_frame)

            for ev_idx, (ev, fs) in enumerate(raw_events_with_frame):
                targets: list[dict[str, Any]] = []
                sub_effects: list[str] = []
                if ev.get("effectText"):
                    for line in str(ev["effectText"]).splitlines():
                        clean = line.strip()
                        if clean:
                            sub_effects.append(clean)

                side = ev["side"]
                cid = ev.get("cardId")
                if ev["kind"] in ("pal_deployed", "card_rested") and cid:
                    for pal in fs[side]["pals"]:
                        if pal["cardId"] == cid and pal.get("assignedTo"):
                            st_id = pal["assignedTo"]
                            st_name = next((s["name"] for s in fs[side]["structures"] if s["cardId"] == st_id), st_id)
                            targets.append(
                                {
                                    "side": side,
                                    "cardId": st_id,
                                    "cardName": st_name,
                                    "zone": "structure",
                                    "kind": "assign",
                                    "badge": "Assigned",
                                }
                            )
                            sub_effects.append(f"Assigned to {st_name}")
                            break

                if (ev.get("note") == "attack_or_rest" or ev["kind"] == "event_cast") and cid:
                    opp = "p2" if side == "p1" else "p1"
                    meta = _card_meta_dict(catalog, cid)
                    dmg_tag = f"−{meta['power']} · KO" if meta.get("power") else "KO"
                    seen_ko: set[str] = set()
                    for later_ev, _ in raw_events_with_frame[ev_idx + 1 :]:
                        if float(later_ev["tSec"]) - float(ev["tSec"]) > 12.0:
                            break
                        later_cid = later_ev.get("cardId")
                        if (
                            later_ev["side"] == opp
                            and later_ev.get("note") == "ko_or_left"
                            and later_cid
                            and later_cid not in seen_ko
                        ):
                            seen_ko.add(later_cid)
                            targets.append(
                                {
                                    "side": opp,
                                    "cardId": later_cid,
                                    "cardName": later_ev.get("cardName"),
                                    "zone": "pal",
                                    "kind": "ko",
                                    "badge": dmg_tag,
                                }
                            )
                            sub_effects.append(f"{later_ev.get('cardName') or later_cid} knocked out / left Base")

                enriched = {
                    **ev,
                    **({"targets": targets} if targets else {}),
                    **({"subEffects": sub_effects} if sub_effects else {}),
                }
                turn_events.append(enriched)
                all_events.append(enriched)

                if has_non_soul_ev and enriched["kind"] == "soul_economy_changed":
                    continue
                step_key = f"{fs['tSec']}:{enriched['kind']}:{cid or ''}"
                if step_key not in seen_step_keys and len(steps) < 16:
                    seen_step_keys.add(step_key)
                    step_doc: dict[str, Any] = {
                        "stepIndex": len(steps),
                        "tSec": enriched["tSec"],
                        "side": side,
                        "headline": enriched["summary"],
                        "eventIndex": ev_idx,
                        "actingCardId": cid,
                        "actingSide": side,
                        "p1": fs["p1"],
                        "p2": fs["p2"],
                    }
                    if targets:
                        step_doc["targets"] = targets
                    if sub_effects:
                        step_doc["subEffects"] = sub_effects
                    steps.append(step_doc)

            featured_card_ids: list[str] = []

            def _add_featured(card_id: str | None) -> None:
                if not card_id or "SOUL" in card_id.upper():
                    return
                if len(featured_card_ids) >= 3 or card_id in featured_card_ids:
                    return
                featured_card_ids.append(card_id)

            for ev in turn_events:
                if ev["kind"] in ("pal_deployed", "structure_built", "event_cast") or ev.get("note") == "attack_or_rest":
                    _add_featured(ev.get("cardId"))
            other_side = "p2" if active == "p1" else "p1"
            for pal in best[active]["pals"]:
                _add_featured(pal["cardId"])
            for st in best[active]["structures"]:
                _add_featured(st["cardId"])
            for pal in best[other_side]["pals"]:
                _add_featured(pal["cardId"])

            t_start = seg[0]["tSec"]
            t_end = seg[-1]["tSec"]
            src_tag = f"{youtube_id or boardcast_id}@{int(best['tSec'])}"
            p1_c = _side_to_fork_compact(best["p1"], inferred_p1)
            p2_c = _side_to_fork_compact(best["p2"], inferred_p2)

            p1_payload = {"v": 1, "t": turn_num, "a": 0 if active == "p1" else 1, "n": 0, "src": src_tag, "p": [p1_c, p2_c]}
            p2_payload = {"v": 1, "t": turn_num, "a": 0 if active == "p2" else 1, "n": 0, "src": src_tag, "p": [p2_c, p1_c]}
            fork_p1_code = encode_boardcast_fork_code(p1_payload)
            fork_p2_code = encode_boardcast_fork_code(p2_payload)
            base_play = f"{homepage.rstrip('/')}/play/local?fork="
            turn_doc: dict[str, Any] = {
                "turnNumber": turn_num,
                "activePlayer": active,
                "tStartSec": t_start,
                "tEndSec": t_end,
                "snapshotSec": best["tSec"],
                "timeOfDay": "day",
                "p1": best["p1"],
                "p2": best["p2"],
                "events": turn_events,
                "forkP1Code": fork_p1_code,
                "forkP2Code": fork_p2_code,
                "forkP1Url": f"{base_play}{fork_p1_code}",
                "forkP2Url": f"{base_play}{fork_p2_code}",
            }
            if steps:
                turn_doc["steps"] = steps
            if featured_card_ids:
                turn_doc["featuredCardIds"] = featured_card_ids
            turns.append(turn_doc)

        for idx in range(1, len(frame_states)):
            fs = frame_states[idx]
            dt = fs["tSec"] - last_turn_t
            other = "p2" if active_player == "p1" else "p1"
            other_deployed = any(
                ev["side"] == other and ev["kind"] in ("pal_deployed", "structure_built", "event_cast")
                for ev in fs["events"]
            )
            other_stood = fs["stoodBySide"].get(other, 0) >= 1
            other_soul_grew = fs[other]["souls"]["total"] > prev_soul_total[other]

            if dt >= min_turn_gap_sec and (other_stood or other_soul_grew or other_deployed):
                _flush_turn(turn_start_idx, idx - 1, current_turn, active_player)
                current_turn += 1
                active_player = other
                turn_start_idx = idx
                last_turn_t = fs["tSec"]
            prev_soul_total["p1"] = max(prev_soul_total["p1"], fs["p1"]["souls"]["total"])
            prev_soul_total["p2"] = max(prev_soul_total["p2"], fs["p2"]["souls"]["total"])

        _flush_turn(turn_start_idx, len(frame_states) - 1, current_turn, active_player)

    cards_index = {cid: _card_meta_dict(catalog, cid) for cid in sorted(seen_card_ids)}
    duration_sec = frame_states[-1]["tSec"] if frame_states else 0.0
    source_doc: dict[str, Any] = {
        "type": "youtube" if youtube_id else ("video" if video_url else "frames"),
        "durationSec": duration_sec,
    }
    if youtube_id:
        source_doc["youtubeId"] = youtube_id
    if video_url:
        source_doc["videoUrl"] = video_url
    if sample_every_sec is not None:
        source_doc["sampleEverySec"] = sample_every_sec

    return {
        "schemaVersion": 1,
        "kind": "palworld-boardcast",
        "id": boardcast_id,
        "title": title,
        **({"event": event_name} if event_name else {}),
        "source": source_doc,
        "players": {"p1": p1_label, "p2": p2_label},
        "turns": turns,
        "events": all_events,
        "inferredDecks": {"p1": inferred_p1, "p2": inferred_p2},
        "cards": cards_index,
    }


@dataclass(frozen=True)
class BoardcastBuildSummary:
    out_path: Path
    frames: int
    turns: int
    events: int
    distinct_cards: int


def generate_boardcast_from_jsonl(
    jsonl_path: Path,
    catalog_path: Path,
    out_path: Path,
    *,
    boardcast_id: str | None = None,
    title: str = "Palworld TCG Match Replay",
    event_name: str | None = None,
    youtube_id: str | None = None,
    video_url: str | None = None,
    p1_label: str = "Player 1",
    p2_label: str = "Player 2",
    split: str = "vertical",
    min_turn_gap_sec: float = 12.0,
    sample_every_sec: float | None = None,
    homepage: str = PALWORLD_DEFAULT_HOMEPAGE,
) -> BoardcastBuildSummary:
    """Build and write a ``PalworldBoardcastV1`` JSON file from ``tabletopcv infer --board-graph`` JSONL."""
    catalog = load_catalog(catalog_path)
    records = [
        json.loads(line)
        for line in jsonl_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    doc = build_boardcast_from_records(
        records,
        catalog,
        boardcast_id=boardcast_id or out_path.stem,
        title=title,
        event_name=event_name,
        youtube_id=youtube_id,
        video_url=video_url,
        p1_label=p1_label,
        p2_label=p2_label,
        split=split,
        min_turn_gap_sec=min_turn_gap_sec,
        sample_every_sec=sample_every_sec,
        homepage=homepage,
    )
    out_resolved = out_path.resolve()
    out_resolved.parent.mkdir(parents=True, exist_ok=True)
    out_resolved.write_text(json.dumps(doc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return BoardcastBuildSummary(
        out_path=out_resolved,
        frames=len(records),
        turns=len(doc["turns"]),
        events=len(doc["events"]),
        distinct_cards=len(doc["cards"]),
    )
