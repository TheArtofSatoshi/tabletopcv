// SPDX-License-Identifier: Apache-2.0
// Unit tests for the Palworld Official Card Game live match & broadcast tracker
// (`examples/palworld-tracker/deck-export.ts`, `zones.ts`, `match-tracker.ts`, `vod-timeline.ts`).

import { describe, expect, it } from "vitest";

import {
  BOARDCAST_KIND,
  BOARDCAST_SCHEMA_VERSION,
  buildBoardcastForkUrl,
  buildBoardcastFromSnapshots,
  buildTurnForkCodes,
  decodeBoardcastForkCode,
  encodeBoardcastForkCode,
  FORK_CODE_PREFIX,
  resolveStepSideBoard,
  segmentBoardcastTurns,
  type BoardcastForkPayloadV1,
  type BoardcastTurnForkInput,
} from "../../examples/palworld-tracker/boardcast.js";
import {
  buildPalworldCenterImportUrl,
  DECK_CODE_PREFIX,
  decodePwcDeckCode,
  encodePwcDeckCode,
  formatPalworldDeckTextList,
  type PlayerInferredDeck,
} from "../../examples/palworld-tracker/deck-export.js";
import { PalworldMatchTracker, type PalworldMatchSnapshot } from "../../examples/palworld-tracker/match-tracker.js";
import type { PalworldVodTimelineJson } from "../../examples/palworld-tracker/vod-timeline.js";
import {
  buildPalworldZonePriors,
  classifyCardOrientation,
  classifyTableZone,
  DEFAULT_PALWORLD_LAYOUT,
  extractPalworldCatalogMeta,
  parsePalworldDecklist,
} from "../../examples/palworld-tracker/zones.js";
import type { Quad } from "../src/boxes.js";
import type { TrackSnapshot } from "../src/board-graph.js";

function makeSnap(
  trackId: string,
  cardId: string,
  name: string,
  box: readonly [number, number, number, number],
  state: TrackSnapshot["state"] = "VISIBLE",
  quad: Quad | null = null,
): TrackSnapshot {
  return {
    frameIndex: 0,
    tSec: 1,
    trackId,
    cls: 0,
    state,
    provenance: "observed",
    box,
    quad,
    occludedBy: [],
    occludedByTrackIds: [],
    occlusionReasons: [],
    lockedCardId: cardId,
    lockedName: name,
    lockedIdentity: cardId,
    lockConfidence: 0.9,
    rawConfidence: 0.9,
    confirmed: true,
    movingDebounced: false,
    rawTopId: cardId,
    rawTopName: name,
    rawAccepted: true,
    qualityScore: 0.9,
    overlapFrac: 0,
    motionScore: 0,
    propagatedBackward: false,
    detIndex: null,
  };
}

/** Build a rotated rectangle quad centered at `(cx, cy)` with width `w`, height `h`, rotated by `deg` CW. */
function makeRotatedQuad(cx: number, cy: number, w: number, h: number, deg: number): Quad {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const corners: readonly [number, number][] = [
    [-w / 2, -h / 2],
    [w / 2, -h / 2],
    [w / 2, h / 2],
    [-w / 2, h / 2],
  ];
  const rotated = corners.map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c] as const);
  return [rotated[0]!, rotated[1]!, rotated[2]!, rotated[3]!];
}

const SAMPLE_CATALOG = {
  game: "palworld",
  cards: [
    {
      id: "ETD01-001",
      name: "Grizzbolt – Rumbling Tank",
      kind: "pal",
      extra: {
        color: "Red",
        cost: 7,
        power: 1600,
        strike: 4,
        lucky: true,
        elements: ["Electric"],
        palworldCenterUrl: "https://palworldcenter.com/cards/ETD01-001",
      },
    },
    {
      id: "EBP01-009",
      name: "Chillet",
      kind: "pal",
      extra: {
        color: "Blue",
        cost: 3,
        power: 800,
        strike: 2,
        elements: ["Ice", "Dragon"],
        palworldCenterUrl: "https://palworldcenter.com/cards/EBP01-009",
      },
    },
    {
      id: "EBP01-015",
      name: "Mounted Machine Gun",
      kind: "structure",
      extra: {
        color: "Red",
        cost: 4,
        durability: 1000,
        workSuitability: ["Handiwork"],
        palworldCenterUrl: "https://palworldcenter.com/cards/EBP01-015",
      },
    },
    {
      id: "ESOUL-001",
      name: "Soul",
      kind: "soul",
      extra: {
        palworldCenterUrl: "https://palworldcenter.com/cards/ESOUL-001",
      },
    },
    {
      id: "EBP01-047",
      name: "Pal Sphere",
      kind: "event",
      extra: {
        color: "Blue",
        cost: 4,
        quick: true,
        palworldCenterUrl: "https://palworldcenter.com/cards/EBP01-047",
      },
    },
  ],
};

describe("Palworld tabletop zones, orientation, and decklist parser", () => {
  it("classifies Standing vs Rested for portrait Pals/Souls and landscape Structures", () => {
    expect(classifyCardOrientation([100, 400, 72, 100], "pal")).toBe("stand");
    expect(classifyCardOrientation([100, 400, 100, 72], "pal")).toBe("rest");
    expect(classifyCardOrientation([100, 600, 65, 92], "soul")).toBe("stand");
    expect(classifyCardOrientation([100, 600, 92, 65], "soul")).toBe("rest");
    expect(classifyCardOrientation([300, 400, 100, 72], "structure")).toBe("stand");
    expect(classifyCardOrientation([300, 400, 72, 100], "structure")).toBe("rest");
  });

  it("classifies tilted/rotated cards accurately via 4-corner quad long-edge direction", () => {
    // Portrait card (63x88) tilted 25° CW is still standing, even with a near-square AABB.
    const palStandingTilted = makeRotatedQuad(300, 600, 63, 88, 25);
    expect(classifyCardOrientation([250, 550, 100, 100], "pal", palStandingTilted)).toBe("stand");
    expect(classifyCardOrientation([250, 550, 100, 100], "soul", palStandingTilted)).toBe("stand");

    // Portrait card rotated 55° CW has AABB ratio ~1.06 (< 1.08 box threshold) yet long edge is clearly horizontal -> rest.
    const palRestedTilted = makeRotatedQuad(300, 600, 63, 88, 55);
    expect(classifyCardOrientation([246, 549, 108, 102], "pal", palRestedTilted)).toBe("rest");

    // Landscape Structure (88x63) tilted 20° CW -> long edge is horizontal -> stand.
    const structStandingTilted = makeRotatedQuad(400, 600, 88, 63, 20);
    expect(classifyCardOrientation([350, 550, 100, 100], "structure", structStandingTilted)).toBe("stand");

    // Landscape Structure rotated 60° CW (30° off vertical) -> long edge is vertical -> rest.
    const structRestedTilted = makeRotatedQuad(400, 600, 88, 63, 60);
    expect(classifyCardOrientation([350, 550, 100, 100], "structure", structRestedTilted)).toBe("rest");

    // Counter-clockwise corner ordering produces the exact same orientation.
    const ccwRested: Quad = [palRestedTilted[0], palRestedTilted[3], palRestedTilted[2], palRestedTilted[1]];
    expect(classifyCardOrientation([246, 549, 108, 102], "pal", ccwRested)).toBe("rest");

    // Ambiguous 45° quad or square quad falls back cleanly to box aspect ratio.
    const diagQuad = makeRotatedQuad(300, 600, 63, 88, 45);
    expect(classifyCardOrientation([250, 550, 100, 72], "pal", diagQuad)).toBe("rest");
    expect(classifyCardOrientation([250, 550, 72, 100], "pal", diagQuad)).toBe("stand");
    expect(classifyCardOrientation([250, 550, 100, 72], "pal", null)).toBe("rest");
  });

  it("maps normalized table coordinates to P1/P2 Base, Soul Area, Graveyard, and Deck", () => {
    expect(classifyTableZone(0.35, 0.62)).toEqual({ side: "p1", zone: "base" });
    expect(classifyTableZone(0.35, 0.88)).toEqual({ side: "p1", zone: "soul-area" });
    expect(classifyTableZone(0.88, 0.60)).toEqual({ side: "p1", zone: "graveyard" });
    expect(classifyTableZone(0.55, 0.36)).toEqual({ side: "p2", zone: "base" });
    expect(classifyTableZone(0.55, 0.12)).toEqual({ side: "p2", zone: "soul-area" });
    expect(classifyTableZone(0.10, 0.36)).toEqual({ side: "p2", zone: "graveyard" });
  });

  it("builds BoardGraph ZonePriors for Souls and landscape Structures", () => {
    const meta = extractPalworldCatalogMeta(SAMPLE_CATALOG);
    const priors = buildPalworldZonePriors(meta.values(), DEFAULT_PALWORLD_LAYOUT);
    expect(priors.map((p) => p.name)).toEqual([
      "p1-soul-area",
      "p2-soul-area",
      "p1-base-structures",
      "p2-base-structures",
    ]);
    expect(priors[0]!.identities).toContain("ESOUL-001");
    expect(priors[2]!.identities).toContain("EBP01-015");
  });

  it("parses Palworld text decklists into Main Deck and Soul Deck collector IDs", () => {
    const parsed = parsePalworldDecklist(`
      # Red/Blue Midrange
      4 ETD01-001 Grizzbolt – Rumbling Tank
      4 EBP01-015 Mounted Machine Gun
      2 EBP01-047SR Pal Sphere
      10 ESOUL-001 Soul
    `);
    expect(parsed.main).toEqual(["ETD01-001", "EBP01-015", "EBP01-047SR"]);
    expect(parsed.soul).toEqual(["ESOUL-001"]);
    expect(parsed.allIds).toHaveLength(4);
  });
});

describe("PalworldMatchTracker live board & play-by-play state", () => {
  it("tracks P1/P2 Pals, assigned landscape Structures, Soul economy, orientation transitions, and events", () => {
    const meta = extractPalworldCatalogMeta(SAMPLE_CATALOG);
    const tracker = new PalworldMatchTracker({ catalogMeta: meta, p1Label: "Ash", p2Label: "Zoe" });

    const snap1 = tracker.updateFromTracks(
      1.0,
      [
        makeSnap("t1", "ETD01-001", "Grizzbolt – Rumbling Tank", [300, 560, 72, 100]),
        makeSnap("t2", "EBP01-015", "Mounted Machine Gun", [360, 580, 100, 72]),
        makeSnap("t3", "ESOUL-001", "Soul", [120, 820, 64, 90]),
        makeSnap("t4", "ESOUL-001", "Soul", [200, 820, 64, 90]),
        makeSnap("t5", "ESOUL-001", "Soul", [280, 840, 90, 64]),
        makeSnap("t6", "EBP01-047", "Pal Sphere", [860, 580, 72, 100]),
      ],
      1000,
      1000,
    );

    expect(snap1.p1.label).toBe("Ash");
    expect(snap1.p1.pals).toHaveLength(1);
    expect(snap1.p1.pals[0]!.orientation).toBe("stand");
    expect(snap1.p1.pals[0]!.assignedStructureTrackId).toBe("t2");
    expect(snap1.p1.structures).toHaveLength(1);
    expect(snap1.p1.structures[0]!.orientation).toBe("stand");
    expect(snap1.p1.souls.total).toBe(3);
    expect(snap1.p1.souls.standing).toBe(2);
    expect(snap1.p1.souls.rested).toBe(1);
    expect(snap1.p1.totalPower).toBe(1600);
    expect(snap1.p1.standingStrike).toBe(4);
    expect(snap1.p1.luckyCardsSeen).toBe(1);
    expect(snap1.p1.graveyardTop?.cardId).toBe("EBP01-047");
    expect(snap1.recentEvents.some((e) => e.kind === "pal_deployed")).toBe(true);
    expect(snap1.recentEvents.some((e) => e.kind === "structure_built")).toBe(true);
    expect(snap1.recentEvents.some((e) => e.kind === "soul_economy_changed")).toBe(true);

    const snap2 = tracker.updateFromTracks(
      2.0,
      [
        makeSnap("t1", "ETD01-001", "Grizzbolt – Rumbling Tank", [300, 560, 100, 72]),
        makeSnap("t2", "EBP01-015", "Mounted Machine Gun", [360, 580, 100, 72]),
        makeSnap("t3", "ESOUL-001", "Soul", [120, 820, 64, 90]),
      ],
      1000,
      1000,
    );
    expect(snap2.p1.pals[0]!.orientation).toBe("rest");
    expect(snap2.p1.standingStrike).toBe(0);
    expect(snap2.p1.totalStrike).toBe(4);
    expect(snap2.recentEvents.some((e) => e.kind === "card_rested" && e.cardId === "ETD01-001")).toBe(true);
    expect(tracker.toggleTimeOfDay()).toBe("night");
    expect(tracker.adjustDeckRemaining("p1", -3)).toBe(47);
  });

  it("tracks multi-copy inferred decklists, retains running max counts, propagates quads, and generates PWC codes", () => {
    const meta = extractPalworldCatalogMeta(SAMPLE_CATALOG);
    const tracker = new PalworldMatchTracker({ catalogMeta: meta, p1Label: "Ash", p2Label: "Zoe" });

    const restedChilletQuad = makeRotatedQuad(240, 620, 63, 88, 60);
    const standingChilletQuad = makeRotatedQuad(380, 620, 63, 88, 12);
    const soulQuad = makeRotatedQuad(160, 860, 63, 88, 5);

    // Frame 1: 2 simultaneous Chillet tracks (one rested via quad despite square box) + 3 simultaneous Soul tracks.
    const snap1 = tracker.updateFromTracks(
      1.0,
      [
        makeSnap("c1", "EBP01-009", "Chillet", [190, 570, 100, 100], "VISIBLE", restedChilletQuad),
        makeSnap("c2", "EBP01-009", "Chillet", [340, 570, 80, 100], "VISIBLE", standingChilletQuad),
        makeSnap("s1", "ESOUL-001", "Soul", [120, 820, 64, 90], "VISIBLE", soulQuad),
        makeSnap("s2", "ESOUL-001", "Soul", [200, 820, 64, 90], "VISIBLE", soulQuad),
        makeSnap("s3", "ESOUL-001", "Soul", [280, 820, 64, 90], "VISIBLE", soulQuad),
      ],
      1000,
      1000,
    );

    // Quad is propagated onto TrackedPalworldCard and drives orientation.
    const c1 = snap1.p1.pals.find((p) => p.trackId === "c1");
    const c2 = snap1.p1.pals.find((p) => p.trackId === "c2");
    expect(c1?.quad).toEqual(restedChilletQuad);
    expect(c1?.orientation).toBe("rest");
    expect(c2?.quad).toEqual(standingChilletQuad);
    expect(c2?.orientation).toBe("stand");

    // Inferred deck reflects 2x Chillet (main) and 3x Soul (soul).
    expect(snap1.p1.inferredDeck.totalMainCopies).toBe(2);
    expect(snap1.p1.inferredDeck.totalSoulCopies).toBe(3);
    expect(snap1.p1.inferredDeck.main).toEqual([
      {
        cardId: "EBP01-009",
        name: "Chillet",
        kind: "pal",
        count: 2,
        palworldCenterUrl: "https://palworldcenter.com/cards/EBP01-009",
      },
    ]);
    expect(snap1.p1.inferredDeck.soul).toEqual([
      {
        cardId: "ESOUL-001",
        name: "Soul",
        kind: "soul",
        count: 3,
        palworldCenterUrl: "https://palworldcenter.com/cards/ESOUL-001",
      },
    ]);
    expect(snap1.p1.inferredDeck.pwcCode?.startsWith(DECK_CODE_PREFIX)).toBe(true);
    expect(snap1.p1.inferredDeck.palworldCenterImportUrl).toBe(
      `https://palworldcenter.com/decks/builder?import=${snap1.p1.inferredDeck.pwcCode}`,
    );
    expect(decodePwcDeckCode(snap1.p1.inferredDeck.pwcCode!)).toEqual({
      main: ["EBP01-009", "EBP01-009"],
      soul: ["ESOUL-001", "ESOUL-001", "ESOUL-001"],
      metadata: { name: "Ash (Live)", region: "en" },
    });
    expect(snap1.p1.inferredDeck.textList).toBe("// Main Deck\n2x EBP01-009 Chillet\n\n// Soul Deck\n3x ESOUL-001 Soul");

    // P2 has seen no cards yet.
    expect(snap1.p2.inferredDeck.totalMainCopies).toBe(0);
    expect(snap1.p2.inferredDeck.totalSoulCopies).toBe(0);
    expect(snap1.p2.inferredDeck.pwcCode).toBeNull();
    expect(snap1.p2.inferredDeck.palworldCenterImportUrl).toBeNull();
    expect(snap1.p2.inferredDeck.textList).toBe("");

    // Frame 2: One Chillet leaves the board and Pal Sphere appears in graveyard -> Chillet keeps max count 2!
    const snap2 = tracker.updateFromTracks(
      2.0,
      [
        makeSnap("c2", "EBP01-009", "Chillet", [340, 570, 80, 100], "VISIBLE", standingChilletQuad),
        makeSnap("g1", "EBP01-047", "Pal Sphere", [860, 580, 72, 100]),
        makeSnap("s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
      ],
      1000,
      1000,
    );
    expect(snap2.p1.inferredDeck.totalMainCopies).toBe(3);
    expect(snap2.p1.inferredDeck.totalSoulCopies).toBe(3);
    expect(snap2.p1.inferredDeck.main.map((e) => [e.cardId, e.count])).toEqual([
      ["EBP01-009", 2],
      ["EBP01-047", 1],
    ]);

    // Compile-time check that PalworldVodTimelineJson exposes inferredDecks with PlayerInferredDeck.
    const vodDecks: NonNullable<PalworldVodTimelineJson["inferredDecks"]> = {
      p1: snap2.p1.inferredDeck satisfies PlayerInferredDeck,
      p2: snap2.p2.inferredDeck satisfies PlayerInferredDeck,
    };
    expect(vodDecks.p1.totalMainCopies).toBe(3);
  });
});

describe("PalworldCenter PWC portable deck code & text exporter", () => {
  it("matches palworldcenter.com/src/lib/deckCode.ts byte-for-byte on known reference vectors", () => {
    const vector1 = encodePwcDeckCode(
      ["ETD01-001", "EBP01-015", "ETD01-001"],
      ["ESOUL-001", "ESOUL-001", "ESOUL-001"],
      { region: "en", name: "Ash (Live)" },
    );
    expect(vector1).toBe(
      "PWC.AQIEbmFtZQpBc2ggKExpdmUpBnJlZ2lvbgJlbgIBCUVCUDAxLTAxNQIJRVREMDEtMDAxAQMJRVNPVUwtMDAxjw",
    );

    const vector2 = encodePwcDeckCode(["EBP01-001"], [], {});
    expect(vector2).toBe("PWC.AQABAQlFQlAwMS0wMDEAAg");
  });

  it("round-trips unsorted lowercase card IDs, UTF-8 metadata, and whitespace-padded PWC codes", () => {
    const code = encodePwcDeckCode(
      [" etd01-001 ", "ebp01-009", "ETD01-001", ""],
      ["esoul-001", "ESOUL-001"],
      {
        Region: "en",
        NAME: "Grizzbolt – 火",
        "": "ignored",
        "bad\u00e9key": "ignored",
        emptyVal: "",
      },
    );
    expect(code.startsWith("PWC.")).toBe(true);
    expect(code).not.toMatch(/[+/=]/);

    // Case-insensitive prefix + whitespace stripping on decode.
    const decoded = decodePwcDeckCode(`  pwc.${code.slice(4, 16)}\n  ${code.slice(16)}  `);
    expect(decoded).toEqual({
      main: ["EBP01-009", "ETD01-001", "ETD01-001"],
      soul: ["ESOUL-001", "ESOUL-001"],
      metadata: { name: "Grizzbolt – 火", region: "en" },
    });
  });

  it("rejects corrupted checksums, bad prefixes, wrong versions, and truncated payloads", () => {
    const valid = encodePwcDeckCode(["EBP01-001"], []);
    const lastChar = valid.at(-1)!;
    const tampered = valid.slice(0, -1) + (lastChar === "A" ? "B" : "A");

    expect(decodePwcDeckCode(tampered)).toBeNull();
    expect(decodePwcDeckCode("PWCS.AQABAQlFQlAwMS0wMDEAAg")).toBeNull();
    expect(decodePwcDeckCode("PWC.")).toBeNull();
    expect(decodePwcDeckCode("PWC.!!!invalid!!!")).toBeNull();
    // Version 0x02 instead of 0x01 with valid checksum (bytes: [2, 0, 0, 0, 2] -> base64url "AgAAAAI").
    expect(decodePwcDeckCode("PWC.AgAAAAI")).toBeNull();
    // Truncated payload (valid base64url, too short).
    expect(decodePwcDeckCode("PWC.AQAB")).toBeNull();
  });

  it("builds PalworldCenter import URLs and formats plain-text decklists", () => {
    expect(buildPalworldCenterImportUrl([], [])).toBeNull();
    expect(buildPalworldCenterImportUrl(["   "], [""])).toBeNull();

    const url = buildPalworldCenterImportUrl(["EBP01-001"], [], undefined, "https://palworldcenter.com/");
    expect(url).toBe("https://palworldcenter.com/decks/builder?import=PWC.AQABAQlFQlAwMS0wMDEAAg");

    const mainOnly = formatPalworldDeckTextList([
      { cardId: "ebp01-009", name: "Chillet", kind: "pal", count: 4, palworldCenterUrl: null },
      { cardId: "ETD01-001", name: "Grizzbolt – Rumbling Tank", kind: "pal", count: 2, palworldCenterUrl: null },
    ]);
    expect(mainOnly).toBe("// Main Deck\n4x EBP01-009 Chillet\n2x ETD01-001 Grizzbolt – Rumbling Tank");

    const withSouls = formatPalworldDeckTextList(
      [{ cardId: "EBP01-009", name: "Chillet", kind: "pal", count: 2, palworldCenterUrl: null }],
      [{ cardId: "ESOUL-001", name: "Soul", kind: "soul", count: 10, palworldCenterUrl: null }],
    );
    expect(withSouls).toBe("// Main Deck\n2x EBP01-009 Chillet\n\n// Soul Deck\n10x ESOUL-001 Soul");
    expect(formatPalworldDeckTextList([], [])).toBe("");
  });
});

describe("Palworld Boardcast PWCF fork codec, turn segmentation, and replay builder", () => {
  const BOARDCAST_CATALOG = {
    game: "palworld",
    cards: [
      {
        id: "ETD01-001",
        name: "Grizzbolt – Rumbling Tank",
        kind: "pal",
        art: "ETD01-001.png",
        extra: {
          color: "Red",
          cost: 7,
          power: 1600,
          strike: 4,
          lucky: true,
          elements: ["Electric"],
          rulesText: "[On Deploy] Deal 600 damage to 1 opponent Pal.",
          palworldCenterUrl: "https://palworldcenter.com/cards/ETD01-001",
        },
      },
      {
        id: "EBP01-009",
        name: "Chillet",
        kind: "pal",
        art: "EBP01-009.png",
        extra: {
          color: "Blue",
          cost: 3,
          power: 800,
          strike: 2,
          elements: ["Ice", "Dragon"],
          rulesText: "[On Deploy] Draw 1 card.",
          palworldCenterUrl: "https://palworldcenter.com/cards/EBP01-009",
        },
      },
      {
        id: "EBP01-015",
        name: "Mounted Machine Gun",
        kind: "structure",
        art: "EBP01-015.png",
        extra: {
          color: "Red",
          cost: 4,
          durability: 1000,
          rulesText: "[Activate] Rest assigned Pal to deal 400 damage.",
          palworldCenterUrl: "https://palworldcenter.com/cards/EBP01-015",
        },
      },
      {
        id: "EBP01-047",
        name: "Pal Sphere",
        kind: "event",
        art: "EBP01-047.png",
        extra: {
          color: "Blue",
          cost: 4,
          quick: true,
          rulesText: "[Quick] Return 1 Pal to its owner's hand.",
          palworldCenterUrl: "https://palworldcenter.com/cards/EBP01-047",
        },
      },
      {
        id: "ESOUL-001",
        name: "Soul",
        kind: "soul",
        art: "ESOUL-001.png",
        extra: {
          palworldCenterUrl: "https://palworldcenter.com/cards/ESOUL-001",
        },
      },
    ],
  };

  it("round-trips PWCF fork payloads, verifies checksums, and rejects corrupted or invalid codes", () => {
    const payload: BoardcastForkPayloadV1 = {
      v: 1,
      t: 4,
      a: 0,
      n: 1,
      src: "CwfKePkDAHA@780",
      p: [
        {
          name: "Ash – 火",
          life: 8,
          pals: [
            ["ETD01-001", 0],
            ["EBP01-009", 1, 300],
          ],
          structs: [["EBP01-015", 0, 200]],
          gears: [["EBP01-099", 1]],
          souls: [3, 2],
          grave: ["EBP01-047"],
          deck: [
            ["ETD01-001", 2],
            ["EBP01-009", 4],
          ],
        },
        {
          name: "Zoe",
          life: 10,
          pals: [["EBP01-009", 1]],
          structs: [],
          souls: [1, 3],
        },
      ],
    };

    const code = encodeBoardcastForkCode(payload);
    expect(code.startsWith(FORK_CODE_PREFIX)).toBe(true);
    expect(code).not.toMatch(/[+/=]/);
    // Byte-for-byte parity with `cardvision/palworld/boardcast.py:encode_boardcast_fork_code`.
    expect(code).toBe(
      "PWCF.eyJ2IjoxLCJ0Ijo0LCJhIjowLCJuIjoxLCJzcmMiOiJDd2ZLZVBrREFIQUA3ODAiLCJwIjpbeyJuYW1lIjoiQXNoIOKAkyDngasiLCJsaWZlIjo4LCJwYWxzIjpbWyJFVEQwMS0wMDEiLDBdLFsiRUJQMDEtMDA5IiwxLDMwMF1dLCJzdHJ1Y3RzIjpbWyJFQlAwMS0wMTUiLDAsMjAwXV0sImdlYXJzIjpbWyJFQlAwMS0wOTkiLDFdXSwic291bHMiOlszLDJdLCJncmF2ZSI6WyJFQlAwMS0wNDciXSwiZGVjayI6W1siRVREMDEtMDAxIiwyXSxbIkVCUDAxLTAwOSIsNF1dfSx7Im5hbWUiOiJab2UiLCJsaWZlIjoxMCwicGFscyI6W1siRUJQMDEtMDA5IiwxXV0sInN0cnVjdHMiOltdLCJzb3VscyI6WzEsM119XX3f",
    );

    // Case-insensitive prefix and whitespace stripping on decode.
    const spaced = `  pwcf.${code.slice(5, 25)}\n  ${code.slice(25)} `;
    expect(decodeBoardcastForkCode(spaced)).toEqual(payload);

    // URL builder normalizes trailing slash and carries exact PWCF code.
    const forkUrl = buildBoardcastForkUrl(payload, "https://palworldcenter.com/");
    expect(forkUrl).toBe(`https://palworldcenter.com/play/local?fork=${code}`);

    // Tampered checksum / payload byte must be rejected.
    const lastChar = code.at(-1)!;
    const tampered = code.slice(0, -1) + (lastChar === "A" ? "B" : "A");
    expect(decodeBoardcastForkCode(tampered)).toBeNull();
    expect(decodeBoardcastForkCode("PWC." + code.slice(5))).toBeNull();
    expect(decodeBoardcastForkCode("PWCF.")).toBeNull();
    expect(decodeBoardcastForkCode("PWCF.!!!")).toBeNull();

    // Valid checksum but invalid schema version `v: 2` or `t: 0` or `a: 2` or wrong `p` length must fail.
    const makeRawCode = (obj: unknown): string => {
      const bytes = new TextEncoder().encode(JSON.stringify(obj));
      let chk = 0;
      for (const b of bytes) chk = (chk + b) & 0xff;
      const framed = new Uint8Array(bytes.length + 1);
      framed.set(bytes, 0);
      framed[bytes.length] = chk;
      let bin = "";
      for (const b of framed) bin += String.fromCharCode(b);
      return "PWCF." + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    };
    expect(decodeBoardcastForkCode(makeRawCode({ ...payload, v: 2 }))).toBeNull();
    expect(decodeBoardcastForkCode(makeRawCode({ ...payload, t: 0 }))).toBeNull();
    expect(decodeBoardcastForkCode(makeRawCode({ ...payload, a: 2 }))).toBeNull();
    expect(decodeBoardcastForkCode(makeRawCode({ ...payload, p: [payload.p[0]] }))).toBeNull();
  });

  it("swaps player seats and flips active player in buildTurnForkCodes so seat 0 is always the human", () => {
    const turnInput: BoardcastTurnForkInput = {
      turnNumber: 3,
      activePlayer: "p2",
      timeOfDay: "night",
      p1: {
        label: "Ash",
        life: 9,
        deckRemaining: 41,
        pals: [{ cardId: "ETD01-001", name: "Grizzbolt", orientation: "stand", power: 1600, strike: 4 }],
        structures: [{ cardId: "EBP01-015", name: "Mounted Machine Gun", orientation: "stand", durability: 1000 }],
        gears: [],
        souls: { total: 4, standing: 3, rested: 1 },
        graveyardTop: "EBP01-047",
        graveyardSeen: ["EBP01-047"],
        totalPower: 1600,
        standingStrike: 4,
      },
      p2: {
        label: "Zoe",
        life: 7,
        deckRemaining: 39,
        pals: [{ cardId: "EBP01-009", name: "Chillet", orientation: "rest", power: 800, strike: 2 }],
        structures: [],
        gears: [],
        souls: { total: 3, standing: 1, rested: 2 },
        graveyardTop: null,
        graveyardSeen: [],
        totalPower: 800,
        standingStrike: 0,
      },
    };

    const forks = buildTurnForkCodes(turnInput, "Ash", "Zoe", null, null, "CwfKePkDAHA@245");
    expect(forks.forkP1Code.startsWith("PWCF.")).toBe(true);
    expect(forks.forkP2Code.startsWith("PWCF.")).toBe(true);
    expect(forks.forkP1Url).toBe(`https://palworldcenter.com/play/local?fork=${forks.forkP1Code}`);
    expect(forks.forkP2Url).toBe(`https://palworldcenter.com/play/local?fork=${forks.forkP2Code}`);

    const decodedP1 = decodeBoardcastForkCode(forks.forkP1Code);
    const decodedP2 = decodeBoardcastForkCode(forks.forkP2Code);
    expect(decodedP1).not.toBeNull();
    expect(decodedP2).not.toBeNull();

    // P1 perspective: seat 0 = Ash (P1), seat 1 = Zoe (P2), activePlayer = p2 => a = 1.
    expect(decodedP1!.t).toBe(3);
    expect(decodedP1!.a).toBe(1);
    expect(decodedP1!.n).toBe(1);
    expect(decodedP1!.src).toBe("CwfKePkDAHA@245");
    expect(decodedP1!.p[0].name).toBe("Ash");
    expect(decodedP1!.p[0].pals).toEqual([["ETD01-001", 0]]);
    expect(decodedP1!.p[1].name).toBe("Zoe");
    expect(decodedP1!.p[1].pals).toEqual([["EBP01-009", 1]]);

    // P2 perspective: seat 0 = Zoe (P2), seat 1 = Ash (P1), activePlayer = p2 => a = 0!
    expect(decodedP2!.t).toBe(3);
    expect(decodedP2!.a).toBe(0);
    expect(decodedP2!.n).toBe(1);
    expect(decodedP2!.src).toBe("CwfKePkDAHA@245");
    expect(decodedP2!.p[0].name).toBe("Zoe");
    expect(decodedP2!.p[0].pals).toEqual([["EBP01-009", 1]]);
    expect(decodedP2!.p[0].souls).toEqual([1, 2]);
    expect(decodedP2!.p[1].name).toBe("Ash");
    expect(decodedP2!.p[1].pals).toEqual([["ETD01-001", 0]]);
    expect(decodedP2!.p[1].souls).toEqual([3, 1]);
  });

  it("segments turns via Soul growth & stand-up refresh, debounces flickers, and annotates effects/combat", () => {
    const meta = extractPalworldCatalogMeta(BOARDCAST_CATALOG);
    const tracker = new PalworldMatchTracker({ catalogMeta: meta, p1Label: "Ash", p2Label: "Zoe" });
    const snapshots: PalworldMatchSnapshot[] = [];

    const step = (tSec: number, tracks: readonly TrackSnapshot[]) => {
      snapshots.push(tracker.updateFromTracks(tSec, tracks, 1000, 1000));
    };

    // t=0: Empty table before Turn 1 starts (skipped as Turn 1 begins on first card frame).
    step(0, []);

    // Turn 1 (P1 active, t=5..9): P1 deploys Grizzbolt (stand) + 1 Soul, then rests Grizzbolt (unassigned -> attack_or_rest).
    step(5, [
      makeSnap("p1-g1", "ETD01-001", "Grizzbolt – Rumbling Tank", [200, 560, 72, 100]),
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
    ]);
    step(8, [
      makeSnap("p1-g1", "ETD01-001", "Grizzbolt – Rumbling Tank", [200, 560, 100, 72]), // rested
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
    ]);

    // t=10 (dt=5s < 8s minTurnGapSec): noisy P2 Soul flicker inside Turn 1 must be debounced.
    step(10, [
      makeSnap("p1-g1", "ETD01-001", "Grizzbolt – Rumbling Tank", [200, 560, 100, 72]),
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
      makeSnap("p2-s-noise", "ESOUL-001", "Soul", [420, 80, 64, 90]),
    ]);
    step(11, [
      makeSnap("p1-g1", "ETD01-001", "Grizzbolt – Rumbling Tank", [200, 560, 100, 72]),
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
    ]);

    // Turn 2 (P2 active, t=16..20): P2 Soul grows + P2 deploys Chillet -> rests Chillet -> P1 Grizzbolt leaves Base (ko_or_left).
    step(16, [
      makeSnap("p1-g1", "ETD01-001", "Grizzbolt – Rumbling Tank", [200, 560, 100, 72]),
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
      makeSnap("p2-s1", "ESOUL-001", "Soul", [420, 80, 64, 90]),
      makeSnap("p2-c1", "EBP01-009", "Chillet", [420, 320, 72, 100]),
    ]);
    step(18, [
      makeSnap("p1-g1", "ETD01-001", "Grizzbolt – Rumbling Tank", [200, 560, 100, 72]),
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
      makeSnap("p2-s1", "ESOUL-001", "Soul", [420, 80, 64, 90]),
      makeSnap("p2-c1", "EBP01-009", "Chillet", [420, 320, 100, 72]), // P2 rests Chillet
    ]);
    step(19, [
      // P1 Grizzbolt leaves Base right after P2 Chillet attacked/rested!
      makeSnap("p1-c2", "EBP01-009", "Chillet", [340, 560, 100, 72]), // rested P1 Pal waiting to stand on T3
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
      makeSnap("p2-s1", "ESOUL-001", "Soul", [420, 80, 64, 90]),
      makeSnap("p2-c1", "EBP01-009", "Chillet", [420, 320, 100, 72]),
    ]);

    // t=25 (dt=9s >= 8s) & t=26: 1-frame stand flicker on P1's Chillet immediately reverting to rest must NOT split Turn 3!
    step(25, [
      makeSnap("p1-c2", "EBP01-009", "Chillet", [340, 560, 72, 100]), // 1-frame stand glitch
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
      makeSnap("p2-s1", "ESOUL-001", "Soul", [420, 80, 64, 90]),
      makeSnap("p2-c1", "EBP01-009", "Chillet", [420, 320, 100, 72]),
    ]);
    step(26, [
      makeSnap("p1-c2", "EBP01-009", "Chillet", [340, 560, 100, 72]), // immediately back to rest
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
      makeSnap("p2-s1", "ESOUL-001", "Soul", [420, 80, 64, 90]),
      makeSnap("p2-c1", "EBP01-009", "Chillet", [420, 320, 100, 72]),
    ]);

    // Turn 3 (P1 active, t=30..34): P1 stands up rested Chillet (genuine stand-up refresh) & adds 2nd Soul.
    step(30, [
      makeSnap("p1-c2", "EBP01-009", "Chillet", [340, 560, 72, 100]), // genuinely standing
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
      makeSnap("p1-s2", "ESOUL-001", "Soul", [200, 820, 64, 90]),
      makeSnap("p2-s1", "ESOUL-001", "Soul", [420, 80, 64, 90]),
      makeSnap("p2-c1", "EBP01-009", "Chillet", [420, 320, 100, 72]),
    ]);
    step(34, [
      makeSnap("p1-c2", "EBP01-009", "Chillet", [340, 560, 72, 100]),
      makeSnap("p1-st1", "EBP01-015", "Mounted Machine Gun", [360, 580, 100, 72]),
      makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]),
      makeSnap("p1-s2", "ESOUL-001", "Soul", [200, 820, 64, 90]),
      makeSnap("p2-s1", "ESOUL-001", "Soul", [420, 80, 64, 90]),
      makeSnap("p2-c1", "EBP01-009", "Chillet", [420, 320, 100, 72]),
    ]);

    const turns = segmentBoardcastTurns(snapshots, {
      catalogMeta: meta,
      p1Label: "Ash",
      p2Label: "Zoe",
      minTurnGapSec: 8,
    });

    expect(turns).toHaveLength(3);
    expect(turns.map((t) => [t.turnNumber, t.activePlayer, t.tStartSec])).toEqual([
      [1, "p1", 5],
      [2, "p2", 16],
      [3, "p1", 30],
    ]);

    // Turn 1: [On Deploy] effectText attached on Grizzbolt deploy, and attack_or_rest note on unassigned Pal rest.
    const t1Deploy = turns[0]!.events.find((e) => e.kind === "pal_deployed" && e.cardId === "ETD01-001");
    expect(t1Deploy?.effectText).toContain("[On Deploy]");
    const t1Rest = turns[0]!.events.find((e) => e.kind === "card_rested" && e.cardId === "ETD01-001");
    expect(t1Rest?.note).toBe("attack_or_rest");

    // Turn 2: P2 Chillet deploy has effectText, rest has attack_or_rest + KO target arrow to P1 Grizzbolt, and P1 Grizzbolt leaving gets ko_or_left.
    const t2Deploy = turns[1]!.events.find((e) => e.kind === "pal_deployed" && e.cardId === "EBP01-009");
    expect(t2Deploy?.effectText).toBe("[On Deploy] Draw 1 card.");
    const t2Rest = turns[1]!.events.find((e) => e.kind === "card_rested" && e.cardId === "EBP01-009");
    expect(t2Rest?.note).toBe("attack_or_rest");
    expect(t2Rest?.targets).toEqual([
      {
        side: "p1",
        cardId: "ETD01-001",
        cardName: "Grizzbolt – Rumbling Tank",
        zone: "pal",
        kind: "ko",
        badge: "−800 · KO",
      },
    ]);
    expect(t2Rest?.subEffects?.some((s) => s.includes("Grizzbolt"))).toBe(true);
    const t2Left = turns[1]!.events.find((e) => e.kind === "card_left_board" && e.cardId === "ETD01-001");
    expect(t2Left?.note).toBe("ko_or_left");

    // Intra-turn steps & visual featuredCardIds are emitted on turns.
    expect(turns[1]!.steps?.length).toBeGreaterThanOrEqual(2);
    expect(turns[1]!.steps?.some((s) => s.targets?.some((t) => t.kind === "ko" && t.cardId === "ETD01-001"))).toBe(true);
    expect(turns[0]!.featuredCardIds).toContain("ETD01-001");
    expect(turns[1]!.featuredCardIds).toContain("EBP01-009");

    // Turn 3: Structure assignment is preserved on BoardcastSideBoard.
    expect(turns[2]!.p1.pals[0]?.assignedTo).toBe("EBP01-015");

    // End-to-end buildBoardcastFromSnapshots check.
    const boardcast = buildBoardcastFromSnapshots(snapshots, {
      id: "tokyo-gp-r3",
      title: "Ash vs Zoe — Feature Match",
      event: "Tokyo Grand Prix",
      p1Label: "Ash",
      p2Label: "Zoe",
      catalogMeta: meta,
      source: { type: "youtube", youtubeId: "CwfKePkDAHA", sampleEverySec: 1 },
    });

    expect(boardcast.schemaVersion).toBe(BOARDCAST_SCHEMA_VERSION);
    expect(boardcast.kind).toBe(BOARDCAST_KIND);
    expect(boardcast.id).toBe("tokyo-gp-r3");
    expect(boardcast.title).toBe("Ash vs Zoe — Feature Match");
    expect(boardcast.event).toBe("Tokyo Grand Prix");
    expect(boardcast.source).toEqual({
      type: "youtube",
      youtubeId: "CwfKePkDAHA",
      durationSec: 34,
      sampleEverySec: 1,
    });
    expect(boardcast.players).toEqual({ p1: "Ash", p2: "Zoe" });
    expect(boardcast.turns).toHaveLength(3);
    expect(boardcast.events.length).toBeGreaterThan(0);
    expect(boardcast.inferredDecks.p1.pwcCode?.startsWith("PWC.")).toBe(true);
    expect(boardcast.inferredDecks.p2.pwcCode?.startsWith("PWC.")).toBe(true);
    expect(boardcast.cards["ETD01-001"]?.name).toBe("Grizzbolt – Rumbling Tank");
    expect(boardcast.cards["EBP01-015"]?.durability).toBe(1000);

    for (const turn of boardcast.turns) {
      expect(turn.forkP1Url).toBe(`https://palworldcenter.com/play/local?fork=${turn.forkP1Code}`);
      expect(turn.forkP2Url).toBe(`https://palworldcenter.com/play/local?fork=${turn.forkP2Code}`);
      const fp1 = decodeBoardcastForkCode(turn.forkP1Code);
      const fp2 = decodeBoardcastForkCode(turn.forkP2Code);
      expect(fp1?.t).toBe(turn.turnNumber);
      expect(fp2?.t).toBe(turn.turnNumber);
      expect(fp1?.src?.startsWith("CwfKePkDAHA@")).toBe(true);
      expect(fp1?.a).toBe(turn.activePlayer === "p1" ? 0 : 1);
      expect(fp2?.a).toBe(turn.activePlayer === "p2" ? 0 : 1);
      expect(fp1?.p[0].name).toBe("Ash");
      expect(fp2?.p[0].name).toBe("Zoe");
    }
  });

  it("debounces 1-2 frame hand occlusions and 1-frame transient blips in segmentBoardcastTurns", () => {
    const meta = extractPalworldCatalogMeta(BOARDCAST_CATALOG);
    const tracker = new PalworldMatchTracker({ catalogMeta: meta, p1Label: "Ash", p2Label: "Zoe" });
    const snapshots: PalworldMatchSnapshot[] = [];

    const step = (tSec: number, tracks: readonly TrackSnapshot[]) => {
      snapshots.push(tracker.updateFromTracks(tSec, tracks, 1000, 1000));
    };

    const p1Grizz = makeSnap("p1-g1", "ETD01-001", "Grizzbolt – Rumbling Tank", [200, 560, 72, 100]);
    const p1Soul = makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]);
    const p2ChilletStand = makeSnap("p2-c1", "EBP01-009", "Chillet", [420, 320, 72, 100]);
    const p2ChilletRest = makeSnap("p2-c1", "EBP01-009", "Chillet", [420, 320, 100, 72]);
    const p2Transient = makeSnap("p2-blip", "ETD01-001", "Grizzbolt – Rumbling Tank", [540, 320, 72, 100]);

    // Frame 0: P1 deploys Grizzbolt + Soul, P2 has Chillet standing.
    step(0, [p1Grizz, p1Soul, p2ChilletStand]);
    // Frame 1: Both steady.
    step(4, [p1Grizz, p1Soul, p2ChilletStand]);
    // Frame 2: P2 rests Chillet AND a hand passes over P1 Grizzbolt for 2 frames (frames 2 & 3),
    // while a 1-frame transient detection flickers on P2 (p2-blip).
    step(8, [p1Soul, p2ChilletRest, p2Transient]);
    // Frame 3: P1 Grizzbolt still occluded; p2-blip gone.
    step(12, [p1Soul, p2ChilletRest]);
    // Frame 4: Hand moves away -> P1 Grizzbolt reappears (even with a new trackId).
    step(16, [
      makeSnap("p1-g1-reacquired", "ETD01-001", "Grizzbolt – Rumbling Tank", [202, 560, 72, 100]),
      p1Soul,
      p2ChilletRest,
    ]);
    // Frame 5: Steady board.
    step(20, [
      makeSnap("p1-g1-reacquired", "ETD01-001", "Grizzbolt – Rumbling Tank", [202, 560, 72, 100]),
      p1Soul,
      p2ChilletRest,
    ]);

    const turns = segmentBoardcastTurns(snapshots, {
      catalogMeta: meta,
      p1Label: "Ash",
      p2Label: "Zoe",
      minTurnGapSec: 25,
    });

    const allEvents = turns.flatMap((t) => t.events);
    const grizzDeploys = allEvents.filter(
      (e) => e.side === "p1" && e.kind === "pal_deployed" && e.cardId === "ETD01-001",
    );
    const leftEvents = allEvents.filter((e) => e.kind === "card_left_board");
    const p2Blips = allEvents.filter((e) => e.side === "p2" && e.cardId === "ETD01-001");
    const p2Rest = allEvents.find((e) => e.side === "p2" && e.kind === "card_rested" && e.cardId === "EBP01-009");

    // Occlusion drop+redeploy is suppressed, 1-frame blip is suppressed, and NO false KO arrow is attached!
    expect(grizzDeploys).toHaveLength(1);
    expect(leftEvents).toHaveLength(0);
    expect(p2Blips).toHaveLength(0);
    expect(p2Rest?.targets ?? []).toHaveLength(0);

    // Grizzbolt stays bridged on the intermediate frame-2 step board (when P2 rested Chillet).
    const restStep = turns.flatMap((t) => t.steps ?? []).find((s) => s.tSec === 8 && s.actingCardId === "EBP01-009");
    expect(restStep).toBeDefined();
    // Compact step encoding omits p1 when it matches the turn's canonical p1 board (which also bridges Grizzbolt).
    expect(restStep?.p1).toBeUndefined();
    expect(resolveStepSideBoard(turns[0]!, restStep, "p1").pals.some((p) => p.cardId === "ETD01-001")).toBe(true);
    for (const step of turns[0]!.steps ?? []) {
      if (step.p1) {
        expect("label" in step.p1).toBe(false);
        expect("graveyardSeen" in step.p1).toBe(false);
      }
      if (step.p2) {
        expect("label" in step.p2).toBe(false);
        expect("graveyardSeen" in step.p2).toBe(false);
      }
    }

    // Explicit opt-out (`debounceOcclusions: false`) preserves raw un-debounced events.
    const rawTurns = segmentBoardcastTurns(snapshots, {
      catalogMeta: meta,
      p1Label: "Ash",
      p2Label: "Zoe",
      minTurnGapSec: 25,
      debounceOcclusions: false,
    });
    const rawLeft = rawTurns.flatMap((t) => t.events).filter((e) => e.kind === "card_left_board");
    expect(rawLeft.length).toBeGreaterThanOrEqual(2);
  });

  it("uses composite turn evidence on long streams (>=15 snapshots), emits deckColors, and encodes compact steps", () => {
    const meta = extractPalworldCatalogMeta(BOARDCAST_CATALOG);
    const tracker = new PalworldMatchTracker({ catalogMeta: meta, p1Label: "Ash", p2Label: "Zoe" });
    const snapshots: PalworldMatchSnapshot[] = [];
    const step = (tSec: number, tracks: readonly TrackSnapshot[]) => {
      snapshots.push(tracker.updateFromTracks(tSec, tracks, 1000, 1000));
    };

    const p1Grizz = makeSnap("p1-g1", "ETD01-001", "Grizzbolt – Rumbling Tank", [200, 560, 72, 100]);
    const p1GrizzRest = makeSnap("p1-g1", "ETD01-001", "Grizzbolt – Rumbling Tank", [200, 560, 100, 72]);
    const p1Soul = makeSnap("p1-s1", "ESOUL-001", "Soul", [120, 820, 64, 90]);
    const p2Soul1 = makeSnap("p2-s1", "ESOUL-001", "Soul", [420, 80, 64, 90]);
    const p2Soul2 = makeSnap("p2-s2", "ESOUL-001", "Soul", [500, 80, 64, 90]);
    const p2Chillet = makeSnap("p2-c1", "EBP01-009", "Chillet", [420, 320, 72, 100]);

    // 18 snapshots every 6s (t=0..102), minTurnGapSec=18 (2.2x = 39.6s):
    // - t=0..12: Turn 1 (P1 active), P1 rests Grizzbolt at t=12.
    // - t=18 (dt=18 < 39.6): P2 deploys single Pal (evidence=1 < 2) -> must NOT split Turn 2 yet.
    // - t=24 (dt=24 >= 18): P2 Soul grows 1 -> 2 (evidence=2) -> switches to Turn 2 (P2 active).
    // - t=42 (dt=18 < 39.6): P1 stands single Pal (evidence=1 < 2) -> must NOT split Turn 3 yet.
    // - t=66 (dt=42 >= 39.6): P1 deploys Structure (evidence=1) -> switches to Turn 3 (P1 active).
    const p1Struct = makeSnap("p1-st1", "EBP01-015", "Mounted Machine Gun", [360, 580, 100, 72]);
    for (let idx = 0; idx < 18; idx += 1) {
      const t = idx * 6;
      if (idx < 2) {
        step(t, [p1Grizz, p1Soul, p2Soul1]);
      } else if (idx === 2) {
        step(t, [p1GrizzRest, p1Soul, p2Soul1]);
      } else if (idx === 3) {
        step(t, [p1GrizzRest, p1Soul, p2Soul1, p2Chillet]);
      } else if (idx < 7) {
        step(t, [p1GrizzRest, p1Soul, p2Soul1, p2Soul2, p2Chillet]);
      } else if (idx < 11) {
        step(t, [p1Grizz, p1Soul, p2Soul1, p2Soul2, p2Chillet]);
      } else {
        step(t, [p1Grizz, p1Struct, p1Soul, p2Soul1, p2Soul2, p2Chillet]);
      }
    }

    const bc = buildBoardcastFromSnapshots(snapshots, {
      catalogMeta: meta,
      p1Label: "Ash",
      p2Label: "Zoe",
      minTurnGapSec: 18,
      debounceOcclusions: false,
    });

    expect(bc.turns).toHaveLength(3);
    expect(bc.turns.map((t) => [t.turnNumber, t.activePlayer, t.tStartSec])).toEqual([
      [1, "p1", 0],
      [2, "p2", 24],
      [3, "p1", 66],
    ]);
    expect(bc.deckColors).toEqual({ p1: ["Red"], p2: ["Blue"] });
    // Compact steps never include label or graveyardSeen and resolve cleanly against parent turn.
    for (const turn of bc.turns) {
      expect(turn.p1.label).toBe("Ash");
      expect(turn.p2.label).toBe("Zoe");
      for (const st of turn.steps ?? []) {
        if (st.p1) {
          expect("label" in st.p1).toBe(false);
          expect("graveyardSeen" in st.p1).toBe(false);
        }
        if (st.p2) {
          expect("label" in st.p2).toBe(false);
          expect("graveyardSeen" in st.p2).toBe(false);
        }
        expect(resolveStepSideBoard(turn, st, "p1").label).toBe("Ash");
        expect(resolveStepSideBoard(turn, st, "p2").label).toBe("Zoe");
      }
    }
  });
});
