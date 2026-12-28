// SPDX-License-Identifier: Apache-2.0
// Unit tests for the Palworld Official Card Game live match & broadcast tracker
// (`examples/palworld-tracker/zones.ts` and `match-tracker.ts`).

import { describe, expect, it } from "vitest";

import { PalworldMatchTracker } from "../../examples/palworld-tracker/match-tracker.js";
import {
  buildPalworldZonePriors,
  classifyCardOrientation,
  classifyTableZone,
  DEFAULT_PALWORLD_LAYOUT,
  extractPalworldCatalogMeta,
  parsePalworldDecklist,
} from "../../examples/palworld-tracker/zones.js";
import type { TrackSnapshot } from "../src/board-graph.js";

function makeSnap(
  trackId: string,
  cardId: string,
  name: string,
  box: readonly [number, number, number, number],
  state: TrackSnapshot["state"] = "VISIBLE",
): TrackSnapshot {
  return {
    frameIndex: 0,
    tSec: 1,
    trackId,
    cls: 0,
    state,
    provenance: "observed",
    box,
    quad: null,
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

const SAMPLE_CATALOG = {
  game: "palworld",
  cards: [
    {
      id: "ETD01-001",
      name: "Grizzbolt – Rumbling Tank",
      kind: "pal",
      extra: { color: "Red", cost: 7, power: 1600, strike: 4, lucky: true, elements: ["Electric"] },
    },
    {
      id: "EBP01-015",
      name: "Mounted Machine Gun",
      kind: "structure",
      extra: { color: "Red", cost: 4, durability: 1000, workSuitability: ["Handiwork"] },
    },
    {
      id: "ESOUL-001",
      name: "Soul",
      kind: "soul",
      extra: {},
    },
    {
      id: "EBP01-047",
      name: "Pal Sphere",
      kind: "event",
      extra: { color: "Blue", cost: 4, quick: true },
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
});
