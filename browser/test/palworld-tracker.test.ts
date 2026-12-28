// SPDX-License-Identifier: Apache-2.0
// Unit tests for the Palworld Official Card Game live match & broadcast tracker
// (`examples/palworld-tracker/deck-export.ts`, `zones.ts`, `match-tracker.ts`, `vod-timeline.ts`).

import { describe, expect, it } from "vitest";

import {
  buildPalworldCenterImportUrl,
  DECK_CODE_PREFIX,
  decodePwcDeckCode,
  encodePwcDeckCode,
  formatPalworldDeckTextList,
  type PlayerInferredDeck,
} from "../../examples/palworld-tracker/deck-export.js";
import { PalworldMatchTracker } from "../../examples/palworld-tracker/match-tracker.js";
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
