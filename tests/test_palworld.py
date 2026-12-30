# SPDX-License-Identifier: Apache-2.0
"""Tests for Palworld Official Card Game catalog export, identity linking, and rules formatting."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from cardvision import cli
from cardvision.core.catalog import IDENTITY_PRINTING, load_catalog, parse_catalog
from cardvision.palworld.catalog_export import (
    PALWORLD_HOMEPAGE,
    PALWORLD_TWITCH_CATEGORIES,
    PALWORLD_YOUTUBE_PATTERNS,
    build_palworld_catalog_document,
    export_palworld_catalog,
    format_rules_text,
)


def _sample_seeds():
    sets = [
        {"id": 1, "code": "ETD01", "name": "Dawn of Palpagos Red・Blue", "region": "en", "type": "trial"},
        {"id": 2, "code": "EBP01", "name": "Dawn of Palpagos", "region": "en", "type": "booster"},
        {"id": 3, "code": "ETD03", "name": "Eternal Ascent Red・Green", "region": "en", "type": "trial"},
        {"id": 4, "code": "BP01", "name": "Dawn of Palpagos (JP)", "region": "jp", "type": "booster"},
        {"id": 5, "code": "PR2026-JP", "name": "PR Cards (2026) (JP)", "region": "jp", "type": "promo"},
        {"id": 6, "code": "PROMO-NFS", "name": "Palworld Prototype Cards", "region": "en", "type": "promo"},
    ]
    cards = [
        # Canonical Soul (EN) + extra Soul variant (EN) + Soul (JP)
        {
            "id": 1,
            "setId": 1,
            "cardNumber": "ESOUL-001",
            "name": "Soul",
            "nameJp": "ソウル",
            "slug": "esoul-001-soul",
            "cardType": "soul",
            "color": None,
            "cost": None,
            "power": None,
            "durability": None,
            "strike": None,
            "element": None,
            "lucky": False,
            "keywords": None,
            "workSuitability": None,
            "rulesText": "(During your turn, you may rest 3 souls once during the main phase to draw 1 card.)",
        },
        {
            "id": 2,
            "setId": 1,
            "cardNumber": "ESOUL-002",
            "name": "Soul",
            "nameJp": "ソウル",
            "slug": "esoul-002-soul",
            "cardType": "soul",
            "color": None,
            "cost": None,
            "power": None,
            "durability": None,
            "strike": None,
            "element": None,
            "lucky": False,
            "keywords": None,
            "workSuitability": None,
            "rulesText": "(During your turn, you may rest 3 souls once during the main phase to draw 1 card.)",
        },
        {
            "id": 3,
            "setId": 4,
            "cardNumber": "SOUL-001",
            "name": "ソウル",
            "nameJp": "ソウル",
            "slug": "soul-001",
            "cardType": "soul",
            "color": None,
            "cost": None,
            "power": None,
            "durability": None,
            "strike": None,
            "element": None,
            "lucky": False,
            "keywords": None,
            "workSuitability": None,
            "rulesText": "",
        },
        # Mechanically distinct cards sharing the SAME name (must NOT merge!)
        {
            "id": 10,
            "setId": 2,
            "cardNumber": "EBP01-011",
            "name": "Rooby – Brave Sparks",
            "nameJp": "勇気の炎 – ルビー",
            "slug": "ebp01-011-rooby",
            "cardType": "pal",
            "color": "Red",
            "cost": 2,
            "power": 200,
            "durability": None,
            "strike": 1,
            "element": "Fire",
            "lucky": False,
            "keywords": ["Serious"],
            "workSuitability": ["Kindling"],
            "rulesText": "AUTO@Serious 400 (OnAssign@Choose 1 Pal, and it gets Power@+400 until end of turn.)",
        },
        {
            "id": 11,
            "setId": 3,
            "cardNumber": "ETD03-002",
            "name": "Rooby – Brave Sparks",
            "nameJp": None,
            "slug": "etd03-002-rooby",
            "cardType": "pal",
            "color": "Red",
            "cost": 2,
            "power": 300,
            "durability": None,
            "strike": 1,
            "element": "Fire",
            "lucky": True,
            "keywords": [],
            "workSuitability": ["Kindling"],
            "rulesText": "",
        },
        # Parallel EN printing + matching JP base + matching JP parallel
        {
            "id": 12,
            "setId": 2,
            "cardNumber": "EBP01-011SR",
            "name": "Rooby – Brave Sparks",
            "nameJp": "勇気の炎 – ルビー",
            "slug": "ebp01-011sr-rooby",
            "cardType": "pal",
            "color": "Red",
            "cost": 2,
            "power": 200,
            "durability": None,
            "strike": 1,
            "element": "Fire",
            "lucky": False,
            "keywords": ["Serious"],
            "workSuitability": ["Kindling"],
            "rulesText": "AUTO@Serious 400 (OnAssign@Choose 1 Pal, and it gets Power@+400 until end of turn.)",
        },
        {
            "id": 13,
            "setId": 4,
            "cardNumber": "BP01-011",
            "name": "勇気の炎 – ルビー",
            "nameJp": "勇気の炎 – ルビー",
            "slug": "bp01-011",
            "cardType": "pal",
            "color": "Red",
            "cost": 2,
            "power": 200,
            "durability": None,
            "strike": 1,
            "element": "Fire",
            "lucky": False,
            "keywords": ["Serious"],
            "workSuitability": ["Kindling"],
            "rulesText": "",
        },
        {
            "id": 14,
            "setId": 4,
            "cardNumber": "BP01-011SR",
            "name": "勇気の炎 – ルビー",
            "nameJp": "勇気の炎 – ルビー",
            "slug": "bp01-011sr",
            "cardType": "pal",
            "color": "Red",
            "cost": 2,
            "power": 200,
            "durability": None,
            "strike": 1,
            "element": "Fire",
            "lucky": False,
            "keywords": ["Serious"],
            "workSuitability": ["Kindling"],
            "rulesText": "",
        },
        # Landscape Structure (EN durability vs JP power)
        {
            "id": 20,
            "setId": 2,
            "cardNumber": "EBP01-015",
            "name": "Mounted Machine Gun",
            "nameJp": "設置型機関銃",
            "slug": "ebp01-015-mounted-machine-gun",
            "cardType": "structure",
            "color": "Red",
            "cost": 4,
            "power": None,
            "durability": 1000,
            "strike": None,
            "element": None,
            "lucky": False,
            "keywords": [],
            "workSuitability": ["Handiwork"],
            "rulesText": "ACT@1Turn@[Consume 2 Material@, assign 1 Pal] Deal 500 Damage@.",
        },
        {
            "id": 21,
            "setId": 4,
            "cardNumber": "BP01-015",
            "name": "設置型機関銃",
            "nameJp": "設置型機関銃",
            "slug": "bp01-015",
            "cardType": "structure",
            "color": "Red",
            "cost": 4,
            "power": 1000,
            "durability": None,
            "strike": None,
            "element": None,
            "lucky": False,
            "keywords": [],
            "workSuitability": ["Handiwork"],
            "rulesText": "",
        },
        # Prototype landscape override (source says gear, should be structure)
        {
            "id": 22,
            "setId": 6,
            "cardNumber": "PROMO-NFS-012",
            "name": "Mounted Machine Gun",
            "nameJp": None,
            "slug": "promo-nfs-012",
            "cardType": "gear",
            "color": None,
            "cost": None,
            "power": None,
            "durability": None,
            "strike": None,
            "element": None,
            "lucky": False,
            "keywords": [],
            "workSuitability": [],
            "rulesText": "",
        },
        # JP-only promo + JP parallel
        {
            "id": 30,
            "setId": 5,
            "cardNumber": "PR-024",
            "name": "忘却の足取り – トリステップ",
            "nameJp": "忘却の足取り – トリステップ",
            "slug": "pr-024",
            "cardType": "pal",
            "color": "Green",
            "cost": 6,
            "power": 900,
            "durability": None,
            "strike": 2,
            "element": "Grass",
            "lucky": False,
            "keywords": [],
            "workSuitability": ["Planting"],
            "rulesText": "",
        },
        {
            "id": 31,
            "setId": 5,
            "cardNumber": "PR-024S",
            "name": "忘却の足取り – トリステップ",
            "nameJp": "忘却の足取り – トリステップ",
            "slug": "pr-024s",
            "cardType": "pal",
            "color": "Green",
            "cost": 6,
            "power": 900,
            "durability": None,
            "strike": 2,
            "element": "Grass",
            "lucky": False,
            "keywords": [],
            "workSuitability": ["Planting"],
            "rulesText": "",
        },
    ]
    printings = [
        {"id": c["id"], "cardId": c["id"], "rarity": "SR" if c["cardNumber"].endswith("SR") else "C",
         "imageUrl": f"/images/cards/{c['cardNumber']}.png",
         "language": "jp" if c["setId"] in (4, 5) else "en",
         "isParallel": c["cardNumber"].endswith(("SR", "S"))}
        for c in cards
    ]
    return sets, cards, printings


def test_format_rules_text_expands_all_palworld_tokens():
    raw = (
        "CONT@Assault\n"
        "ACT@1Turn@[Consume 2 Material@, assign 1 Pal] Deal 500 Damage@.\n"
        "AUTO@OnDeploy@OnAssign@OnAttack@Hand@Quick@Your Dragon@Pal gets Power@+400 and Strike@+1 and Durability@+200 "
        "for each Ingredient@."
    )
    formatted = format_rules_text(raw)
    assert "@" not in formatted
    assert "[CONT] Assault" in formatted
    assert "[ACT] [1/Turn] [Consume 2 Material, assign 1 Pal] Deal 500 Damage." in formatted
    assert "[AUTO] [On Deploy] [On Assign] [On Attack] [Hand] [Quick]" in formatted
    assert "Dragon Pal gets Power +400 and Strike +1 and Durability +200 for each Ingredient." in formatted


def test_bilingual_catalog_identity_linking_and_landscape_kinds():
    sets, cards, printings = _sample_seeds()
    doc, counts = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-palworld.json")

    assert cat.game == "palworld"
    assert cat.identity == IDENTITY_PRINTING
    assert cat.kinds["landscape"] == ["structure"]
    assert counts["total_cards"] == len(cards)
    assert counts["jp_linked_to_en"] == 4  # SOUL-001, BP01-011, BP01-011SR, BP01-015
    assert counts["jp_only_identities"] == 1  # PR-024 (with PR-024S linked)

    # All Soul variants share one identity: ESOUL-001.
    assert cat.same_identity("ESOUL-001", "ESOUL-002")
    assert cat.same_identity("ESOUL-001", "SOUL-001")
    assert cat.card("SOUL-001").name == "Soul"
    assert cat.card("SOUL-001").extra["nameJp"] == "ソウル"

    # Distinct Rooby printings with different Power stay separate identities.
    assert not cat.same_identity("EBP01-011", "ETD03-002")
    # EN parallel + JP base + JP parallel all point directly to EBP01-011 (no printing-of-printing chain).
    assert cat.same_identity("EBP01-011", "EBP01-011SR")
    assert cat.same_identity("EBP01-011", "BP01-011")
    assert cat.same_identity("EBP01-011", "BP01-011SR")
    assert cat.card("BP01-011SR").printing_of == "EBP01-011"
    assert cat.card("BP01-011").name == "Rooby – Brave Sparks"
    assert "[AUTO]" in cat.card("BP01-011").extra["rulesText"]

    # Landscape Structure matches across EN durability vs JP power.
    assert cat.same_identity("EBP01-015", "BP01-015")
    assert cat.card("EBP01-015").extra["durability"] == 1000
    assert cat.card("EBP01-015").extra["power"] is None
    assert cat.card("PROMO-NFS-012").kind == "structure"
    assert not cat.same_identity("EBP01-015", "PROMO-NFS-012")

    # JP-only promo + parallel share JP identity.
    assert cat.same_identity("PR-024", "PR-024S")
    assert cat.card("PR-024").name == "忘却の足取り – トリステップ"


def test_export_palworld_catalog_cli_and_overwrite(tmp_path: Path):
    sets, cards, printings = _sample_seeds()
    seeds_dir = tmp_path / "src" / "db" / "seeds"
    seeds_dir.mkdir(parents=True)
    (seeds_dir / "sets.json").write_text(json.dumps(sets), encoding="utf-8")
    (seeds_dir / "cards.json").write_text(json.dumps(cards), encoding="utf-8")
    (seeds_dir / "printings.json").write_text(json.dumps(printings), encoding="utf-8")

    out = tmp_path / "catalog.json"
    summary = export_palworld_catalog(tmp_path, out, region="all", include_prototypes=False)
    assert summary.total_cards == len(cards) - 1  # PROMO-NFS-012 excluded
    loaded = load_catalog(out)
    assert "PROMO-NFS-012" not in loaded
    assert loaded.card("EBP01-011").extra["palworldCenterUrl"] == f"{PALWORLD_HOMEPAGE}/cards/ebp01-011-rooby"

    with pytest.raises(FileExistsError):
        export_palworld_catalog(tmp_path, out)

    code = cli.main(["palworld", "export-catalog", "--source", str(tmp_path), "--out", str(out), "--overwrite"])
    assert code == 0
    assert "palworld" in cli.SUBCOMMANDS


def test_prototype_and_jp_promo_transitive_linking():
    sets, cards, printings = _sample_seeds()
    # Add EBP01-026 (Relaxaurus) + PROMO-NFS-008 + PROMO-NFS-010 (Soul)
    # plus EBP02-062 (without nameJp) + BP02-062 (JP base) so PR-024 links transitively to EBP02-062.
    sets.extend(
        [
            {"id": 7, "code": "EBP02", "name": "Eternal Ascent", "region": "en", "type": "booster"},
            {"id": 8, "code": "BP02", "name": "Eternal Ascent (JP)", "region": "jp", "type": "booster"},
        ]
    )
    extra_cards = [
        {
            "id": 40,
            "setId": 2,
            "cardNumber": "EBP01-026",
            "name": "Relaxaurus – Hungry Gunner",
            "nameJp": "腹ペコ砲手 – ペコドン",
            "slug": "ebp01-026-relaxaurus",
            "cardType": "pal",
            "color": "Blue",
            "cost": 7,
            "power": 1200,
            "durability": None,
            "strike": 2,
            "element": "Water",
            "lucky": False,
            "keywords": [],
            "workSuitability": [],
            "rulesText": "AUTO@OnDeploy@Deal 500 Damage@.",
        },
        {
            "id": 41,
            "setId": 6,
            "cardNumber": "PROMO-NFS-008",
            "name": "Relaxaurus",
            "nameJp": None,
            "slug": "promo-nfs-008",
            "cardType": "pal",
            "color": None,
            "cost": None,
            "power": None,
            "durability": None,
            "strike": None,
            "element": None,
            "lucky": False,
            "keywords": [],
            "workSuitability": [],
            "rulesText": "",
        },
        {
            "id": 42,
            "setId": 6,
            "cardNumber": "PROMO-NFS-010",
            "name": "Soul Card",
            "nameJp": None,
            "slug": "promo-nfs-010",
            "cardType": "soul",
            "color": None,
            "cost": None,
            "power": None,
            "durability": None,
            "strike": None,
            "element": None,
            "lucky": False,
            "keywords": [],
            "workSuitability": [],
            "rulesText": "",
        },
        {
            "id": 43,
            "setId": 7,
            "cardNumber": "EBP02-062",
            "name": "Dazemu – Stride of Oblivion",
            "nameJp": None,
            "slug": "ebp02-062-dazemu",
            "cardType": "pal",
            "color": "Green",
            "cost": 6,
            "power": 900,
            "durability": None,
            "strike": 2,
            "element": "Grass",
            "lucky": False,
            "keywords": [],
            "workSuitability": ["Planting"],
            "rulesText": "CONT@Swift",
        },
        {
            "id": 44,
            "setId": 8,
            "cardNumber": "BP02-062",
            "name": "忘却の足取り – トリステップ",
            "nameJp": "忘却の足取り – トリステップ",
            "slug": "bp02-062",
            "cardType": "pal",
            "color": "Green",
            "cost": 6,
            "power": 900,
            "durability": None,
            "strike": 2,
            "element": "Grass",
            "lucky": False,
            "keywords": [],
            "workSuitability": ["Planting"],
            "rulesText": "",
        },
    ]
    cards.extend(extra_cards)
    printings.extend(
        {
            "id": c["id"],
            "cardId": c["id"],
            "rarity": "C",
            "imageUrl": f"/images/cards/{c['cardNumber']}.png",
            "language": "jp" if c["setId"] == 8 else "en",
            "isParallel": False,
        }
        for c in extra_cards
    )

    doc, counts = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-linking.json")

    # Prototypes link to their released canonical base and inherit clean display name + rules.
    assert cat.same_identity("EBP01-026", "PROMO-NFS-008")
    assert cat.card("PROMO-NFS-008").printing_of == "EBP01-026"
    assert cat.card("PROMO-NFS-008").name == "Relaxaurus – Hungry Gunner"
    assert "[On Deploy]" in cat.card("PROMO-NFS-008").extra["rulesText"]
    assert cat.same_identity("ESOUL-001", "PROMO-NFS-010")
    assert cat.card("PROMO-NFS-010").name == "Soul"

    # PR-024 + PR-024S link transitively through BP02-062 -> EBP02-062 even when EBP02-062 lacks nameJp.
    assert counts["jp_only_identities"] == 0
    assert cat.same_identity("EBP02-062", "BP02-062")
    assert cat.same_identity("EBP02-062", "PR-024")
    assert cat.same_identity("EBP02-062", "PR-024S")
    assert cat.card("PR-024").printing_of == "EBP02-062"
    assert cat.card("PR-024").name == "Dazemu – Stride of Oblivion"


def test_palworld_stream_matchers_respect_pack_v1_limits():
    total = len(PALWORLD_TWITCH_CATEGORIES) + len(PALWORLD_YOUTUBE_PATTERNS)
    assert total <= 10
    for matcher in (*PALWORLD_TWITCH_CATEGORIES, *PALWORLD_YOUTUBE_PATTERNS):
        assert len(matcher) >= 4


def test_boardcast_fork_codec_and_turn_segmentation(tmp_path: Path):
    from cardvision.palworld.boardcast import (
        build_boardcast_from_records,
        decode_boardcast_fork_code,
        encode_boardcast_fork_code,
        encode_pwc_deck_code,
    )

    payload = {
        "v": 1,
        "t": 4,
        "a": 0,
        "n": 0,
        "src": "CwfKePkDAHA@420",
        "p": [
            {"name": "P1", "life": 9, "pals": [["EBP01-011", 0, 0]], "structs": [], "souls": [3, 1]},
            {"name": "P2", "life": 8, "pals": [["EBP01-015", 1, 0]], "structs": [], "souls": [2, 2]},
        ],
    }
    code = encode_boardcast_fork_code(payload)
    assert code.startswith("PWCF.")
    assert decode_boardcast_fork_code(code) == payload
    # Corrupted last char fails checksum.
    bad = code[:-1] + ("A" if code[-1] != "A" else "B")
    assert decode_boardcast_fork_code(bad) is None

    pwc = encode_pwc_deck_code(["EBP01-011", "EBP01-011"], ["ESOUL-001"], {"name": "Test", "region": "en"})
    assert pwc.startswith("PWC.")

    sets, cards, printings = _sample_seeds()
    doc, _ = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-boardcast.json")

    records = [
        {
            "t": 0.0,
            "analysisW": 1000,
            "analysisH": 1000,
            "boardGraph": {
                "tracks": [
                    {"trackId": "T1", "state": "VISIBLE", "box": [300, 600, 80, 110], "lockedCardId": "EBP01-011"},
                    {"trackId": "T2", "state": "VISIBLE", "box": [300, 850, 80, 110], "lockedCardId": "ESOUL-001"},
                ]
            },
        },
        {
            "t": 20.0,
            "analysisW": 1000,
            "analysisH": 1000,
            "boardGraph": {
                "tracks": [
                    {"trackId": "T1", "state": "VISIBLE", "box": [300, 600, 110, 80], "lockedCardId": "EBP01-011"},
                    {"trackId": "T2", "state": "VISIBLE", "box": [300, 850, 80, 110], "lockedCardId": "ESOUL-001"},
                    {"trackId": "T3", "state": "VISIBLE", "box": [500, 350, 110, 80], "lockedCardId": "EBP01-015"},
                    {"trackId": "T4", "state": "VISIBLE", "box": [500, 100, 80, 110], "lockedCardId": "ESOUL-001"},
                ]
            },
        },
    ]
    bc = build_boardcast_from_records(
        records,
        cat,
        boardcast_id="demo-test",
        title="Test Match",
        youtube_id="CwfKePkDAHA",
        p1_label="Alice",
        p2_label="Bob",
        min_turn_gap_sec=10.0,
    )
    assert bc["schemaVersion"] == 1
    assert bc["kind"] == "palworld-boardcast"
    assert len(bc["turns"]) == 2
    assert bc["turns"][0]["activePlayer"] == "p1"
    assert bc["turns"][1]["activePlayer"] == "p2"
    assert bc["turns"][1]["forkP1Url"].startswith("https://palworldcenter.com/play/local?fork=PWCF.")
    assert bc["turns"][1]["forkP2Url"].startswith("https://palworldcenter.com/play/local?fork=PWCF.")
    # Verify forkP2Code swaps players so human seat 0 is Bob.
    p2_fork = decode_boardcast_fork_code(bc["turns"][1]["forkP2Code"])
    assert p2_fork is not None
    assert p2_fork["p"][0]["name"] == "Bob"
    assert p2_fork["a"] == 0
    # Intra-turn steps and featured card thumbnail IDs are populated.
    assert bc["turns"][0].get("steps")
    assert "EBP01-011" in (bc["turns"][0].get("featuredCardIds") or [])
    assert bc["turns"][1].get("steps")


def test_boardcast_multi_frame_occlusion_and_transient_blip_debouncing():
    from cardvision.palworld.boardcast import build_boardcast_from_records

    sets, cards, printings = _sample_seeds()
    doc, _ = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-occlusion.json")

    def _frame(t: float, tracks: list[dict]) -> dict:
        return {"t": t, "analysisW": 1000, "analysisH": 1000, "boardGraph": {"tracks": tracks}}

    rooby_t1 = {"trackId": "T1", "state": "VISIBLE", "box": [300, 600, 80, 110], "lockedCardId": "EBP01-011"}
    rooby_t9 = {"trackId": "T9", "state": "VISIBLE", "box": [305, 602, 80, 110], "lockedCardId": "EBP01-011"}
    struct_t2 = {"trackId": "T2", "state": "VISIBLE", "box": [450, 610, 110, 80], "lockedCardId": "EBP01-015"}
    transient_pal = {"trackId": "T77", "state": "VISIBLE", "box": [500, 350, 80, 110], "lockedCardId": "ETD03-002"}
    p1_soul = {"trackId": "S1", "state": "VISIBLE", "box": [250, 860, 80, 110], "lockedCardId": "ESOUL-001"}

    # 8-frame sequence:
    # - Frame 0..1: Rooby (T1) + Mounted Machine Gun (T2) visible on P1 Base.
    # - Frame 2: Hand occludes Rooby (T1) for 1 frame; transient false detection (T77) flickers in on P2 for 1 frame.
    # - Frame 3: Rooby (T1) returns; transient T77 gone; Structure (T2) occluded for 2 frames (frames 3 & 4).
    # - Frame 4: Structure (T2) still occluded; Rooby (T1) occluded for 2 frames (frames 4 & 5).
    # - Frame 5: Structure (T2) returns; Rooby still occluded.
    # - Frame 6..7: Rooby returns with a NEW trackId (T9) after 2-frame gap; both stay visible.
    records = [
        _frame(0.0, [rooby_t1, struct_t2, p1_soul]),
        _frame(6.0, [rooby_t1, struct_t2, p1_soul]),
        _frame(12.0, [struct_t2, transient_pal, p1_soul]),
        _frame(18.0, [rooby_t1, p1_soul]),
        _frame(24.0, [p1_soul]),
        _frame(30.0, [struct_t2, p1_soul]),
        _frame(36.0, [rooby_t9, struct_t2, p1_soul]),
        _frame(42.0, [rooby_t9, struct_t2, p1_soul]),
    ]

    bc = build_boardcast_from_records(records, cat, split="vertical", leave_grace_frames=2)
    rooby_deploys = [e for e in bc["events"] if e["kind"] == "pal_deployed" and e["cardId"] == "EBP01-011"]
    struct_deploys = [e for e in bc["events"] if e["kind"] == "structure_built" and e["cardId"] == "EBP01-015"]
    left_events = [e for e in bc["events"] if e["kind"] == "card_left_board"]
    transient_events = [e for e in bc["events"] if e.get("cardId") == "ETD03-002"]

    assert len(rooby_deploys) == 1
    assert len(struct_deploys) == 1
    assert left_events == []
    assert transient_events == []

    # Opting out with leave_grace_frames=0 preserves raw un-debounced events.
    bc_raw = build_boardcast_from_records(records, cat, split="vertical", leave_grace_frames=0)
    assert len([e for e in bc_raw["events"] if e["kind"] == "card_left_board"]) >= 3
    assert len([e for e in bc_raw["events"] if e["kind"] == "pal_deployed" and e["cardId"] == "EBP01-011"]) == 3

    # A 3-frame gap (> leave_grace_frames=2) is NOT suppressed.
    long_gap_records = [
        _frame(0.0, [rooby_t1, p1_soul]),
        _frame(6.0, [p1_soul]),
        _frame(12.0, [p1_soul]),
        _frame(18.0, [p1_soul]),
        _frame(24.0, [rooby_t1, p1_soul]),
        _frame(30.0, [rooby_t1, p1_soul]),
    ]
    bc_gap = build_boardcast_from_records(long_gap_records, cat, split="vertical", leave_grace_frames=2)
    assert len([e for e in bc_gap["events"] if e["kind"] == "card_left_board" and e["cardId"] == "EBP01-011"]) == 1
    assert len([e for e in bc_gap["events"] if e["kind"] == "pal_deployed" and e["cardId"] == "EBP01-011"]) == 2


def test_detect_table_split_horizontal_and_vertical():
    from cardvision.palworld.boardcast import build_boardcast_from_records, detect_table_split

    def _scene(coords: list[tuple[float, float]]) -> list[dict]:
        return [
            {
                "t": 0.0,
                "analysisW": 1000,
                "analysisH": 1000,
                "boardGraph": {
                    "tracks": [
                        {
                            "trackId": f"T{i}",
                            "state": "VISIBLE",
                            "cls": 0,
                            "box": [x * 1000 - 40, y * 1000 - 50, 80, 100],
                            "lockedCardId": "EBP01-011",
                        }
                        for i, (x, y) in enumerate(coords)
                    ]
                },
            }
        ]

    # Side-by-side table (left player vs right player, even when slightly top-heavy).
    horizontal_records = _scene(
        [
            (0.18, 0.28),
            (0.28, 0.45),
            (0.32, 0.65),
            (0.22, 0.35),
            (0.68, 0.30),
            (0.75, 0.48),
            (0.82, 0.62),
            (0.72, 0.36),
        ]
    )
    assert detect_table_split(horizontal_records) == "horizontal"

    # Side-by-side table where both players span full vertical height (y=0.08..0.92)
    # with an empty vertical midline around x=0.5 (tests Otsu bimodality vs uniform Y spread).
    full_height_horizontal = _scene(
        [
            (0.20, 0.10),
            (0.32, 0.25),
            (0.18, 0.42),
            (0.35, 0.58),
            (0.22, 0.75),
            (0.16, 0.90),
            (0.68, 0.10),
            (0.84, 0.26),
            (0.66, 0.44),
            (0.70, 0.60),
            (0.68, 0.76),
            (0.66, 0.90),
        ]
    )
    assert detect_table_split(full_height_horizontal) == "horizontal"

    # Top-bottom table (P2 top vs P1 bottom, cards spread horizontally across x=0.5).
    vertical_records = _scene(
        [
            (0.22, 0.66),
            (0.38, 0.66),
            (0.50, 0.66),
            (0.65, 0.66),
            (0.42, 0.86),
            (0.35, 0.34),
            (0.50, 0.34),
            (0.64, 0.34),
            (0.78, 0.34),
            (0.52, 0.14),
        ]
    )
    assert detect_table_split(vertical_records) == "vertical"
    assert detect_table_split([]) == "vertical"

    sets, cards, printings = _sample_seeds()
    doc, _ = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-split-auto.json")
    bc_h = build_boardcast_from_records(horizontal_records, cat, split="auto")
    assert len(bc_h["turns"][0]["p1"]["pals"]) > 0
    assert len(bc_h["turns"][0]["p2"]["pals"]) > 0


def test_ingest_youtube_id_parser_and_cli_registration(tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch):
    from cardvision.palworld import ingest as ingest_mod
    from cardvision.palworld.ingest import extract_youtube_id, stamp_infer_timestamps

    assert extract_youtube_id("https://www.youtube.com/watch?v=CwfKePkDAHA") == "CwfKePkDAHA"
    assert extract_youtube_id("https://www.youtube.com/watch?v=49VOLfzLulo&t=42s") == "49VOLfzLulo"
    assert extract_youtube_id("https://youtu.be/CwfKePkDAHA?si=abc123") == "CwfKePkDAHA"
    assert extract_youtube_id("https://m.youtube.com/shorts/49VOLfzLulo") == "49VOLfzLulo"
    assert extract_youtube_id("https://www.youtube.com/live/CwfKePkDAHA") == "CwfKePkDAHA"
    assert extract_youtube_id("https://www.youtube-nocookie.com/embed/49VOLfzLulo") == "49VOLfzLulo"
    assert extract_youtube_id("/tmp/match.mp4") is None
    assert extract_youtube_id("https://example.com/watch?v=CwfKePkDAHA") is None
    assert extract_youtube_id("https://www.youtube.com/watch?v=too_short") is None

    # Timestamp stamping helper writes midpoint (idx + 0.5) * every by default, and idx * every with midpoint=False.
    raw = tmp_path / "infer-raw.jsonl"
    stamped = tmp_path / "infer.jsonl"
    raw.write_text('{"frame":0}\n{"frame":1}\n{"frame":2}\n', encoding="utf-8")
    count = stamp_infer_timestamps(raw, stamped, every=8.0)
    assert count == 3
    recs = [json.loads(line) for line in stamped.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert [r["t"] for r in recs] == [4.0, 12.0, 20.0]

    count_no_mid = stamp_infer_timestamps(raw, stamped, every=8.0, midpoint=False)
    assert count_no_mid == 3
    recs_no_mid = [json.loads(line) for line in stamped.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert [r["t"] for r in recs_no_mid] == [0.0, 8.0, 16.0]

    # Verify `_run_infer_bidirectional` passes `--top-k 5` for 2-pass color/pool rescoring.
    captured_cmds: list[list[str]] = []

    class _Proc:
        returncode = 0
        stderr = ""

    def _fake_run(cmd, **_kwargs):
        captured_cmds.append(list(cmd))
        return _Proc()

    monkeypatch.setattr(ingest_mod.subprocess, "run", _fake_run)
    ingest_mod._run_infer_bidirectional(tmp_path, tmp_path / "release.json", tmp_path / "out.jsonl")
    assert len(captured_cmds) == 1
    assert "--top-k" in captured_cmds[0]
    assert captured_cmds[0][captured_cmds[0].index("--top-k") + 1] == "5"

    # Verify CLI registration and --help output for `tabletopcv palworld ingest` and `boardcast`.
    with pytest.raises(SystemExit) as excinfo:
        cli.main(["palworld", "ingest", "--help"])
    assert excinfo.value.code == 0
    help_text = " ".join(capsys.readouterr().out.split())
    assert "--release" in help_text
    assert "--every" in help_text
    assert "--split" in help_text
    assert "--exclude-rect" in help_text
    assert "--workdir" in help_text
    assert "--motion-gated" in help_text
    assert "--dense-every" in help_text
    assert "--change-thresh" in help_text
    assert "--settle-thresh" in help_text
    assert "--max-gap" in help_text
    assert "--perspective" in help_text
    assert "default: 20" in help_text

    with pytest.raises(SystemExit) as excinfo2:
        cli.main(["palworld", "boardcast", "--help"])
    assert excinfo2.value.code == 0
    bc_help_text = " ".join(capsys.readouterr().out.split())
    assert "default: 18" in bc_help_text


def test_build_bank_supports_custom_views_count(tmp_path: Path):
    import numpy as np
    from PIL import Image

    from cardvision.bank.build import build_bank

    art_dir = tmp_path / "art"
    art_dir.mkdir()
    Image.fromarray(np.full((64, 48, 3), 180, dtype=np.uint8)).save(art_dir / "P-001.png")
    cat = parse_catalog(
        {
            "game": "palworld",
            "locale": "en",
            "cards": [{"id": "P-001", "name": "Test Pal", "kind": "pal", "printingOf": None, "art": "P-001.png"}],
        },
        source="inline",
    )

    class _DummyOutput:
        shape = [None, 8]

    class _DummyInput:
        name = "input"

    class _DummySession:
        def get_inputs(self):
            return [_DummyInput()]

        def get_outputs(self):
            return [_DummyOutput()]

        def run(self, _outputs, feed):
            batch = next(iter(feed.values()))
            vecs = np.ones((batch.shape[0], 8), dtype=np.float32)
            return [vecs]

    res = build_bank(cat, art_dir, _DummySession(), model="dummy", views=1)
    assert res.bank["views"] == 1
    assert res.bank["entryCount"] == 1


def test_boardcast_canonical_printing_id_resolution():
    from cardvision.palworld.boardcast import build_boardcast_from_records, decode_boardcast_fork_code

    sets, cards, printings = _sample_seeds()
    sets.extend(
        [
            {"id": 7, "code": "EBP02", "name": "Eternal Ascent", "region": "en", "type": "booster"},
            {"id": 8, "code": "BP02", "name": "Eternal Ascent (JP)", "region": "jp", "type": "booster"},
        ]
    )
    extra_cards = [
        {
            "id": 40,
            "setId": 2,
            "cardNumber": "EBP01-026",
            "name": "Relaxaurus – Hungry Gunner",
            "nameJp": "腹ペコ砲手 – ペコドン",
            "slug": "ebp01-026-relaxaurus",
            "cardType": "pal",
            "color": "Blue",
            "cost": 7,
            "power": 1200,
            "durability": None,
            "strike": 2,
            "element": "Water",
            "lucky": False,
            "keywords": [],
            "workSuitability": [],
            "rulesText": "AUTO@OnDeploy@Deal 500 Damage@.",
        },
        {
            "id": 41,
            "setId": 6,
            "cardNumber": "PROMO-NFS-008",
            "name": "Relaxaurus",
            "nameJp": None,
            "slug": "promo-nfs-008",
            "cardType": "pal",
            "color": None,
            "cost": None,
            "power": None,
            "durability": None,
            "strike": None,
            "element": None,
            "lucky": False,
            "keywords": [],
            "workSuitability": [],
            "rulesText": "",
        },
        {
            "id": 43,
            "setId": 7,
            "cardNumber": "EBP02-062",
            "name": "Dazemu – Stride of Oblivion",
            "nameJp": None,
            "slug": "ebp02-062-dazemu",
            "cardType": "pal",
            "color": "Green",
            "cost": 6,
            "power": 900,
            "durability": None,
            "strike": 2,
            "element": "Grass",
            "lucky": False,
            "keywords": [],
            "workSuitability": ["Planting"],
            "rulesText": "CONT@Swift",
        },
        {
            "id": 44,
            "setId": 8,
            "cardNumber": "BP02-062",
            "name": "忘却の足取り – トリステップ",
            "nameJp": "忘却の足取り – トリステップ",
            "slug": "bp02-062",
            "cardType": "pal",
            "color": "Green",
            "cost": 6,
            "power": 900,
            "durability": None,
            "strike": 2,
            "element": "Grass",
            "lucky": False,
            "keywords": [],
            "workSuitability": ["Planting"],
            "rulesText": "",
        },
    ]
    cards.extend(extra_cards)
    printings.extend(
        {
            "id": c["id"],
            "cardId": c["id"],
            "rarity": "C",
            "imageUrl": f"/images/cards/{c['cardNumber']}.png",
            "language": "jp" if c["setId"] == 8 else "en",
            "isParallel": False,
        }
        for c in extra_cards
    )
    doc, _ = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-canonical.json")

    records = [
        {
            "t": 0.0,
            "analysisW": 1000,
            "analysisH": 1000,
            "boardGraph": {
                "tracks": [
                    {"trackId": "T1", "state": "VISIBLE", "box": [280, 600, 80, 110], "lockedCardId": "PROMO-NFS-008"},
                    {"trackId": "T2", "state": "VISIBLE", "box": [420, 600, 80, 110], "lockedCardId": "BP02-062"},
                    {"trackId": "T3", "state": "VISIBLE", "box": [520, 340, 80, 110], "lockedCardId": "PR-024"},
                    {"trackId": "T4", "state": "VISIBLE", "box": [240, 860, 80, 110], "lockedCardId": "SOUL-001"},
                ]
            },
        }
    ]
    bc = build_boardcast_from_records(records, cat, canonical_ids=True)
    assert set(bc["cards"].keys()) == {"EBP01-026", "EBP02-062", "ESOUL-001"}
    assert bc["cards"]["EBP01-026"]["color"] == "Blue"
    assert bc["cards"]["EBP02-062"]["color"] == "Green"
    assert [p["cardId"] for p in bc["turns"][0]["p1"]["pals"]] == ["EBP01-026", "EBP02-062"]
    assert [p["cardId"] for p in bc["turns"][0]["p2"]["pals"]] == ["EBP02-062"]
    fork_doc = decode_boardcast_fork_code(bc["turns"][0]["forkP1Code"])
    assert fork_doc is not None
    assert [p[0] for p in fork_doc["p"][0]["pals"]] == ["EBP01-026", "EBP02-062"]

    # Opting out preserves raw printing IDs.
    bc_raw = build_boardcast_from_records(records, cat, canonical_ids=False)
    assert "PROMO-NFS-008" in bc_raw["cards"]
    assert "BP02-062" in bc_raw["cards"]
    assert "PR-024" in bc_raw["cards"]


def test_boardcast_two_pass_auto_color_and_pool_prior():
    from cardvision.palworld.boardcast import build_boardcast_from_records

    sets, cards, printings = _sample_seeds()
    extra_cards = [
        {
            "id": 50,
            "setId": 2,
            "cardNumber": "EBP01-026",
            "name": "Relaxaurus – Hungry Gunner",
            "nameJp": None,
            "slug": "ebp01-026",
            "cardType": "pal",
            "color": "Blue",
            "cost": 7,
            "power": 1200,
            "durability": None,
            "strike": 2,
            "element": "Water",
            "lucky": False,
            "keywords": [],
            "workSuitability": [],
            "rulesText": "",
        },
        {
            "id": 51,
            "setId": 2,
            "cardNumber": "EBP01-074",
            "name": "Shadowbeak – Seed of Despair",
            "nameJp": None,
            "slug": "ebp01-074",
            "cardType": "pal",
            "color": "Purple",
            "cost": 7,
            "power": 1300,
            "durability": None,
            "strike": 3,
            "element": "Dark",
            "lucky": False,
            "keywords": [],
            "workSuitability": [],
            "rulesText": "",
        },
    ]
    cards.extend(extra_cards)
    printings.extend(
        {
            "id": c["id"],
            "cardId": c["id"],
            "rarity": "C",
            "imageUrl": f"/images/cards/{c['cardNumber']}.png",
            "language": "en",
            "isParallel": False,
        }
        for c in extra_cards
    )
    doc, _ = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-prior.json")

    def _tr(
        tid: str,
        cid: str,
        box: list[float],
        conf: float,
        *,
        det_index: int | None = None,
        topk: list[dict] | None = None,
    ) -> dict:
        out: dict = {
            "trackId": tid,
            "state": "VISIBLE",
            "cls": 0,
            "box": box,
            "lockedCardId": cid,
            "lockConfidence": conf,
            "rawConfidence": conf,
        }
        if det_index is not None:
            out["detIndex"] = det_index
        if topk is not None:
            out["topK"] = topk
        return out

    # P1 establishes Red + Blue (5+ high-conf detections); P2 establishes Green (4+ high-conf detections).
    p1_red = _tr("P1_R", "EBP01-011", [220, 600, 80, 110], 0.91)
    p1_blue = _tr("P1_B", "EBP01-026", [360, 600, 80, 110], 0.89)
    p2_green = _tr("P2_G", "PR-024", [480, 340, 80, 110], 0.88)

    # Low-confidence off-color singleton on P1 (Green, conf=0.69, count=1) -> must be dropped.
    p1_stray_offcolor = _tr("P1_STRAY", "PR-024", [520, 600, 80, 110], 0.69)

    # Borderline off-color track on P1 (Purple at 0.73) whose box topK contains in-color + in-pool EBP01-026 at 0.70.
    # Boosted score: 0.70 + 0.04 (in-color) + 0.05 (in-pool) = 0.79 >= 0.73 + 0.02 -> must rescore to EBP01-026!
    p1_borderline = _tr("P1_RESCORE", "EBP01-074", [640, 600, 80, 110], 0.73, det_index=7)
    rescore_box = {
        "i": 7,
        "class": "face",
        "accepted": True,
        "box": [640, 600, 80, 110],
        "cardId": "EBP01-074",
        "similarity": 0.73,
        "topK": [
            {"cardId": "EBP01-074", "similarity": 0.73},
            {"cardId": "EBP01-026", "similarity": 0.70},
        ],
    }

    records = [
        {"t": 0.0, "analysisW": 1000, "analysisH": 1000, "boardGraph": {"tracks": [p1_red, p1_blue, p2_green]}},
        {"t": 6.0, "analysisW": 1000, "analysisH": 1000, "boardGraph": {"tracks": [p1_red, p1_blue, p2_green]}},
        {
            "t": 12.0,
            "analysisW": 1000,
            "analysisH": 1000,
            "boxes": [rescore_box],
            "boardGraph": {"tracks": [p1_red, p1_blue, p1_stray_offcolor, p1_borderline, p2_green]},
        },
        {
            "t": 18.0,
            "analysisW": 1000,
            "analysisH": 1000,
            "boxes": [rescore_box],
            "boardGraph": {"tracks": [p1_red, p1_blue, p1_borderline, p2_green]},
        },
    ]

    bc = build_boardcast_from_records(records, cat, split="vertical", leave_grace_frames=0, auto_prior=True)
    assert set(bc["deckColors"]["p1"]) == {"Red", "Blue"}
    assert bc["deckColors"]["p2"] == ["Green"]

    p1_deck_ids = {e["cardId"] for e in bc["inferredDecks"]["p1"]["main"]}
    assert "PR-024" not in p1_deck_ids  # off-color singleton dropped
    assert "EBP01-074" not in p1_deck_ids  # borderline misread rescued via topK
    assert "EBP01-074" not in bc["cards"]
    # Rescored second copy of EBP01-026 raises P1's inferred EBP01-026 copy count to 2.
    ebp01_026_entry = next(e for e in bc["inferredDecks"]["p1"]["main"] if e["cardId"] == "EBP01-026")
    assert ebp01_026_entry["count"] == 2

    # Disabling auto_prior leaves both the off-color singleton and un-rescored Purple detection intact.
    bc_off = build_boardcast_from_records(records, cat, split="vertical", leave_grace_frames=0, auto_prior=False)
    p1_raw_ids = {e["cardId"] for e in bc_off["inferredDecks"]["p1"]["main"]}
    assert "PR-024" in p1_raw_ids
    assert "EBP01-074" in p1_raw_ids


def test_boardcast_realistic_turn_segmentation_and_direct_strike_life():
    from cardvision.palworld.boardcast import build_boardcast_from_records, decode_boardcast_fork_code

    sets, cards, printings = _sample_seeds()
    cards.append(
        {
            "id": 60,
            "setId": 2,
            "cardNumber": "EBP01-026",
            "name": "Relaxaurus – Hungry Gunner",
            "nameJp": None,
            "slug": "ebp01-026",
            "cardType": "pal",
            "color": "Blue",
            "cost": 7,
            "power": 1200,
            "durability": None,
            "strike": 2,
            "element": "Water",
            "lucky": False,
            "keywords": [],
            "workSuitability": [],
            "rulesText": "",
        }
    )
    printings.append(
        {
            "id": 60,
            "cardId": 60,
            "rarity": "SR",
            "imageUrl": "/images/cards/EBP01-026.png",
            "language": "en",
            "isParallel": False,
        }
    )
    doc, _ = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-turns-life.json")

    def _frame(t: float, tracks: list[dict]) -> dict:
        return {"t": t, "analysisW": 1000, "analysisH": 1000, "boardGraph": {"tracks": tracks}}

    p1_pal_stand = {"trackId": "P1_A", "state": "VISIBLE", "box": [260, 600, 80, 110], "lockedCardId": "EBP01-026"}
    p1_pal_rest = {"trackId": "P1_A", "state": "VISIBLE", "box": [260, 600, 110, 80], "lockedCardId": "EBP01-026"}
    p1_pal_b = {"trackId": "P1_B", "state": "VISIBLE", "box": [420, 600, 80, 110], "lockedCardId": "EBP01-011"}
    p1_s1 = {"trackId": "P1_S1", "state": "VISIBLE", "box": [200, 860, 80, 110], "lockedCardId": "ESOUL-001"}
    p2_s1 = {"trackId": "P2_S1", "state": "VISIBLE", "box": [480, 100, 80, 110], "lockedCardId": "ESOUL-001"}
    p2_s2 = {"trackId": "P2_S2", "state": "VISIBLE", "box": [580, 100, 80, 110], "lockedCardId": "ESOUL-001"}
    p2_pal_a = {"trackId": "P2_A", "state": "VISIBLE", "box": [480, 340, 80, 110], "lockedCardId": "ETD03-002"}

    # 20-frame match stream (t=0..114 at 6s intervals, min_turn_gap_sec=18):
    # - t=0..12: Turn 1 (P1 active). At t=12, P1 rests unassigned EBP01-026 (strike=2, no KO) -> P2 Life 10 -> 8.
    # - t=18 (dt=18 < 42): P2 deploys 1 Pal alone (evidence=1 < 2) -> must NOT split Turn 2 yet!
    # - t=24 (dt=24 >= 18): P2 Soul grows 1 -> 2 (evidence=2) -> switches cleanly to Turn 2 (P2 active).
    # - t=42 (dt=18 < 42): P1 stands up only 1 card (evidence=1 < 2) -> must NOT split Turn 3 yet!
    # - t=66 (dt=42 >= max(18*2.2, 42)): P1 deploys 1 Pal (evidence=1) -> switches cleanly to Turn 3 (P1 active).
    records: list[dict] = []
    for idx in range(20):
        t = float(idx * 6)
        if idx < 2:
            tracks = [p1_pal_stand, p1_s1, p2_s1]
        elif idx == 2:
            tracks = [p1_pal_rest, p1_s1, p2_s1]
        elif idx == 3:
            tracks = [p1_pal_rest, p1_s1, p2_s1, p2_pal_a]
        elif idx < 7:
            tracks = [p1_pal_rest, p1_s1, p2_s1, p2_s2, p2_pal_a]
        elif idx < 11:
            tracks = [p1_pal_stand, p1_s1, p2_s1, p2_s2, p2_pal_a]
        else:
            tracks = [p1_pal_stand, p1_pal_b, p1_s1, p2_s1, p2_s2, p2_pal_a]
        records.append(_frame(t, tracks))

    bc = build_boardcast_from_records(records, cat, split="vertical", min_turn_gap_sec=18.0, leave_grace_frames=0)
    assert len(bc["turns"]) == 3
    assert [(t["turnNumber"], t["activePlayer"], t["tStartSec"]) for t in bc["turns"]] == [
        (1, "p1", 0.0),
        (2, "p2", 24.0),
        (3, "p1", 66.0),
    ]

    # Direct strike on Turn 1 decrements P2 Life 10 -> 8 and propagates to Turn 1..3 boards and PWCF fork codes.
    rest_ev = next(e for e in bc["turns"][0]["events"] if e["kind"] == "card_rested" and e["cardId"] == "EBP01-026")
    assert any("Estimated direct strike (Life 10 → 8)" in s for s in (rest_ev.get("subEffects") or []))
    assert bc["turns"][0]["p1"]["life"] == 10
    assert bc["turns"][0]["p2"]["life"] == 8
    assert bc["turns"][1]["p2"]["life"] == 8
    assert bc["turns"][2]["p2"]["life"] == 8

    fork_p1 = decode_boardcast_fork_code(bc["turns"][1]["forkP1Code"])
    fork_p2 = decode_boardcast_fork_code(bc["turns"][1]["forkP2Code"])
    assert fork_p1 is not None and fork_p1["p"][1]["life"] == 8
    assert fork_p2 is not None and fork_p2["p"][0]["life"] == 8


def test_boardcast_compact_step_encoding():
    from cardvision.palworld.boardcast import build_boardcast_from_records

    sets, cards, printings = _sample_seeds()
    doc, _ = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-compact-steps.json")

    # Single turn: P2 board stays static across all frames; P1 has graveyard + deploys Rooby then rests it.
    records = [
        {
            "t": 0.0,
            "analysisW": 1000,
            "analysisH": 1000,
            "boardGraph": {
                "tracks": [
                    {"trackId": "P1_G", "state": "VISIBLE", "box": [860, 600, 80, 110], "lockedCardId": "EBP01-015"},
                    {"trackId": "P1_A", "state": "VISIBLE", "box": [280, 600, 80, 110], "lockedCardId": "EBP01-011"},
                    {"trackId": "P2_A", "state": "VISIBLE", "box": [480, 340, 80, 110], "lockedCardId": "ETD03-002"},
                ]
            },
        },
        {
            "t": 5.0,
            "analysisW": 1000,
            "analysisH": 1000,
            "boardGraph": {
                "tracks": [
                    {"trackId": "P1_G", "state": "VISIBLE", "box": [860, 600, 80, 110], "lockedCardId": "EBP01-015"},
                    {"trackId": "P1_A", "state": "VISIBLE", "box": [280, 600, 110, 80], "lockedCardId": "EBP01-011"},
                    {"trackId": "P2_A", "state": "VISIBLE", "box": [480, 340, 80, 110], "lockedCardId": "ETD03-002"},
                ]
            },
        },
    ]
    bc = build_boardcast_from_records(records, cat, split="vertical", min_turn_gap_sec=20.0, leave_grace_frames=0)
    assert len(bc["turns"]) == 1
    turn = bc["turns"][0]
    # Canonical turn board retains full label + graveyardSeen.
    assert turn["p1"]["label"] == "Player 1"
    assert turn["p1"]["graveyardSeen"] == ["EBP01-015"]
    assert turn["p2"]["label"] == "Player 2"
    assert turn["p2"]["life"] == 9  # P1 EBP01-011 (strike=1) rested at t=5

    steps = turn["steps"]
    assert len(steps) >= 2
    for st in steps:
        for side in ("p1", "p2"):
            if side in st:
                assert "label" not in st[side]
                assert "graveyardSeen" not in st[side]
                assert "pals" in st[side] and "life" in st[side]
    # At t=0, P1 matches turn canonical board (best frame is t=0) so step["p1"] is omitted;
    # P2 had life=10 vs turn life=9 so step["p2"] is emitted without label/graveyardSeen.
    first_step = steps[0]
    assert "p1" not in first_step
    assert "p2" in first_step and first_step["p2"]["life"] == 10
    # At t=5, P2 has life=9 matching turn p2 so step["p2"] is omitted completely!
    rest_step = next(s for s in steps if s["tSec"] == 5.0)
    assert "p2" not in rest_step
    assert "p1" in rest_step and rest_step["p1"]["pals"][0]["orientation"] == "rest"


def test_stamp_infer_timestamps_midpoint_and_exact_frame_times(tmp_path: Path):
    from cardvision.palworld.ingest import stamp_infer_timestamps

    raw = tmp_path / "infer-raw.jsonl"
    stamped = tmp_path / "infer.jsonl"
    records = [
        {
            "source": "/tmp/run/frames/f_0001.jpg",
            "frame": "f_0001.jpg",
            "t": 0.0,
            "boardGraph": {"frameIndex": 0, "tSec": 0.0, "tracks": []},
        },
        {
            "source": "/tmp/run/frames/f_0002.jpg",
            "t": 0.0,
            "boardGraph": {"frameIndex": 1, "tSec": 0.0, "tracks": []},
        },
        {"image": "/other/dir/f_0003.jpg", "t": 0.0},
        {"path": "nested/f_0004.jpg", "t": 0.0},
        {"frame": "f_unmatched.jpg", "t": 0.0},
    ]
    raw.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")

    # Midpoint interval stamping by default: (idx + 0.5) * 6.0
    assert stamp_infer_timestamps(raw, stamped, every=6.0) == 5
    mid_recs = [json.loads(line) for line in stamped.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert [r["t"] for r in mid_recs] == [3.0, 9.0, 15.0, 21.0, 27.0]
    assert mid_recs[0]["boardGraph"]["tSec"] == 3.0

    # Exact frame_times lookup matches via frame/source/image/path, falling back to midpoint for unmatched records.
    frame_times = {
        "f_0001.jpg": 0.0,
        "f_0002.jpg": 7.5123,
        "/anywhere/f_0003.jpg": 19.5,
        "f_0004.jpg": 31.25,
    }
    assert stamp_infer_timestamps(raw, stamped, every=6.0, frame_times=frame_times) == 5
    exact_recs = [json.loads(line) for line in stamped.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert [r["t"] for r in exact_recs] == [0.0, 7.512, 19.5, 31.25, 27.0]
    assert exact_recs[1]["boardGraph"]["tSec"] == 7.512


def test_extract_frames_motion_gated_skips_hand_keeps_settled_changes(tmp_path: Path):
    cv2 = pytest.importorskip("cv2")
    import numpy as np

    from cardvision.palworld.ingest import _extract_frames_motion_gated

    video_path = tmp_path / "synthetic_match.avi"
    fps = 10.0
    width, height = 320, 180
    fourcc = cv2.VideoWriter_fourcc(*"MJPG")
    writer = cv2.VideoWriter(str(video_path), fourcc, fps, (width, height))
    assert writer.isOpened()

    # Board A: dark gray mat with a bright card on the left.
    board_a = np.full((height, width, 3), 30, dtype=np.uint8)
    board_a[30:150, 20:110] = 220

    # Hand spike frames: large rapidly moving bright overlays (high motion_mae > settle_thresh).
    hand_1 = board_a.copy()
    hand_1[10:170, 80:280] = 240
    hand_2 = board_a.copy()
    hand_2[10:170, 10:150] = 10
    hand_2[10:170, 160:310] = 250

    # Board B: settled new card placed on the right (change_mae vs Board A well above 6.0).
    board_b = board_a.copy()
    board_b[30:150, 180:290] = 230

    # Timeline (20.0s total at 10 fps = 200 frames, sampled densely every 1.5s):
    # - [0.0, 3.0): Board A (t=0.0 kept; t=1.5 static -> skipped)
    # - [3.0, 4.0): hand_1 (t=3.0 high motion_mae vs Board A -> skipped)
    # - [4.0, 5.0): hand_2 (t=4.5 high motion_mae vs hand_1 -> skipped)
    # - [5.0, 20.0): Board B (t=6.0 settling vs hand_2 -> skipped; t=7.5 settled & changed -> kept;
    #                t=9.0..15.0 static -> skipped; t=16.5 hits max_gap_sec=9.0 -> kept)
    for idx in range(200):
        t = idx / fps
        if t < 3.0:
            frame = board_a
        elif t < 4.0:
            frame = hand_1
        elif t < 5.0:
            frame = hand_2
        else:
            frame = board_b
        writer.write(frame)
    writer.release()

    frames_dir = tmp_path / "frames_motion"
    frames, frame_times = _extract_frames_motion_gated(
        video_path,
        frames_dir,
        dense_every=1.5,
        change_thresh=6.0,
        settle_thresh=12.0,
        max_gap_sec=9.0,
    )

    assert len(frames) == 3
    assert [p.name for p in frames] == ["f_0001.jpg", "f_0002.jpg", "f_0003.jpg"]
    times = [frame_times[p.name] for p in frames]
    # First frame at ~0.0, hand frames at 3.0 and 4.5 skipped, settled Board B kept at ~7.5, max-gap heartbeat at ~16.5.
    assert times[0] == pytest.approx(0.0, abs=0.15)
    assert not any(2.5 <= t <= 5.5 for t in times)
    assert times[1] == pytest.approx(7.5, abs=0.2)
    assert times[2] == pytest.approx(16.5, abs=0.2)

    ft_json_path = frames_dir / "frame_times.json"
    assert ft_json_path.is_file()
    assert json.loads(ft_json_path.read_text(encoding="utf-8")) == frame_times

    # Verify optional perspective warp works seamlessly inside motion-gated extraction.
    warped_dir = tmp_path / "frames_warped"
    w_frames, w_times = _extract_frames_motion_gated(
        video_path,
        warped_dir,
        dense_every=1.5,
        change_thresh=6.0,
        settle_thresh=12.0,
        max_gap_sec=9.0,
        perspective="0.05,0.05;0.95,0.05;0.95,0.95;0.05,0.95",
    )
    assert len(w_frames) >= 2
    assert set(w_times.keys()) == {p.name for p in w_frames}
    warped_img = cv2.imread(str(w_frames[0]))
    assert warped_img is not None
    assert warped_img.shape[:2] == (720, 1280)


def test_parse_perspective_quad_and_warp_frame_perspective():
    pytest.importorskip("cv2")
    import numpy as np

    from cardvision.palworld.ingest import parse_perspective_quad, warp_frame_perspective

    # Normalized 0..1 coordinates
    q_norm = parse_perspective_quad("0.1,0.2;0.9,0.2;0.95,0.8;0.05,0.8", 1000, 500)
    assert q_norm.shape == (4, 2)
    assert q_norm.dtype == np.float32
    assert np.allclose(q_norm, [[100, 100], [900, 100], [950, 400], [50, 400]])

    # Pixel coordinates
    q_px = parse_perspective_quad("128,72;1152,72;1152,648;128,648", 1280, 720)
    assert np.allclose(q_px, [[128, 72], [1152, 72], [1152, 648], [128, 648]])

    # Warp a 16:9 inset region and verify corner colors land at the warped corners with 1280x720 output.
    img = np.zeros((720, 1280, 3), dtype=np.uint8)
    img[72:360, 128:640] = (10, 20, 240)    # TL -> Red (BGR)
    img[72:360, 640:1152] = (10, 240, 20)   # TR -> Green
    img[360:648, 640:1152] = (240, 20, 10)  # BR -> Blue
    img[360:648, 128:640] = (240, 240, 10)  # BL -> Cyan

    warped = warp_frame_perspective(img, q_px)
    assert warped.shape == (720, 1280, 3)
    assert warped[20, 20, 2] > 200 and warped[20, 20, 0] < 40       # TL red
    assert warped[20, 1259, 1] > 200 and warped[20, 1259, 2] < 40   # TR green
    assert warped[699, 1259, 0] > 200 and warped[699, 1259, 2] < 40  # BR blue
    assert warped[699, 20, 0] > 200 and warped[699, 20, 1] > 200    # BL cyan

    # Explicit out_size and 4:3 aspect-preserving default output.
    warped_small = warp_frame_perspective(img, q_px, out_size=(640, 360))
    assert warped_small.shape == (360, 640, 3)

    q_4x3 = parse_perspective_quad("100,100;500,100;500,400;100,400", 1280, 720)
    warped_4x3 = warp_frame_perspective(img, q_4x3)
    assert warped_4x3.shape == (960, 1280, 3)

    # Validation errors
    for bad_spec in (
        "",
        "0.1,0.1;0.9,0.1;0.9,0.9",                          # only 3 corners
        "0.1,0.1;0.9,0.1;0.9,0.9;0.1,0.9;0.5,0.5",          # 5 corners
        "0.1;0.9,0.1;0.9,0.9;0.1,0.9",                      # missing y
        "abc,0.1;0.9,0.1;0.9,0.9;0.1,0.9",                  # non-numeric
        "nan,0.1;0.9,0.1;0.9,0.9;0.1,0.9",                  # non-finite
        "-0.1,0.1;0.9,0.1;0.9,0.9;0.1,0.9",                 # negative / out-of-bounds
        "10,10;1300,10;1200,700;10,700",                    # exceeds frame width
        "0.1,0.1;0.4,0.1;0.7,0.1;0.9,0.1",                  # collinear / zero-area
        "0.1,0.1;0.9,0.9;0.9,0.1;0.1,0.9",                  # bow-tie self-intersecting
    ):
        with pytest.raises(ValueError):
            parse_perspective_quad(bad_spec, 1280, 720)

    with pytest.raises(ValueError):
        parse_perspective_quad("0.1,0.1;0.9,0.1;0.9,0.9;0.1,0.9", 0, 720)


def test_ingest_cli_motion_gated_and_perspective_args():
    parser = cli.build_parser()

    defaults = parser.parse_args(
        ["palworld", "ingest", "match.mp4", "--release", "release.json", "--out", "boardcast.json"]
    )
    assert defaults.palworld_action == "ingest"
    assert defaults.motion_gated is False
    assert defaults.dense_every == 1.5
    assert defaults.change_thresh == 6.0
    assert defaults.settle_thresh == 12.0
    assert defaults.max_gap == 12.0
    assert defaults.perspective is None

    custom = parser.parse_args(
        [
            "palworld",
            "ingest",
            "match.mp4",
            "--release",
            "release.json",
            "--out",
            "boardcast.json",
            "--motion-gated",
            "--dense-every",
            "2.0",
            "--change-thresh",
            "5.5",
            "--settle-thresh",
            "10.0",
            "--max-gap",
            "15.0",
            "--perspective",
            "0.05,0.05;0.95,0.05;0.95,0.95;0.05,0.95",
        ]
    )
    assert custom.motion_gated is True
    assert custom.dense_every == 2.0
    assert custom.change_thresh == 5.5
    assert custom.settle_thresh == 10.0
    assert custom.max_gap == 15.0
    assert custom.perspective == "0.05,0.05;0.95,0.05;0.95,0.95;0.05,0.95"


def test_ingest_palworld_match_motion_gated_wires_exact_frame_times(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    cv2 = pytest.importorskip("cv2")
    import numpy as np

    from cardvision.palworld import ingest as ingest_mod

    sets, cards, printings = _sample_seeds()
    cat_doc, _ = build_palworld_catalog_document(sets, cards, printings, region="all")
    catalog_path = tmp_path / "catalog.json"
    catalog_path.write_text(json.dumps(cat_doc), encoding="utf-8")
    release_path = tmp_path / "release.json"
    release_path.write_text(json.dumps({"catalog": {"path": "catalog.json"}}), encoding="utf-8")

    # Build a short 10s synthetic video with Board A (0..3s) -> Board B (3..10s).
    video_path = tmp_path / "match.avi"
    fps = 10.0
    writer = cv2.VideoWriter(str(video_path), cv2.VideoWriter_fourcc(*"MJPG"), fps, (320, 180))
    assert writer.isOpened()
    board_a = np.full((180, 320, 3), 25, dtype=np.uint8)
    board_b = board_a.copy()
    board_b[20:160, 120:300] = 235
    for idx in range(100):
        writer.write(board_a if idx < 30 else board_b)
    writer.release()

    def _fake_infer(frames_dir: Path, _release: Path, raw_jsonl_path: Path, **_kwargs) -> Path:
        extracted = sorted(frames_dir.glob("f_*.jpg"))
        lines: list[str] = []
        for f_idx, fpath in enumerate(extracted):
            rec = {
                "source": str(fpath),
                "frame": fpath.name,
                "t": 0.0,
                "analysisW": 1000,
                "analysisH": 1000,
                "boardGraph": {
                    "frameIndex": f_idx,
                    "tSec": 0.0,
                    "tracks": [
                        {
                            "trackId": "T1",
                            "state": "VISIBLE",
                            "box": [300, 600, 80, 110],
                            "lockedCardId": "EBP01-011",
                        }
                    ],
                },
            }
            lines.append(json.dumps(rec))
        raw_jsonl_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return raw_jsonl_path

    monkeypatch.setattr(ingest_mod, "_run_infer_bidirectional", _fake_infer)

    workdir = tmp_path / "work"
    out_path = tmp_path / "boardcast.json"
    summary = ingest_mod.ingest_palworld_match(
        str(video_path),
        release_path,
        out_path,
        workdir=workdir,
        motion_gated=True,
        dense_every=1.5,
        change_thresh=6.0,
        settle_thresh=12.0,
        max_gap_sec=12.0,
    )
    assert summary.frames >= 2
    saved_times = json.loads((workdir / "frames" / "frame_times.json").read_text(encoding="utf-8"))
    stamped_recs = [
        json.loads(line) for line in (workdir / "infer.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()
    ]
    assert [r["t"] for r in stamped_recs] == [saved_times[r["frame"]] for r in stamped_recs]
    bc = json.loads(out_path.read_text(encoding="utf-8"))
    assert bc["source"]["durationSec"] == pytest.approx(stamped_recs[-1]["t"], abs=0.05)


def test_horizontal_graveyard_zones_respect_180_degree_symmetry():
    from cardvision.palworld.boardcast import classify_table_zone

    # P1 (left player facing right): graveyard is bottom-left corner (before soul-area)
    assert classify_table_zone(0.15, 0.78, split="horizontal") == ("p1", "graveyard")
    assert classify_table_zone(0.12, 0.88, split="horizontal") == ("p1", "graveyard")
    # P1 outer left flank above graveyard is soul-area; center-left is base
    assert classify_table_zone(0.12, 0.40, split="horizontal") == ("p1", "soul-area")
    assert classify_table_zone(0.35, 0.45, split="horizontal") == ("p1", "base")

    # P2 (right player rotated 180° facing left): graveyard is top-right corner
    assert classify_table_zone(0.69, 0.05, split="horizontal") == ("p2", "graveyard")
    assert classify_table_zone(0.81, 0.06, split="horizontal") == ("p2", "graveyard")
    # P2 outer right flank below graveyard is soul-area; center-right is base
    assert classify_table_zone(0.88, 0.60, split="horizontal") == ("p2", "soul-area")
    assert classify_table_zone(0.62, 0.48, split="horizontal") == ("p2", "base")


def test_auto_graveyard_anchor_routes_discarded_pals_out_of_play():
    from cardvision.palworld.boardcast import build_boardcast_from_records

    sets, cards, printings = _sample_seeds()
    doc, _ = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-auto-graveyard.json")

    # Vertical layout where P1's graveyard sits at (0.74, 0.76) — slightly inside DEFAULT_ZONES's x>=0.80 —
    # and P2's graveyard sits at (0.25, 0.30) — slightly inside DEFAULT_ZONES's x<=0.20.
    # Multiple distinct cards cycle through both piles while real Base Pals sit in center slots.
    p1_grave_cycle = ["EBP01-011", "EBP01-015", "EBP01-025"]
    p2_grave_cycle = ["EBP01-015", "EBP01-011", "EBP01-025"]
    records = []
    for i in range(15):
        p1_g = p1_grave_cycle[i % len(p1_grave_cycle)]
        p2_g = p2_grave_cycle[i % len(p2_grave_cycle)]
        records.append(
            {
                "t": float(i * 6),
                "analysisW": 1000,
                "analysisH": 1000,
                "boardGraph": {
                    "tracks": [
                        # Real in-play P1 Base Pal in center
                        {
                            "trackId": "P1_BASE",
                            "state": "VISIBLE",
                            "box": [420, 560, 70, 100],
                            "lockedCardId": "EBP01-011",
                            "lockConfidence": 0.92,
                        },
                        # Discarded P1 Pal sitting on P1's shifted graveyard pile (0.74, 0.76)
                        {
                            "trackId": f"P1_GRAVE_{i % 3}",
                            "state": "VISIBLE",
                            "box": [705, 710, 70, 100],
                            "lockedCardId": p1_g,
                            "lockConfidence": 0.90,
                        },
                        # Real in-play P2 Base Pal in center
                        {
                            "trackId": "P2_BASE",
                            "state": "VISIBLE",
                            "box": [480, 300, 70, 100],
                            "lockedCardId": "EBP01-025",
                            "lockConfidence": 0.92,
                        },
                        # Discarded P2 Pal sitting on P2's shifted graveyard pile (0.25, 0.30)
                        {
                            "trackId": f"P2_GRAVE_{i % 3}",
                            "state": "VISIBLE",
                            "box": [215, 250, 70, 100],
                            "lockedCardId": p2_g,
                            "lockConfidence": 0.90,
                        },
                    ],
                },
            }
        )

    bc = build_boardcast_from_records(records, cat, split="vertical", leave_grace_frames=0)
    assert len(bc["turns"]) >= 1
    for turn in bc["turns"]:
        # Only the 1 real Base Pal is in play on each side — NEVER the graveyard pile card!
        assert [p["cardId"] for p in turn["p1"]["pals"]] == ["EBP01-011"]
        assert [p["cardId"] for p in turn["p2"]["pals"]] == ["EBP01-025"]
        # Discarded cards are captured in graveyardSeen / graveyardTop instead.
        assert turn["p1"]["graveyardTop"] is not None
        assert turn["p2"]["graveyardTop"] is not None
    # Non-soul cards in graveyard must never inflate Soul counts.
    assert bc["turns"][-1]["p1"]["souls"]["total"] == 0
    assert bc["turns"][-1]["p2"]["souls"]["total"] == 0


def test_parse_life_keyframes_inline_json_and_validation(tmp_path: Path):
    from cardvision.palworld.boardcast import parse_life_keyframes

    assert parse_life_keyframes(None) == {"p1": [], "p2": []}
    assert parse_life_keyframes("  ") == {"p1": [], "p2": []}

    parsed = parse_life_keyframes("p1:180=8, p2:240=6; P1:04:00=5, p1:180=7")
    assert parsed == {
        "p1": [(180.0, 7), (240.0, 5)],
        "p2": [(240.0, 6)],
    }

    kf_file = tmp_path / "life.json"
    kf_file.write_text(
        json.dumps(
            {
                "p1": [{"t": 60, "life": 9}, {"tSec": 120.5, "life": 4}],
                "p2": {"90": 8, "180": 0},
            }
        ),
        encoding="utf-8",
    )
    assert parse_life_keyframes(kf_file) == {
        "p1": [(60.0, 9), (120.5, 4)],
        "p2": [(90.0, 8), (180.0, 0)],
    }
    assert parse_life_keyframes(str(kf_file)) == {
        "p1": [(60.0, 9), (120.5, 4)],
        "p2": [(90.0, 8), (180.0, 0)],
    }
    assert parse_life_keyframes([{"side": "p2", "t": 45, "life": 7}]) == {
        "p1": [],
        "p2": [(45.0, 7)],
    }

    with pytest.raises(ValueError):
        parse_life_keyframes("p3:10=8")
    with pytest.raises(ValueError):
        parse_life_keyframes("p1:10=11")
    with pytest.raises(ValueError):
        parse_life_keyframes("p1:10=-1")
    with pytest.raises(ValueError):
        parse_life_keyframes("p1:-5=8")
    with pytest.raises(ValueError):
        parse_life_keyframes("not-a-keyframe")
    with pytest.raises(FileNotFoundError):
        parse_life_keyframes(str(tmp_path / "missing-life.json"))


def test_estimate_life_from_frame_and_side_state():
    from cardvision.palworld.boardcast import SideState, estimate_life_from_frame

    ss = SideState(label="Player 1", life=12)
    assert ss.life == 10
    assert SideState.from_dict({**ss.to_dict(), "life": 0}).life == 0
    assert SideState.from_dict({**ss.to_dict(), "life": -3}).life == 0

    # Explicit frame annotations take priority and preserve 0..10 cleanly.
    assert estimate_life_from_frame({"life": {"p1": 7, "p2": 0}}, "p1") == 7
    assert estimate_life_from_frame({"life": {"p1": 7, "p2": 0}}, "p2") == 0
    assert estimate_life_from_frame({"p1Life": 4}, "p1") == 4

    # Empty or face-up-only frames NEVER return 0 — they return None safely.
    assert estimate_life_from_frame({"analysisW": 1000, "analysisH": 1000, "boxes": []}, "p1") is None
    face_only = {
        "analysisW": 1000,
        "analysisH": 1000,
        "boxes": [{"class": "face", "confidence": 0.95, "box": [40, 560, 60, 80]}],
    }
    assert estimate_life_from_frame(face_only, "p1") is None

    # High-confidence face-down cards inside P1 Life zone (vertical x in [0, 0.18], y in [0.50, 0.90])
    # are deduplicated and low-confidence noise is ignored.
    rec = {
        "analysisW": 1000,
        "analysisH": 1000,
        "boxes": [
            {"class": "back", "confidence": 0.91, "box": [30, 540, 60, 50]},
            {"class": "back", "confidence": 0.88, "box": [32, 542, 60, 50]},  # duplicate overlap
            {"class": "back", "confidence": 0.87, "box": [30, 620, 60, 50]},
            {"class": "back", "confidence": 0.84, "box": [30, 700, 60, 50]},
            {"class": "back", "confidence": 0.40, "box": [30, 780, 60, 50]},  # below 0.65 threshold
            {"class": "back", "confidence": 0.95, "box": [450, 600, 60, 80]},  # outside Life zone
        ],
    }
    assert estimate_life_from_frame(rec, "p1", split="vertical") == 3
    assert estimate_life_from_frame(rec, "p2", split="vertical") is None


def test_boardcast_life_keyframes_and_conservative_life_zone_monotonic(tmp_path: Path):
    from cardvision.palworld.boardcast import (
        build_boardcast_from_records,
        decode_boardcast_fork_code,
        generate_boardcast_from_jsonl,
    )

    sets, cards, printings = _sample_seeds()
    doc, _ = build_palworld_catalog_document(sets, cards, printings, region="all")
    cat = parse_catalog(doc, source="test-life-keyframes.json")

    def _rec(t: float, tracks: list[dict], boxes: list[dict] | None = None) -> dict:
        out: dict = {"t": t, "analysisW": 1000, "analysisH": 1000, "boardGraph": {"tracks": tracks}}
        if boxes is not None:
            out["boxes"] = boxes
        return out

    p1_pal = {"trackId": "P1_A", "state": "VISIBLE", "box": [300, 600, 80, 110], "lockedCardId": "EBP01-011"}
    p1_s1 = {"trackId": "P1_S1", "state": "VISIBLE", "box": [240, 860, 80, 110], "lockedCardId": "ESOUL-001"}
    p2_s1 = {"trackId": "P2_S1", "state": "VISIBLE", "box": [480, 100, 80, 110], "lockedCardId": "ESOUL-001"}
    p2_s2 = {"trackId": "P2_S2", "state": "VISIBLE", "box": [580, 100, 80, 110], "lockedCardId": "ESOUL-001"}
    p2_pal = {"trackId": "P2_A", "state": "VISIBLE", "box": [480, 340, 80, 110], "lockedCardId": "ETD03-002"}

    # 3 turns: T1 (t=0..18), T2 (t=24..42), T3 (t=48..60).
    records = [
        _rec(0.0, [p1_pal, p1_s1, p2_s1]),
        _rec(12.0, [p1_pal, p1_s1, p2_s1]),
        _rec(24.0, [p1_pal, p1_s1, p2_s1, p2_s2, p2_pal]),
        _rec(36.0, [p1_pal, p1_s1, p2_s1, p2_s2, p2_pal]),
        _rec(48.0, [p1_pal, p1_s1, p2_s1, p2_s2, p2_pal, {"trackId": "P1_S2", "state": "VISIBLE", "box": [340, 860, 80, 110], "lockedCardId": "ESOUL-001"}]),
        _rec(60.0, [p1_pal, p1_s1, p2_s1, p2_s2, p2_pal, {"trackId": "P1_S2", "state": "VISIBLE", "box": [340, 860, 80, 110], "lockedCardId": "ESOUL-001"}]),
    ]

    # Non-monotonic keyframe p1:36=9 after p1:12=7 must stay monotonically clamped at 7, and p2:48=0 emits 0 cleanly!
    bc = build_boardcast_from_records(
        records,
        cat,
        split="vertical",
        min_turn_gap_sec=18.0,
        leave_grace_frames=0,
        life_overrides="p1:12=7,p1:36=9,p2:24=5,p2:48=0",
    )
    assert len(bc["turns"]) == 3
    assert [t["p1"]["life"] for t in bc["turns"]] == [7, 7, 7]
    assert [t["p2"]["life"] for t in bc["turns"]] == [10, 5, 0]
    # Fork code safely clamps life=0 -> 1 for playable simulator fork while boardcast.json keeps 0.
    fork_final = decode_boardcast_fork_code(bc["turns"][2]["forkP1Code"])
    assert fork_final is not None and fork_final["p"][1]["life"] == 1

    # Also test face-down Life-zone visual detection with single-frame occlusion noise ignored:
    def _life_boxes(count: int) -> list[dict]:
        return [
            {"class": "back", "confidence": 0.90, "box": [30, 520 + i * 36, 50, 28]}
            for i in range(count)
        ]

    # Sequence for P1 face-down Life cards: 8, 8, (0 occluded blip), 8, 6, 6, (9 noisy extra), 6
    # Expected monotonic confirmed series: 10 -> 8 -> 8 -> 8 -> 8 -> 6 -> 6 -> 6
    vis_counts = [8, 8, 0, 8, 6, 6, 9, 6]
    vis_records = [
        _rec(float(i * 10), [p1_pal, p1_s1, p2_s1], boxes=_life_boxes(cnt))
        for i, cnt in enumerate(vis_counts)
    ]
    bc_vis = build_boardcast_from_records(
        vis_records,
        cat,
        split="vertical",
        min_turn_gap_sec=100.0,
        leave_grace_frames=0,
    )
    assert bc_vis["turns"][0]["p1"]["life"] == 6
    assert bc_vis["turns"][0]["p2"]["life"] == 10  # never invented drop on P2!

    # Test CLI round-trip via generate_boardcast_from_jsonl with --life-keyframes.
    jsonl_path = tmp_path / "infer.jsonl"
    jsonl_path.write_text("\n".join(json.dumps(r) for r in records) + "\n", encoding="utf-8")
    cat_path = tmp_path / "catalog.json"
    cat_path.write_text(json.dumps(doc), encoding="utf-8")
    out_path = tmp_path / "boardcast.json"
    generate_boardcast_from_jsonl(
        jsonl_path,
        cat_path,
        out_path,
        split="vertical",
        min_turn_gap_sec=18.0,
        leave_grace_frames=0,
        life_overrides="p1:0=8,p2:24=4",
    )
    written = json.loads(out_path.read_text(encoding="utf-8"))
    assert [t["p1"]["life"] for t in written["turns"]] == [8, 8, 8]
    assert [t["p2"]["life"] for t in written["turns"]] == [10, 4, 4]


def test_palworld_cli_life_keyframes_flags():
    from cardvision.cli import build_parser

    parser = build_parser()
    bc_args = parser.parse_args(
        [
            "palworld",
            "boardcast",
            "--jsonl",
            "a.jsonl",
            "--catalog",
            "c.json",
            "--out",
            "out.json",
            "--life-keyframes",
            "p1:180=8,p2:240=6",
        ]
    )
    assert bc_args.life_keyframes == "p1:180=8,p2:240=6"

    ing_args = parser.parse_args(
        [
            "palworld",
            "ingest",
            "match.mp4",
            "--release",
            "release.json",
            "--out",
            "out.json",
            "--life-keyframes",
            "life.json",
        ]
    )
    assert ing_args.life_keyframes == "life.json"


def test_obs_overlay_routes_sse_and_zero_innerhtml():
    import re
    import shutil
    import subprocess
    import threading
    import urllib.error
    import urllib.request

    root = Path(__file__).resolve().parents[1]
    tracker_dir = root / "examples" / "palworld-tracker"

    # Security hygiene: zero `.innerHTML` anywhere in palworld-tracker source files.
    for path in sorted(tracker_dir.iterdir()):
        if path.suffix in {".html", ".js", ".ts", ".mjs"}:
            assert ".innerHTML" not in path.read_text(encoding="utf-8"), path.name

    node = shutil.which("node")
    if not node:
        pytest.skip("node not available on PATH")

    proc = subprocess.Popen(
        [node, str(tracker_dir / "serve.mjs"), "--obs-only", "--port", "0"],
        cwd=str(root),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert proc.stdout is not None
        base_url: str | None = None
        for _ in range(20):
            line = proc.stdout.readline()
            if not line:
                break
            m = re.search(r"http://127\.0\.0\.1:(\d+)/obs", line)
            if m:
                base_url = f"http://127.0.0.1:{m.group(1)}"
                break
        assert base_url is not None, f"serve.mjs did not report OBS URL (rc={proc.poll()})"

        # Verify /obs, /overlay, /obs.css, /obs.js serve cleanly.
        for route, expected_ct, needle in (
            ("/obs", "text/html", "/obs.js"),
            ("/overlay", "text/html", "card-spotlight"),
            ("/obs.css", "text/css", ".bg-chroma"),
            ("/obs.js", "application/javascript", "tabletopcv-obs-overlay"),
        ):
            with urllib.request.urlopen(f"{base_url}{route}", timeout=5) as resp:
                assert resp.status == 200
                assert expected_ct in resp.headers.get("Content-Type", "")
                body = resp.read().decode("utf-8")
                assert needle in body

        # Initial GET /api/obs-state
        with urllib.request.urlopen(f"{base_url}/api/obs-state", timeout=5) as resp:
            assert resp.status == 200
            initial = json.loads(resp.read().decode("utf-8"))
            assert initial["ok"] is True
            assert initial["seq"] == 0
            assert initial["state"] is None

        # POST /api/obs-state updates state
        payload = {
            "source": "boardcast",
            "turnNumber": 5,
            "activePlayer": "p1",
            "spotlight": {
                "id": "EBP01-011",
                "name": "Rooby",
                "kind": "pal",
                "color": "Red",
                "cost": 1,
                "power": 300,
                "strike": 1,
            },
            "board": {
                "p1": {"label": "Alice", "life": 7, "soulsStanding": 3, "soulsTotal": 4, "pals": 2, "grave": 1},
                "p2": {"label": "Bob", "life": 6, "soulsStanding": 2, "soulsTotal": 4, "pals": 1, "grave": 2},
            },
        }
        req = urllib.request.Request(
            f"{base_url}/api/obs-state",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            assert resp.status == 200
            posted = json.loads(resp.read().decode("utf-8"))
            assert posted["ok"] is True
            assert posted["seq"] == 1

        # GET /api/obs-state returns posted state
        with urllib.request.urlopen(f"{base_url}/api/obs-state", timeout=5) as resp:
            fetched = json.loads(resp.read().decode("utf-8"))
            assert fetched["seq"] == 1
            assert fetched["state"]["spotlight"]["id"] == "EBP01-011"
            assert fetched["state"]["board"]["p1"]["life"] == 7

        # SSE stream receives existing state AND a newly pushed state
        sse_events: list[dict] = []

        def _read_sse() -> None:
            with urllib.request.urlopen(f"{base_url}/api/obs-state?stream=1", timeout=5) as resp:
                assert "text/event-stream" in resp.headers.get("Content-Type", "")
                for raw_line in resp:
                    line = raw_line.decode("utf-8").strip()
                    if line.startswith("data:"):
                        sse_events.append(json.loads(line[5:].strip()))
                        if len(sse_events) >= 2:
                            break

        reader = threading.Thread(target=_read_sse, daemon=True)
        reader.start()

        # Wait briefly for initial SSE snapshot, then push a second update.
        import time

        deadline = time.monotonic() + 3.0
        while not sse_events and time.monotonic() < deadline:
            time.sleep(0.05)
        assert len(sse_events) >= 1 and sse_events[0]["seq"] == 1

        payload2 = {**payload, "turnNumber": 6}
        req2 = urllib.request.Request(
            f"{base_url}/api/obs-state",
            data=json.dumps(payload2).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req2, timeout=5) as resp:
            assert resp.status == 200
        reader.join(timeout=3.0)
        assert len(sse_events) >= 2
        assert sse_events[1]["seq"] == 2
        assert sse_events[1]["state"]["turnNumber"] == 6

        # Invalid JSON returns 400
        bad_req = urllib.request.Request(
            f"{base_url}/api/obs-state",
            data=b"{bad",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            urllib.request.urlopen(bad_req, timeout=5)
        assert exc_info.value.code == 400
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_caster_deck_routes_catalog_sse_and_zero_innerhtml(tmp_path: Path):
    import re
    import shutil
    import subprocess
    import threading
    import time
    import urllib.request

    root = Path(__file__).resolve().parents[1]
    tracker_dir = root / "examples" / "palworld-tracker"

    # Security hygiene: zero `.innerHTML` across all palworld-tracker source files.
    checked_files = [
        p for p in sorted(tracker_dir.iterdir()) if p.suffix in {".html", ".js", ".ts", ".mjs"}
    ]
    assert any(p.name == "caster.html" for p in checked_files)
    assert any(p.name == "caster.js" for p in checked_files)
    for path in checked_files:
        assert ".innerHTML" not in path.read_text(encoding="utf-8"), path.name

    # Navigation links to /caster exist on both / (overlay.html) and /boardcast (boardcast.html).
    assert 'href="/caster"' in (tracker_dir / "overlay.html").read_text(encoding="utf-8")
    assert 'href="/caster"' in (tracker_dir / "boardcast.html").read_text(encoding="utf-8")

    node = shutil.which("node")
    if not node:
        pytest.skip("node not available on PATH")

    # Prepare a minimal --release directory containing catalog.json so /release/catalog.json is verified too.
    release_dir = tmp_path / "release"
    release_dir.mkdir()
    sample_catalog = {
        "game": "palworld",
        "cards": [
            {
                "id": "EBP01-025",
                "name": "Jormuntide Ignis",
                "kind": "pal",
                "extra": {"color": "Red", "cost": 7, "power": 1500, "strike": 3},
            }
        ],
    }
    (release_dir / "catalog.json").write_text(json.dumps(sample_catalog), encoding="utf-8")

    proc = subprocess.Popen(
        [node, str(tracker_dir / "serve.mjs"), "--release", str(release_dir), "--port", "0"],
        cwd=str(root),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert proc.stdout is not None
        base_url: str | None = None
        saw_caster_banner = False
        for _ in range(25):
            line = proc.stdout.readline()
            if not line:
                break
            m = re.search(r"OBS Caster Deck:\s+(http://127\.0\.0\.1:(\d+))/caster", line)
            if m:
                base_url = m.group(1)
                saw_caster_banner = True
                break
        assert saw_caster_banner and base_url is not None, (
            f"serve.mjs did not print OBS Caster Deck banner (rc={proc.poll()})"
        )

        # Verify /caster, /caster/, /caster.js, /caster.css, and /release/catalog.json serve cleanly.
        for route, expected_ct, needle in (
            ("/caster", "text/html", "/caster.js"),
            ("/caster/", "text/html", "card-search-input"),
            ("/caster.css", "text/css", ".cal-canvas"),
            ("/caster.js", "application/javascript", "tabletopcv:playmat-calibration"),
            ("/release/catalog.json", "application/json", "EBP01-025"),
        ):
            with urllib.request.urlopen(f"{base_url}{route}", timeout=5) as resp:
                assert resp.status == 200
                assert expected_ct in resp.headers.get("Content-Type", "")
                body = resp.read().decode("utf-8")
                assert needle in body

        # Verify Caster POST /api/obs-state broadcasts cleanly over SSE /api/obs-state?stream=1.
        sse_events: list[dict] = []

        def _listen_sse() -> None:
            with urllib.request.urlopen(f"{base_url}/api/obs-state?stream=1", timeout=5) as resp:
                assert "text/event-stream" in resp.headers.get("Content-Type", "")
                for raw_line in resp:
                    line = raw_line.decode("utf-8").strip()
                    if line.startswith("data:"):
                        sse_events.append(json.loads(line[5:].strip()))
                        if len(sse_events) >= 2:
                            break

        reader = threading.Thread(target=_listen_sse, daemon=True)
        reader.start()
        time.sleep(0.15)

        spotlight_payload = {
            "source": "caster",
            "turnNumber": 4,
            "activePlayer": "p1",
            "timeOfDay": "night",
            "headline": "Turn 4 Lethal Push",
            "clearSpotlight": False,
            "spotlight": {
                "id": "EBP01-025",
                "name": "Jormuntide Ignis",
                "kind": "pal",
                "color": "Red",
                "cost": 7,
                "power": 1500,
                "strike": 3,
            },
            "board": {
                "p1": {"label": "Alice", "life": 8, "soulsStanding": 4, "soulsTotal": 5, "pals": 3, "grave": 4},
                "p2": {"label": "Bob", "life": 2, "soulsStanding": 2, "soulsTotal": 4, "pals": 1, "grave": 7},
            },
        }
        req1 = urllib.request.Request(
            f"{base_url}/api/obs-state",
            data=json.dumps(spotlight_payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req1, timeout=5) as resp:
            assert resp.status == 200
            assert json.loads(resp.read().decode("utf-8"))["seq"] == 1

        clear_payload = {**spotlight_payload, "spotlight": None, "clearSpotlight": True}
        req2 = urllib.request.Request(
            f"{base_url}/api/obs-state",
            data=json.dumps(clear_payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req2, timeout=5) as resp:
            assert resp.status == 200
            assert json.loads(resp.read().decode("utf-8"))["seq"] == 2

        reader.join(timeout=3.0)
        assert len(sse_events) == 2
        assert sse_events[0]["state"]["spotlight"]["id"] == "EBP01-025"
        assert sse_events[0]["state"]["headline"] == "Turn 4 Lethal Push"
        assert sse_events[1]["state"]["clearSpotlight"] is True
        assert sse_events[1]["state"]["spotlight"] is None
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()


def test_obs_native_dock_scene_collection_ws_and_text_output(tmp_path: Path):
    import base64
    import hashlib
    import re
    import shutil
    import subprocess
    import urllib.parse
    import urllib.request

    root = Path(__file__).resolve().parents[1]
    tracker_dir = root / "examples" / "palworld-tracker"

    # Security hygiene: zero `.innerHTML` across all palworld-tracker source files, including new OBS modules.
    checked_files = [
        p for p in sorted(tracker_dir.iterdir()) if p.suffix in {".html", ".js", ".ts", ".mjs"}
    ]
    checked_names = {p.name for p in checked_files}
    assert {"obs-scene.js", "obs-ws.js", "caster.html", "caster.js", "serve.mjs"} <= checked_names
    for path in checked_files:
        assert ".innerHTML" not in path.read_text(encoding="utf-8"), path.name

    node = shutil.which("node")
    if not node:
        pytest.skip("node not available on PATH")

    # Verify --help documents --obs-text-dir cleanly.
    help_proc = subprocess.run(
        [node, str(tracker_dir / "serve.mjs"), "--help"],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=True,
    )
    assert "--obs-text-dir" in help_proc.stdout

    # Verify OBS WebSocket v5 SHA-256 challenge-response matches official spec in Node.
    pw, salt, challenge = "supersecret", "lM1G234567890==", "challenge-token-xyz"
    expected_secret = base64.b64encode(hashlib.sha256((pw + salt).encode("utf-8")).digest()).decode("ascii")
    expected_auth = base64.b64encode(hashlib.sha256((expected_secret + challenge).encode("utf-8")).digest()).decode("ascii")
    ws_check = subprocess.run(
        [
            node,
            "--input-type=module",
            "-e",
            (
                f"import {{ computeObsAuth }} from {json.dumps(str(tracker_dir / 'obs-ws.js'))};"
                f"console.log(await computeObsAuth({json.dumps(pw)}, {json.dumps(salt)}, {json.dumps(challenge)}));"
            ),
        ],
        cwd=str(root),
        capture_output=True,
        text=True,
        check=True,
    )
    assert ws_check.stdout.strip() == expected_auth

    # Prepare --images dir + a secret file outside it to verify path-traversal protection.
    images_dir = tmp_path / "images"
    images_dir.mkdir()
    sample_card_png = b"\x89PNG\r\n\x1a\nCARD-EBP01-025-BYTES"
    (images_dir / "EBP01-025.png").write_bytes(sample_card_png)
    outside_secret = tmp_path / "secret.png"
    outside_secret.write_bytes(b"\x89PNG\r\n\x1a\nTOP-SECRET-OUTSIDE-IMAGES-DIR")
    obs_text_dir = tmp_path / "obs-text-out" / "nested"

    proc = subprocess.Popen(
        [
            node,
            str(tracker_dir / "serve.mjs"),
            "--obs-only",
            "--images",
            str(images_dir),
            "--obs-text-dir",
            str(obs_text_dir),
            "--port",
            "0",
        ],
        cwd=str(root),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        assert proc.stdout is not None
        base_url: str | None = None
        banner_lines: list[str] = []
        for _ in range(30):
            line = proc.stdout.readline()
            if not line:
                break
            banner_lines.append(line.strip())
            m = re.search(r"OBS Custom Dock:\s+(http://127\.0\.0\.1:(\d+))/caster\?dock=1", line)
            if m:
                base_url = m.group(1)
            if "OBS Text Output:" in line:
                break
        banner = "\n".join(banner_lines)
        assert base_url is not None, f"Missing OBS Custom Dock banner (rc={proc.poll()}): {banner}"
        assert f"OBS Text Output:      {obs_text_dir.resolve()}" in banner

        # Verify /caster?dock=1, /obs-scene.js, and /obs-ws.js serve cleanly.
        for route, expected_ct, needle in (
            ("/caster?dock=1", "text/html", "obs-ws-connect-btn"),
            ("/obs-scene.js", "application/javascript", "buildObsSceneCollection"),
            ("/obs-ws.js", "application/javascript", "ObsWebSocketClient"),
        ):
            with urllib.request.urlopen(f"{base_url}{route}", timeout=5) as resp:
                assert resp.status == 200
                assert expected_ct in resp.headers.get("Content-Type", "")
                assert needle in resp.read().decode("utf-8")

        # Verify GET /api/obs-scene-collection.json for both 1920x1080 and 1280x720.
        for w, h in ((1920, 1080), (1280, 720)):
            with urllib.request.urlopen(
                f"{base_url}/api/obs-scene-collection.json?width={w}&height={h}",
                timeout=5,
            ) as resp:
                assert resp.status == 200
                assert "application/json" in resp.headers.get("Content-Type", "")
                cd = resp.headers.get("Content-Disposition", "")
                assert "attachment" in cd and "PalworldTCG-OBS-Scenes.json" in cd
                scene_doc = json.loads(resp.read().decode("utf-8"))

            assert scene_doc["current_scene"] == "Palworld TCG - Live Tabletop (Corner)"
            assert scene_doc["current_program_scene"] == "Palworld TCG - Live Tabletop (Corner)"
            assert scene_doc["name"] == "Palworld TCG Boardcast"
            assert [s["name"] for s in scene_doc["scene_order"]] == [
                "Palworld TCG - Live Tabletop (Corner)",
                "Palworld TCG - Lower Third",
                "Palworld TCG - Hosted Overlay Relay",
            ]
            assert isinstance(scene_doc["modules"], dict)
            sources = scene_doc["sources"]
            # Zero em dashes anywhere in scene/source names.
            for src in sources:
                assert "\u2014" not in src["name"], src["name"]

            browser_sources = [s for s in sources if s["id"] == "browser_source"]
            scene_sources = {s["name"]: s for s in sources if s["id"] == "scene"}
            assert len(scene_sources) == 3
            assert len(browser_sources) == 4
            for bs in browser_sources:
                assert bs["versioned_id"] == "browser_source"
                assert bs["settings"]["width"] == w
                assert bs["settings"]["height"] == h
                assert bs["settings"]["fps"] == 30
                assert "rgba(0, 0, 0, 0)" in bs["settings"]["css"]

            corner_items = {it["name"]: it for it in scene_sources["Palworld TCG - Live Tabletop (Corner)"]["settings"]["items"]}
            assert corner_items["Palworld TCG - Overlay (Corner)"]["visible"] is True
            assert corner_items["Palworld TCG - Live CV Boxes"]["visible"] is False

            by_name = {s["name"]: s for s in browser_sources}
            assert by_name["Palworld TCG - Overlay (Corner)"]["settings"]["url"] == (
                f"{base_url}/obs?layout=corner&bg=transparent&showBoard=1&calloutSec=7"
            )
            assert by_name["Palworld TCG - Live CV Boxes"]["settings"]["url"] == f"{base_url}/?transparent=1"
            assert by_name["Palworld TCG - Overlay (Lower Third)"]["settings"]["url"] == (
                f"{base_url}/obs?layout=lower-third&bg=transparent&showBoard=1&calloutSec=7"
            )
            encoded_relay = urllib.parse.quote(f"{base_url}/api/obs-state", safe="")
            assert by_name["Palworld TCG - Hosted Relay Overlay"]["settings"]["url"] == (
                f"https://palworldcenter.com/play/boardcast/overlay?relay={encoded_relay}"
                "&layout=corner&bg=transparent&callout=1&board=1"
            )

        # Verify GET /api/obs-state reports obsTextDirEnabled=True without exposing host path.
        with urllib.request.urlopen(f"{base_url}/api/obs-state", timeout=5) as resp:
            raw_state = resp.read().decode("utf-8")
            assert str(obs_text_dir) not in raw_state
            state_doc = json.loads(raw_state)
            assert state_doc["obsTextDirEnabled"] is True

        # Initial --obs-text-dir files exist immediately on startup.
        assert (obs_text_dir / "p1_life.txt").read_text(encoding="utf-8") == "10"
        assert (obs_text_dir / "spotlight_card.png").read_bytes().startswith(b"\x89PNG\r\n\x1a\n")

        # POST /api/obs-state updates all text files + copies matching spotlight card PNG.
        payload = {
            "source": "caster",
            "turnNumber": 5,
            "activePlayer": "p2",
            "timeOfDay": "night",
            "headline": "Turn 5 Lethal Swing",
            "clearSpotlight": False,
            "spotlight": {
                "id": "EBP01-025",
                "name": "Jormuntide Ignis",
                "kind": "pal",
                "color": "Red",
                "cost": 7,
                "power": 1500,
                "strike": 3,
                "rulesText": "[On Deploy] Deal 600 damage.",
            },
            "board": {
                "p1": {"label": "Alice", "life": 7, "soulsStanding": 3, "soulsTotal": 5, "pals": 2, "grave": 4},
                "p2": {"label": "Bob", "life": 4, "soulsStanding": 2, "soulsTotal": 4, "pals": 3, "grave": 6},
            },
        }
        req = urllib.request.Request(
            f"{base_url}/api/obs-state",
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            assert resp.status == 200

        assert (obs_text_dir / "p1_name.txt").read_text(encoding="utf-8") == "Alice"
        assert (obs_text_dir / "p1_life.txt").read_text(encoding="utf-8") == "7"
        assert (obs_text_dir / "p1_souls.txt").read_text(encoding="utf-8") == "3/5"
        assert (obs_text_dir / "p1_pals.txt").read_text(encoding="utf-8") == "2"
        assert (obs_text_dir / "p1_grave.txt").read_text(encoding="utf-8") == "4"
        assert (obs_text_dir / "p2_name.txt").read_text(encoding="utf-8") == "Bob"
        assert (obs_text_dir / "p2_life.txt").read_text(encoding="utf-8") == "4"
        assert (obs_text_dir / "p2_souls.txt").read_text(encoding="utf-8") == "2/4"
        assert (obs_text_dir / "p2_pals.txt").read_text(encoding="utf-8") == "3"
        assert (obs_text_dir / "p2_grave.txt").read_text(encoding="utf-8") == "6"
        assert (obs_text_dir / "turn.txt").read_text(encoding="utf-8") == "Turn 5"
        assert (obs_text_dir / "time_of_day.txt").read_text(encoding="utf-8") == "Night"
        assert (obs_text_dir / "active_player.txt").read_text(encoding="utf-8") == "Bob"
        assert (obs_text_dir / "headline.txt").read_text(encoding="utf-8") == "Turn 5 Lethal Swing"
        assert (obs_text_dir / "spotlight_card_id.txt").read_text(encoding="utf-8") == "EBP01-025"
        assert (obs_text_dir / "spotlight_card_name.txt").read_text(encoding="utf-8") == "Jormuntide Ignis"
        stats_txt = (obs_text_dir / "spotlight_card_stats.txt").read_text(encoding="utf-8")
        assert "Pal" in stats_txt and "Power 1500" in stats_txt and "Strike 3" in stats_txt
        assert (obs_text_dir / "spotlight_card_rules.txt").read_text(encoding="utf-8") == "[On Deploy] Deal 600 damage."
        assert (obs_text_dir / "spotlight_card.png").read_bytes() == sample_card_png
        assert not list(obs_text_dir.glob("*.tmp"))

        # Path-traversal protection: ../secret.png must never be copied.
        traversal_payload = {
            **payload,
            "spotlight": {"id": "UNKNOWN-001", "name": "Traversal Test", "art": "../secret.png"},
        }
        req_trav = urllib.request.Request(
            f"{base_url}/api/obs-state",
            data=json.dumps(traversal_payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_trav, timeout=5) as resp:
            assert resp.status == 200
        trav_png = (obs_text_dir / "spotlight_card.png").read_bytes()
        assert trav_png.startswith(b"\x89PNG\r\n\x1a\n")
        assert b"TOP-SECRET" not in trav_png

        # clearSpotlight: True empties spotlight text files and writes valid 1x1 transparent PNG.
        clear_payload = {**payload, "clearSpotlight": True, "spotlight": None}
        req_clear = urllib.request.Request(
            f"{base_url}/api/obs-state",
            data=json.dumps(clear_payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_clear, timeout=5) as resp:
            assert resp.status == 200

        for fname in (
            "spotlight_card_id.txt",
            "spotlight_card_name.txt",
            "spotlight_card_stats.txt",
            "spotlight_card_rules.txt",
        ):
            assert (obs_text_dir / fname).read_text(encoding="utf-8") == "", fname
        cleared_png = (obs_text_dir / "spotlight_card.png").read_bytes()
        assert cleared_png.startswith(b"\x89PNG\r\n\x1a\n")
        assert len(cleared_png) == 68
        from io import BytesIO
        from PIL import Image

        with Image.open(BytesIO(cleared_png)) as im:
            assert im.size == (1, 1)
            assert im.convert("RGBA").getpixel((0, 0)) == (0, 0, 0, 0)
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()






