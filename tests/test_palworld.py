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


def test_ingest_youtube_id_parser_and_cli_registration(tmp_path: Path, capsys: pytest.CaptureFixture[str]):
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

    # Timestamp stamping helper writes idx * every cleanly.
    raw = tmp_path / "infer-raw.jsonl"
    stamped = tmp_path / "infer.jsonl"
    raw.write_text('{"frame":0}\n{"frame":1}\n{"frame":2}\n', encoding="utf-8")
    count = stamp_infer_timestamps(raw, stamped, every=8.0)
    assert count == 3
    recs = [json.loads(line) for line in stamped.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert [r["t"] for r in recs] == [0.0, 8.0, 16.0]

    # Verify CLI registration and --help output for `tabletopcv palworld ingest`.
    with pytest.raises(SystemExit) as excinfo:
        cli.main(["palworld", "ingest", "--help"])
    assert excinfo.value.code == 0
    help_text = capsys.readouterr().out
    assert "--release" in help_text
    assert "--every" in help_text
    assert "--split" in help_text
    assert "--exclude-rect" in help_text
    assert "--workdir" in help_text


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

