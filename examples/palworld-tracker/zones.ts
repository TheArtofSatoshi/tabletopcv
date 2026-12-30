// SPDX-License-Identifier: Apache-2.0
// Palworld Official Card Game tabletop zone layout, Standing/Rested orientation detection,
// decklist parser, and BoardGraph spatial ZonePrior builder.

import type { NormalizedRect, Quad } from "@tabletopcv/core";
import type { TrackSnapshot, ZonePrior } from "@tabletopcv/core/experimental";

export type PalworldPlayerSide = "p1" | "p2";
export type PalworldZoneKind = "base" | "soul-area" | "graveyard" | "deck" | "hand";
export type PalworldCardKind = "pal" | "structure" | "gear" | "event" | "soul";
export type PalworldOrientation = "stand" | "rest";

export interface NormalizedBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export interface PlayerZoneRects {
  /** Base area holding up to 5 Pals plus unlimited landscape Structures and Gears. */
  readonly base: NormalizedBox;
  /** Soul Area holding standing (available) and rested (spent) Soul cards. */
  readonly soulArea: NormalizedBox;
  /** Face-up Graveyard discard pile. */
  readonly graveyard: NormalizedBox;
  /** Main Deck + Soul Deck face-down piles. */
  readonly deck: NormalizedBox;
}

export interface PalworldZoneLayout {
  readonly split: "vertical" | "horizontal";
  readonly p1: PlayerZoneRects;
  readonly p2: PlayerZoneRects;
  /** Optional broadcast HUD / facecam rects masked out from detection & recognition. */
  readonly excludeRects: readonly NormalizedRect[];
}

export interface PalworldCatalogCardMeta {
  readonly id: string;
  readonly name: string;
  readonly kind: PalworldCardKind;
  readonly color?: string | null;
  readonly cost?: number | null;
  readonly power?: number | null;
  readonly durability?: number | null;
  readonly strike?: number | null;
  readonly elements?: readonly string[];
  readonly workSuitability?: readonly string[];
  readonly keywords?: readonly string[];
  readonly lucky?: boolean;
  readonly quick?: boolean;
  readonly rulesText?: string | null;
  readonly nameJp?: string | null;
  readonly setCode?: string | null;
  readonly rarity?: string | null;
  readonly palworldCenterUrl?: string | null;
  readonly art?: string | null;
  readonly artUrl?: string | null;
}

export interface ParsedPalworldDecklist {
  readonly main: readonly string[];
  readonly soul: readonly string[];
  readonly allIds: readonly string[];
}

/**
 * Default two-player overhead tabletop layout (near player = P1 bottom half, far player = P2 top half).
 * Matches the official Palworld Official Card Game two-player playmat arrangement:
 * Base in center-left/middle, Soul Area along the near/far edge, Deck + Graveyard on the outer flank.
 */
export const DEFAULT_PALWORLD_LAYOUT: PalworldZoneLayout = Object.freeze({
  split: "vertical",
  p1: Object.freeze({
    base: Object.freeze({ x0: 0.04, y0: 0.50, x1: 0.80, y1: 0.77 }),
    soulArea: Object.freeze({ x0: 0.04, y0: 0.77, x1: 0.80, y1: 0.98 }),
    graveyard: Object.freeze({ x0: 0.80, y0: 0.50, x1: 0.98, y1: 0.74 }),
    deck: Object.freeze({ x0: 0.80, y0: 0.74, x1: 0.98, y1: 0.98 }),
  }),
  p2: Object.freeze({
    base: Object.freeze({ x0: 0.20, y0: 0.23, x1: 0.96, y1: 0.50 }),
    soulArea: Object.freeze({ x0: 0.20, y0: 0.02, x1: 0.96, y1: 0.23 }),
    graveyard: Object.freeze({ x0: 0.02, y0: 0.26, x1: 0.20, y1: 0.50 }),
    deck: Object.freeze({ x0: 0.02, y0: 0.02, x1: 0.20, y1: 0.26 }),
  }),
  excludeRects: Object.freeze([]),
});

/** Side-by-side two-player overhead layout (left player = P1, right player = P2). */
export const HORIZONTAL_PALWORLD_LAYOUT: PalworldZoneLayout = Object.freeze({
  split: "horizontal",
  p1: Object.freeze({
    base: Object.freeze({ x0: 0.18, y0: 0.02, x1: 0.50, y1: 0.98 }),
    soulArea: Object.freeze({ x0: 0.02, y0: 0.24, x1: 0.18, y1: 0.68 }),
    graveyard: Object.freeze({ x0: 0.02, y0: 0.68, x1: 0.28, y1: 0.98 }),
    deck: Object.freeze({ x0: 0.02, y0: 0.02, x1: 0.18, y1: 0.24 }),
  }),
  p2: Object.freeze({
    base: Object.freeze({ x0: 0.50, y0: 0.02, x1: 0.82, y1: 0.98 }),
    soulArea: Object.freeze({ x0: 0.82, y0: 0.24, x1: 0.98, y1: 0.76 }),
    graveyard: Object.freeze({ x0: 0.65, y0: 0.02, x1: 0.98, y1: 0.24 }),
    deck: Object.freeze({ x0: 0.82, y0: 0.76, x1: 0.98, y1: 0.98 }),
  }),
  excludeRects: Object.freeze([]),
});

export function layoutForSplit(split: "vertical" | "horizontal"): PalworldZoneLayout {
  return split === "horizontal" ? HORIZONTAL_PALWORLD_LAYOUT : DEFAULT_PALWORLD_LAYOUT;
}

export function pointInBox(nx: number, ny: number, box: NormalizedBox): boolean {
  return nx >= box.x0 && nx <= box.x1 && ny >= box.y0 && ny <= box.y1;
}

export function classifyTableZone(
  nx: number,
  ny: number,
  layout: PalworldZoneLayout = DEFAULT_PALWORLD_LAYOUT,
): { side: PalworldPlayerSide; zone: PalworldZoneKind } {
  const checkSide = (side: PalworldPlayerSide, rects: PlayerZoneRects): { side: PalworldPlayerSide; zone: PalworldZoneKind } | null => {
    if (pointInBox(nx, ny, rects.soulArea)) return { side, zone: "soul-area" };
    if (pointInBox(nx, ny, rects.graveyard)) return { side, zone: "graveyard" };
    if (pointInBox(nx, ny, rects.deck)) return { side, zone: "deck" };
    if (pointInBox(nx, ny, rects.base)) return { side, zone: "base" };
    return null;
  };
  const hitP1 = checkSide("p1", layout.p1);
  if (hitP1) return hitP1;
  const hitP2 = checkSide("p2", layout.p2);
  if (hitP2) return hitP2;

  const side: PalworldPlayerSide = layout.split === "vertical" ? (ny >= 0.5 ? "p1" : "p2") : nx < 0.5 ? "p1" : "p2";
  return { side, zone: "base" };
}

function isValidQuad(quad: Quad | null | undefined): quad is Quad {
  if (!quad || quad.length !== 4) return false;
  for (let i = 0; i < 4; i += 1) {
    const pt = quad[i];
    if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return false;
  }
  return true;
}

/**
 * Determine whether a tracked Palworld card is Standing (`"stand"`) or Rested (`"rest"`).
 * When a valid 4-corner `quad` is supplied, uses the quad's long-edge vector direction so tilted
 * or perspective-skewed cards classify accurately: horizontal long-axis (`|dx| > |dy| * 1.15`) vs
 * vertical (`|dy| > |dx| * 1.15`). Falls back to the axis-aligned `box` aspect ratio when `quad`
 * is null, degenerate, or near a 45° diagonal.
 * Portrait cards (`pal`, `soul`, `gear`, `event`) are rested when laid horizontally.
 * Landscape cards (`structure`) are upright horizontally and rested when turned vertically.
 */
export function classifyCardOrientation(
  box: readonly [number, number, number, number],
  kind: PalworldCardKind,
  quad?: Quad | null,
): PalworldOrientation {
  if (isValidQuad(quad)) {
    const [p0, p1, p2, p3] = quad;
    const dx01 = p1[0] - p0[0];
    const dy01 = p1[1] - p0[1];
    const dx32 = p2[0] - p3[0];
    const dy32 = p2[1] - p3[1];
    const edge01 = Math.hypot(dx01, dy01);
    const edge23 = Math.hypot(dx32, dy32);

    const dx12 = p2[0] - p1[0];
    const dy12 = p2[1] - p1[1];
    const dx03 = p3[0] - p0[0];
    const dy03 = p3[1] - p0[1];
    const edge12 = Math.hypot(dx12, dy12);
    const edge30 = Math.hypot(dx03, dy03);

    const spanA = edge01 + edge23;
    const spanB = edge12 + edge30;
    const maxSpan = Math.max(spanA, spanB);
    const minSpan = Math.min(spanA, spanB);

    if (maxSpan > 1e-3 && maxSpan > minSpan * 1.05) {
      const longDx = spanA >= spanB ? 0.5 * (dx01 + dx32) : 0.5 * (dx12 + dx03);
      const longDy = spanA >= spanB ? 0.5 * (dy01 + dy32) : 0.5 * (dy12 + dy03);
      const absDx = Math.abs(longDx);
      const absDy = Math.abs(longDy);
      if (absDx > absDy * 1.15) {
        return kind === "structure" ? "stand" : "rest";
      }
      if (absDy > absDx * 1.15) {
        return kind === "structure" ? "rest" : "stand";
      }
    }
  }

  const w = Math.max(1, box[2]);
  const h = Math.max(1, box[3]);
  const ratio = w / h;
  if (kind === "structure") {
    return ratio < 1 / 1.08 ? "rest" : "stand";
  }
  return ratio > 1.08 ? "rest" : "stand";
}

/** Build soft `ZonePrior[]` for TabletopCV `BoardGraph` from Palworld catalog metadata and layout. */
export function buildPalworldZonePriors(
  cards: Iterable<PalworldCatalogCardMeta>,
  layout: PalworldZoneLayout = DEFAULT_PALWORLD_LAYOUT,
): ZonePrior[] {
  const soulIds = new Set<string>();
  const structureIds = new Set<string>();
  for (const card of cards) {
    if (card.kind === "soul") soulIds.add(card.id);
    if (card.kind === "structure") structureIds.add(card.id);
  }
  const priors: ZonePrior[] = [];
  if (soulIds.size > 0) {
    priors.push(
      {
        name: "p1-soul-area",
        rect: [layout.p1.soulArea.x0, layout.p1.soulArea.y0, layout.p1.soulArea.x1, layout.p1.soulArea.y1],
        identities: soulIds,
        boost: 0.05,
      },
      {
        name: "p2-soul-area",
        rect: [layout.p2.soulArea.x0, layout.p2.soulArea.y0, layout.p2.soulArea.x1, layout.p2.soulArea.y1],
        identities: soulIds,
        boost: 0.05,
      },
    );
  }
  if (structureIds.size > 0) {
    priors.push(
      {
        name: "p1-base-structures",
        rect: [layout.p1.base.x0, layout.p1.base.y0, layout.p1.base.x1, layout.p1.base.y1],
        identities: structureIds,
        boost: 0.03,
      },
      {
        name: "p2-base-structures",
        rect: [layout.p2.base.x0, layout.p2.base.y0, layout.p2.base.x1, layout.p2.base.y1],
        identities: structureIds,
        boost: 0.03,
      },
    );
  }
  return priors;
}

/** Normalize a pixel-space track box center into `[0, 1]` frame coordinates. */
export function trackCenterNormalized(
  track: Pick<TrackSnapshot, "box">,
  frameWidth: number,
  frameHeight: number,
): { nx: number; ny: number } {
  const w = Math.max(1, frameWidth);
  const h = Math.max(1, frameHeight);
  return {
    nx: (track.box[0] + track.box[2] * 0.5) / w,
    ny: (track.box[1] + track.box[3] * 0.5) / h,
  };
}

/**
 * Parse a Palworld TCG decklist string (e.g. `4 EBP01-001 Jormuntide Ignis`, `10 ESOUL-001`,
 * or bare collector numbers) into Main Deck and Soul Deck collector IDs for soft decklist priors.
 */
export function parsePalworldDecklist(rawText: string): ParsedPalworldDecklist {
  const mainSet = new Set<string>();
  const soulSet = new Set<string>();
  const idPattern = /\b((?:E?(?:BP|TD|SS|SCS|EX)\d{2}|E?PR(?:-VOL\d+)?|E?SOUL|PROMO-NFS)-\d{2,3}[A-Z]*)\b/i;

  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const match = idPattern.exec(line);
    if (!match?.[1]) continue;
    const cardId = match[1].toUpperCase();
    if (cardId.includes("SOUL")) {
      soulSet.add(cardId);
    } else {
      mainSet.add(cardId);
    }
  }
  const main = Array.from(mainSet);
  const soul = Array.from(soulSet);
  return { main, soul, allIds: [...main, ...soul] };
}

/** Extract a PalworldCatalogCardMeta index from a loaded TabletopCV `catalog.json` document. */
export function extractPalworldCatalogMeta(rawCatalog: unknown): Map<string, PalworldCatalogCardMeta> {
  const map = new Map<string, PalworldCatalogCardMeta>();
  if (typeof rawCatalog !== "object" || rawCatalog === null) return map;
  const cards = (rawCatalog as { cards?: unknown }).cards;
  if (!Array.isArray(cards)) return map;

  for (const entry of cards) {
    if (typeof entry !== "object" || entry === null) continue;
    const c = entry as Record<string, unknown>;
    if (typeof c.id !== "string" || typeof c.name !== "string") continue;
    const rawKind = typeof c.kind === "string" ? c.kind.toLowerCase() : "pal";
    const kind: PalworldCardKind =
      rawKind === "structure" || rawKind === "gear" || rawKind === "event" || rawKind === "soul" ? rawKind : "pal";
    const extra =
      typeof c.extra === "object" && c.extra !== null && !Array.isArray(c.extra)
        ? (c.extra as Record<string, unknown>)
        : {};
    map.set(c.id, {
      id: c.id,
      name: c.name,
      kind,
      color: typeof extra.color === "string" ? extra.color : null,
      cost: typeof extra.cost === "number" ? extra.cost : null,
      power: typeof extra.power === "number" ? extra.power : null,
      durability: typeof extra.durability === "number" ? extra.durability : null,
      strike: typeof extra.strike === "number" ? extra.strike : null,
      elements: Array.isArray(extra.elements) ? extra.elements.filter((v): v is string => typeof v === "string") : [],
      workSuitability: Array.isArray(extra.workSuitability)
        ? extra.workSuitability.filter((v): v is string => typeof v === "string")
        : [],
      keywords: Array.isArray(extra.keywords) ? extra.keywords.filter((v): v is string => typeof v === "string") : [],
      lucky: extra.lucky === true,
      quick: extra.quick === true,
      rulesText: typeof extra.rulesText === "string" ? extra.rulesText : null,
      nameJp: typeof extra.nameJp === "string" ? extra.nameJp : null,
      setCode: typeof extra.setCode === "string" ? extra.setCode : null,
      rarity: typeof extra.rarity === "string" ? extra.rarity : null,
      palworldCenterUrl: typeof extra.palworldCenterUrl === "string" ? extra.palworldCenterUrl : null,
      art: typeof c.art === "string" ? c.art : null,
      artUrl: typeof extra.artUrl === "string" ? extra.artUrl : null,
    });
  }
  return map;
}
