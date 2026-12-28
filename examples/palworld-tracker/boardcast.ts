// SPDX-License-Identifier: Apache-2.0
// Palworld Boardcast synchronized VOD replay format (`PalworldBoardcastV1`),
// automatic turn segmentation, effect annotation, and `PWCF.<base64url>` Fork-Turn-to-Play codec.
// Wire-compatible with `cardvision/palworld/boardcast.py` and `palworldcenter.com/play/local?fork=...`.

import {
  DEFAULT_PALWORLD_CENTER_BASE_URL,
  type PlayerInferredDeck,
} from "./deck-export.js";
import type {
  PalworldMatchEvent,
  PalworldMatchEventKind,
  PalworldMatchSnapshot,
  PalworldTimeOfDay,
  PlayerBoardSnapshot,
} from "./match-tracker.js";
import type {
  PalworldCatalogCardMeta,
  PalworldOrientation,
  PalworldPlayerSide,
} from "./zones.js";

export const FORK_CODE_PREFIX = "PWCF.";
export const BOARDCAST_SCHEMA_VERSION = 1 as const;
export const BOARDCAST_KIND = "palworld-boardcast" as const;

const textEncoder = new TextEncoder();
const textDecoderFatal = new TextDecoder("utf-8", { fatal: true });

const DEFAULT_MIN_TURN_GAP_SEC = 8;
const DEFAULT_LEAVE_GRACE_FRAMES = 2;
const AUTO_DEBOUNCE_MIN_SNAPSHOTS = 6;
const FLICKER_LOOKAHEAD_SEC = 2.0;
const KO_ACTION_WINDOW_SEC = 10.0;
const DEFAULT_LIFE = 10;
const MIN_LIFE = 1;
const MAX_LIFE = 10;
const MAX_SOULS = 10;
const MAX_PALS = 5;
const PALWORLD_DECK_COLORS = new Set(["Red", "Blue", "Green", "Purple"]);

export interface ForkPlayerCompact {
  readonly name?: string;
  readonly life?: number; // 1..10, default 10
  readonly pals: readonly (readonly [string, 0 | 1, number?])[]; // [cardId, 0=stand|1=rest, damageTaken?]
  readonly structs: readonly (readonly [string, 0 | 1, number?])[]; // [cardId, 0=stand|1=rest, damageTaken?]
  readonly gears?: readonly (readonly [string, 0 | 1])[];
  readonly souls: readonly [number, number]; // [standing, rested]
  readonly grave?: readonly string[];
  readonly deck?: readonly (readonly [string, number])[]; // [cardId, copies]
}

export interface BoardcastForkPayloadV1 {
  readonly v: 1;
  readonly t: number; // turn >= 1
  readonly a: 0 | 1; // active player index (0 = seat 0 / human, 1 = seat 1 / bot)
  readonly n: 0 | 1; // 0 = day, 1 = night
  readonly src?: string; // e.g. "CwfKePkDAHA@780"
  readonly p: readonly [ForkPlayerCompact, ForkPlayerCompact];
}

export interface BoardcastPalCard {
  readonly cardId: string;
  readonly name: string;
  readonly orientation: PalworldOrientation;
  readonly power: number | null;
  readonly strike: number | null;
  readonly assignedTo?: string | null;
  readonly damageTaken?: number;
}

export interface BoardcastStructureCard {
  readonly cardId: string;
  readonly name: string;
  readonly orientation: PalworldOrientation;
  readonly durability: number | null;
  readonly damageTaken?: number;
}

export interface BoardcastGearCard {
  readonly cardId: string;
  readonly name: string;
  readonly orientation: PalworldOrientation;
}

export interface BoardcastSideBoard {
  readonly label: string;
  readonly life: number;
  readonly deckRemaining: number;
  readonly pals: readonly BoardcastPalCard[];
  readonly structures: readonly BoardcastStructureCard[];
  readonly gears: readonly BoardcastGearCard[];
  readonly souls: {
    readonly total: number;
    readonly standing: number;
    readonly rested: number;
  };
  readonly graveyardTop: string | null;
  readonly graveyardSeen: readonly string[];
  readonly totalPower: number;
  readonly standingStrike: number;
}

export type BoardcastEventNote = "attack_or_rest" | "ko_or_left";

export type BoardcastTargetKind = "ko" | "damage" | "assign" | "effect";

export interface BoardcastActionTarget {
  readonly side: PalworldPlayerSide;
  readonly cardId: string;
  readonly cardName?: string | null;
  readonly zone?: "pal" | "structure" | "gear";
  readonly kind: BoardcastTargetKind;
  readonly badge?: string;
}

export interface BoardcastEvent {
  readonly tSec: number;
  readonly side: PalworldPlayerSide;
  readonly kind: PalworldMatchEventKind;
  readonly trackId?: string | null;
  readonly cardId: string | null;
  readonly cardName: string | null;
  readonly summary: string;
  readonly turnNumber?: number;
  readonly effectText?: string;
  readonly note?: BoardcastEventNote;
  readonly casterNote?: string;
  readonly targets?: readonly BoardcastActionTarget[];
  readonly subEffects?: readonly string[];
}

export interface BoardcastStep {
  readonly stepIndex: number;
  readonly tSec: number;
  readonly side: PalworldPlayerSide;
  readonly headline: string;
  readonly eventIndex: number;
  readonly actingCardId?: string | null;
  readonly actingSide?: PalworldPlayerSide;
  readonly casterNote?: string;
  readonly targets?: readonly BoardcastActionTarget[];
  readonly subEffects?: readonly string[];
  readonly p1?: Partial<BoardcastSideBoard>;
  readonly p2?: Partial<BoardcastSideBoard>;
}

export interface BoardcastTurn {
  readonly turnNumber: number;
  readonly activePlayer: PalworldPlayerSide;
  readonly tStartSec: number;
  readonly tEndSec: number;
  readonly snapshotSec?: number;
  readonly timeOfDay: PalworldTimeOfDay;
  readonly p1: BoardcastSideBoard;
  readonly p2: BoardcastSideBoard;
  readonly events: readonly BoardcastEvent[];
  readonly steps?: readonly BoardcastStep[];
  readonly featuredCardIds?: readonly string[];
  readonly forkP1Code: string;
  readonly forkP2Code: string;
  readonly forkP1Url: string;
  readonly forkP2Url: string;
}

export interface BoardcastSource {
  readonly type: "youtube" | "video" | "frames";
  readonly youtubeId?: string;
  readonly videoUrl?: string;
  readonly durationSec?: number;
  readonly sampleEverySec?: number;
}

export interface PalworldBoardcastV1 {
  readonly schemaVersion: typeof BOARDCAST_SCHEMA_VERSION;
  readonly kind: typeof BOARDCAST_KIND;
  readonly id: string;
  readonly title: string;
  readonly event?: string;
  readonly source: BoardcastSource;
  readonly players: {
    readonly p1: string;
    readonly p2: string;
  };
  readonly deckColors?: {
    readonly p1: readonly string[];
    readonly p2: readonly string[];
  };
  readonly turns: readonly BoardcastTurn[];
  readonly events: readonly BoardcastEvent[];
  readonly inferredDecks: {
    readonly p1: PlayerInferredDeck;
    readonly p2: PlayerInferredDeck;
  };
  readonly cards: Readonly<Record<string, PalworldCatalogCardMeta>>;
}

export type BoardcastTurnForkInput = Pick<
  BoardcastTurn,
  "turnNumber" | "activePlayer" | "timeOfDay" | "p1" | "p2"
>;

export interface TurnForkCodes {
  readonly forkP1Code: string;
  readonly forkP2Code: string;
  readonly forkP1Url: string;
  readonly forkP2Url: string;
}

export interface SegmentBoardcastTurnsOptions {
  readonly catalogMeta?: ReadonlyMap<string, PalworldCatalogCardMeta>;
  readonly p1Label?: string;
  readonly p2Label?: string;
  readonly inferredP1?: PlayerInferredDeck | null;
  readonly inferredP2?: PlayerInferredDeck | null;
  readonly sourceTagPrefix?: string;
  readonly minTurnGapSec?: number;
  readonly initialActivePlayer?: PalworldPlayerSide;
  readonly debounceOcclusions?: boolean;
  readonly leaveGraceFrames?: number;
  readonly baseUrl?: string;
}

export interface BuildBoardcastOptions {
  readonly id?: string;
  readonly title?: string;
  readonly event?: string;
  readonly source?: Partial<BoardcastSource>;
  readonly p1Label?: string;
  readonly p2Label?: string;
  readonly catalogMeta?: ReadonlyMap<string, PalworldCatalogCardMeta>;
  readonly minTurnGapSec?: number;
  readonly initialActivePlayer?: PalworldPlayerSide;
  readonly debounceOcclusions?: boolean;
  readonly leaveGraceFrames?: number;
  readonly baseUrl?: string;
}

function checksumByte(bytes: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    sum = (sum + bytes[i]!) & 0xff;
  }
  return sum;
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(text: string): Uint8Array | null {
  if (!text || !/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) {
    return null;
  }
  const clean = text.replace(/-/g, "+").replace(/_/g, "/");
  const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
  try {
    const bin = atob(clean + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function clampLife(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return DEFAULT_LIFE;
  return Math.max(MIN_LIFE, Math.min(MAX_LIFE, Math.trunc(raw)));
}

function roundTime(tSec: number): number {
  return Math.round(tSec * 100) / 100;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isValidCardTuple(entry: unknown, allowDamage: boolean): boolean {
  if (!Array.isArray(entry)) return false;
  if (entry.length < 2 || entry.length > (allowDamage ? 3 : 2)) return false;
  if (typeof entry[0] !== "string" || entry[0].length === 0) return false;
  if (entry[1] !== 0 && entry[1] !== 1) return false;
  if (entry.length === 3 && entry[2] !== undefined && (typeof entry[2] !== "number" || !Number.isFinite(entry[2]))) {
    return false;
  }
  return true;
}

function isValidForkPlayer(raw: unknown): raw is ForkPlayerCompact {
  if (!isPlainObject(raw)) return false;
  if (raw.name !== undefined && typeof raw.name !== "string") return false;
  if (raw.life !== undefined && (typeof raw.life !== "number" || !Number.isFinite(raw.life))) return false;
  if (!Array.isArray(raw.pals) || !raw.pals.every((p) => isValidCardTuple(p, true))) return false;
  if (!Array.isArray(raw.structs) || !raw.structs.every((s) => isValidCardTuple(s, true))) return false;
  if (raw.gears !== undefined && (!Array.isArray(raw.gears) || !raw.gears.every((g) => isValidCardTuple(g, false)))) {
    return false;
  }
  if (
    !Array.isArray(raw.souls) ||
    raw.souls.length !== 2 ||
    typeof raw.souls[0] !== "number" ||
    typeof raw.souls[1] !== "number" ||
    !Number.isFinite(raw.souls[0]) ||
    !Number.isFinite(raw.souls[1])
  ) {
    return false;
  }
  if (raw.grave !== undefined && (!Array.isArray(raw.grave) || !raw.grave.every((id) => typeof id === "string"))) {
    return false;
  }
  if (
    raw.deck !== undefined &&
    (!Array.isArray(raw.deck) ||
      !raw.deck.every(
        (d) =>
          Array.isArray(d) &&
          d.length === 2 &&
          typeof d[0] === "string" &&
          typeof d[1] === "number" &&
          Number.isFinite(d[1]),
      ))
  ) {
    return false;
  }
  return true;
}

/**
 * Encode a `BoardcastForkPayloadV1` into a checksummed `PWCF.<base64url>` code
 * compatible with PalworldCenter's `/play/local?fork=...` simulator and `cardvision/palworld/boardcast.py`.
 */
export function encodeBoardcastForkCode(payload: BoardcastForkPayloadV1): string {
  const utf8Bytes = textEncoder.encode(JSON.stringify(payload));
  const combined = new Uint8Array(utf8Bytes.length + 1);
  combined.set(utf8Bytes, 0);
  combined[utf8Bytes.length] = checksumByte(utf8Bytes);
  return FORK_CODE_PREFIX + b64urlEncode(combined);
}

/**
 * Decode and checksum-verify a `PWCF.<base64url>` forked board state code.
 * Returns `null` if prefix, base64url, checksum, UTF-8, JSON, or schema validation fails.
 */
export function decodeBoardcastForkCode(raw: string): BoardcastForkPayloadV1 | null {
  if (typeof raw !== "string") return null;
  const clean = raw.replace(/\s+/g, "");
  if (!/^pwcf\./i.test(clean)) return null;
  const dotIdx = clean.indexOf(".");
  const bytes = b64urlDecode(clean.slice(dotIdx + 1));
  if (!bytes || bytes.length < 3) return null;

  const body = bytes.subarray(0, bytes.length - 1);
  const expectedChk = bytes[bytes.length - 1]!;
  if (checksumByte(body) !== expectedChk) return null;

  let jsonText: string;
  try {
    jsonText = textDecoderFatal.decode(body);
  } catch {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }

  if (!isPlainObject(parsed)) return null;
  if (parsed.v !== 1) return null;
  if (typeof parsed.t !== "number" || !Number.isInteger(parsed.t) || parsed.t < 1) return null;
  if (parsed.a !== 0 && parsed.a !== 1) return null;
  if (parsed.n !== 0 && parsed.n !== 1) return null;
  if (parsed.src !== undefined && typeof parsed.src !== "string") return null;
  if (!Array.isArray(parsed.p) || parsed.p.length !== 2) return null;
  if (!isValidForkPlayer(parsed.p[0]) || !isValidForkPlayer(parsed.p[1])) return null;

  return parsed as unknown as BoardcastForkPayloadV1;
}

/**
 * Build a PalworldCenter Fork-Turn-to-Play URL:
 * `${baseUrl}/play/local?fork=${encodeURIComponent(encodeBoardcastForkCode(payload))}`.
 */
export function buildBoardcastForkUrl(
  payload: BoardcastForkPayloadV1,
  baseUrl = DEFAULT_PALWORLD_CENTER_BASE_URL,
): string {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  return `${normalizedBase}/play/local?fork=${encodeURIComponent(encodeBoardcastForkCode(payload))}`;
}

function sideToForkCompact(
  side: BoardcastSideBoard,
  label: string,
  inferredDeck?: PlayerInferredDeck | null,
): ForkPlayerCompact {
  const pals: Array<readonly [string, 0 | 1, number?]> = side.pals.slice(0, MAX_PALS).map((pal) => {
    const orient: 0 | 1 = pal.orientation === "rest" ? 1 : 0;
    return pal.damageTaken && pal.damageTaken > 0
      ? ([pal.cardId, orient, Math.trunc(pal.damageTaken)] as const)
      : ([pal.cardId, orient] as const);
  });

  const structs: Array<readonly [string, 0 | 1, number?]> = side.structures.map((st) => {
    const orient: 0 | 1 = st.orientation === "rest" ? 1 : 0;
    return st.damageTaken && st.damageTaken > 0
      ? ([st.cardId, orient, Math.trunc(st.damageTaken)] as const)
      : ([st.cardId, orient] as const);
  });

  const gears: Array<readonly [string, 0 | 1]> = side.gears.map(
    (g) => [g.cardId, g.orientation === "rest" ? 1 : 0] as const,
  );

  const standing = Math.max(0, Math.min(MAX_SOULS, Math.trunc(side.souls.standing)));
  const rested = Math.max(0, Math.min(MAX_SOULS - standing, Math.trunc(side.souls.rested)));

  const graveSource =
    side.graveyardSeen.length > 0
      ? side.graveyardSeen.slice(-12)
      : side.graveyardTop
        ? [side.graveyardTop]
        : [];

  const deckPairs: Array<readonly [string, number]> = inferredDeck
    ? inferredDeck.main.slice(0, 30).map((e) => [e.cardId, Math.max(1, Math.trunc(e.count))] as const)
    : [];

  const resolvedName = (label || side.label).trim().slice(0, 32);

  return {
    ...(resolvedName ? { name: resolvedName } : {}),
    life: clampLife(side.life),
    pals,
    structs,
    ...(gears.length > 0 ? { gears } : {}),
    souls: [standing, rested] as const,
    ...(graveSource.length > 0 ? { grave: graveSource } : {}),
    ...(deckPairs.length > 0 ? { deck: deckPairs } : {}),
  };
}

/**
 * Build P1 and P2 perspective fork codes & PalworldCenter Play-vs-Bot URLs for a turn.
 * `forkP2Code` swaps `p: [p2Compact, p1Compact]` and flips `a: active === "p2" ? 0 : 1`
 * so seat 0 (`player-1`) is always the human player taking over that side.
 */
export function buildTurnForkCodes(
  turn: BoardcastTurnForkInput,
  p1Label: string,
  p2Label: string,
  inferredP1?: PlayerInferredDeck | null,
  inferredP2?: PlayerInferredDeck | null,
  src?: string,
  baseUrl = DEFAULT_PALWORLD_CENTER_BASE_URL,
): TurnForkCodes {
  const p1Compact = sideToForkCompact(turn.p1, p1Label, inferredP1);
  const p2Compact = sideToForkCompact(turn.p2, p2Label, inferredP2);
  const turnNum = Math.max(1, Math.trunc(turn.turnNumber));
  const nightBit: 0 | 1 = turn.timeOfDay === "night" ? 1 : 0;

  const p1Payload: BoardcastForkPayloadV1 = {
    v: 1,
    t: turnNum,
    a: turn.activePlayer === "p1" ? 0 : 1,
    n: nightBit,
    ...(src ? { src } : {}),
    p: [p1Compact, p2Compact],
  };

  const p2Payload: BoardcastForkPayloadV1 = {
    v: 1,
    t: turnNum,
    a: turn.activePlayer === "p2" ? 0 : 1,
    n: nightBit,
    ...(src ? { src } : {}),
    p: [p2Compact, p1Compact],
  };

  const forkP1Code = encodeBoardcastForkCode(p1Payload);
  const forkP2Code = encodeBoardcastForkCode(p2Payload);
  const normalizedBase = baseUrl.replace(/\/+$/, "");

  return {
    forkP1Code,
    forkP2Code,
    forkP1Url: `${normalizedBase}/play/local?fork=${encodeURIComponent(forkP1Code)}`,
    forkP2Url: `${normalizedBase}/play/local?fork=${encodeURIComponent(forkP2Code)}`,
  };
}

function emptyInferredDeck(): PlayerInferredDeck {
  return {
    main: [],
    soul: [],
    totalMainCopies: 0,
    totalSoulCopies: 0,
    pwcCode: null,
    palworldCenterImportUrl: null,
    textList: "",
  };
}

function eventsMatch(a: PalworldMatchEvent, b: PalworldMatchEvent): boolean {
  return (
    a.tSec === b.tSec &&
    a.side === b.side &&
    a.kind === b.kind &&
    a.trackId === b.trackId &&
    a.cardId === b.cardId &&
    a.summary === b.summary
  );
}

/**
 * Extract the newly occurring events for frame `curr` given the previous snapshot's `recentEvents`.
 * Supports both cumulative `PalworldMatchTracker` arrays (including sliding-window eviction)
 * and synthetic per-frame event lists.
 */
function extractDeltaEvents(
  prevEvents: readonly PalworldMatchEvent[] | null,
  currEvents: readonly PalworldMatchEvent[],
): readonly PalworldMatchEvent[] {
  if (!prevEvents || prevEvents.length === 0) return currEvents;
  if (currEvents.length === 0) return [];

  // Fast path: exact cumulative prefix match (common case when maxEventHistory isn't exceeded).
  if (currEvents.length >= prevEvents.length) {
    let prefixMatch = true;
    for (let i = 0; i < prevEvents.length; i += 1) {
      if (!eventsMatch(prevEvents[i]!, currEvents[i]!)) {
        prefixMatch = false;
        break;
      }
    }
    if (prefixMatch) {
      return currEvents.slice(prevEvents.length);
    }
  }

  // Sliding-window eviction path: find longest suffix of `prevEvents` matching a prefix of `currEvents`.
  const maxOverlap = Math.min(prevEvents.length, currEvents.length);
  for (let overlap = maxOverlap; overlap >= 1; overlap -= 1) {
    const startPrev = prevEvents.length - overlap;
    let ok = true;
    for (let k = 0; k < overlap; k += 1) {
      if (!eventsMatch(prevEvents[startPrev + k]!, currEvents[k]!)) {
        ok = false;
        break;
      }
    }
    if (ok) {
      return currEvents.slice(overlap);
    }
  }

  // No overlap: synthetic per-frame events.
  return currEvents;
}

function convertSideBoard(side: PlayerBoardSnapshot, labelOverride?: string): BoardcastSideBoard {
  const structByTrackId = new Map<string, string>();
  for (const st of side.structures) {
    structByTrackId.set(st.trackId, st.cardId);
  }

  const pals: BoardcastPalCard[] = side.pals.slice(0, MAX_PALS).map((pal) => {
    const assignedTo = pal.assignedStructureTrackId
      ? (structByTrackId.get(pal.assignedStructureTrackId) ?? null)
      : null;
    return {
      cardId: pal.cardId,
      name: pal.name,
      orientation: pal.orientation,
      power: pal.meta?.power ?? null,
      strike: pal.meta?.strike ?? null,
      ...(assignedTo !== null ? { assignedTo } : {}),
    };
  });

  const structures: BoardcastStructureCard[] = side.structures.map((st) => ({
    cardId: st.cardId,
    name: st.name,
    orientation: st.orientation,
    durability: st.meta?.durability ?? null,
  }));

  const gears: BoardcastGearCard[] = side.gears.map((g) => ({
    cardId: g.cardId,
    name: g.name,
    orientation: g.orientation,
  }));

  return {
    label: labelOverride?.trim() || side.label,
    life: DEFAULT_LIFE,
    deckRemaining: side.deckRemaining,
    pals,
    structures,
    gears,
    souls: {
      total: side.souls.total,
      standing: side.souls.standing,
      rested: side.souls.rested,
    },
    graveyardTop: side.graveyardTop?.cardId ?? (side.graveyardSeen[side.graveyardSeen.length - 1] ?? null),
    graveyardSeen: [...side.graveyardSeen],
    totalPower: side.totalPower,
    standingStrike: side.standingStrike,
  };
}

function sideCardCount(side: PlayerBoardSnapshot): number {
  return (
    side.pals.length +
    side.structures.length +
    side.gears.length +
    side.eventsActive.length +
    side.souls.total
  );
}

function sideHasRestedCard(side: PlayerBoardSnapshot): boolean {
  if (side.souls.rested > 0) return true;
  if (side.pals.some((c) => c.orientation === "rest")) return true;
  if (side.structures.some((c) => c.orientation === "rest")) return true;
  if (side.gears.some((c) => c.orientation === "rest")) return true;
  return false;
}

function countStoodTransitions(
  prevSide: PlayerBoardSnapshot,
  currSide: PlayerBoardSnapshot,
  deltaEvents: readonly PalworldMatchEvent[],
  side: PalworldPlayerSide,
): { count: number; stoodTrackIds: string[] } {
  const stoodTrackIds: string[] = [];
  const counted = new Set<string>();

  for (const ev of deltaEvents) {
    if (ev.side === side && ev.kind === "card_stood") {
      const key = ev.trackId ?? `${ev.cardId ?? ""}@${ev.tSec}`;
      if (!counted.has(key)) {
        counted.add(key);
        if (ev.trackId) stoodTrackIds.push(ev.trackId);
      }
    }
  }

  // Also inspect direct track orientation changes (handles synthetic snapshots without explicit events).
  const prevOrient = new Map<string, PalworldOrientation>();
  for (const c of [...prevSide.pals, ...prevSide.structures, ...prevSide.gears]) {
    prevOrient.set(c.trackId, c.orientation);
  }
  for (const c of [...currSide.pals, ...currSide.structures, ...currSide.gears]) {
    if (prevOrient.get(c.trackId) === "rest" && c.orientation === "stand" && !counted.has(c.trackId)) {
      counted.add(c.trackId);
      stoodTrackIds.push(c.trackId);
    }
  }

  // Soul refresh (rested Souls standing back up).
  let soulRefreshCount = 0;
  if (
    prevSide.souls.rested > 0 &&
    currSide.souls.rested < prevSide.souls.rested &&
    currSide.souls.standing > prevSide.souls.standing
  ) {
    soulRefreshCount = Math.min(
      prevSide.souls.rested - currSide.souls.rested,
      currSide.souls.standing - prevSide.souls.standing,
    );
  }

  return { count: counted.size + soulRefreshCount, stoodTrackIds };
}

function findCardMetaInSnapshot(
  snap: PalworldMatchSnapshot,
  cardId: string,
): PalworldCatalogCardMeta | null {
  for (const side of [snap.p1, snap.p2] as const) {
    for (const c of [
      ...side.pals,
      ...side.structures,
      ...side.gears,
      ...side.eventsActive,
      ...side.souls.tracks,
      ...(side.graveyardTop ? [side.graveyardTop] : []),
    ]) {
      if (c.cardId === cardId && c.meta) return c.meta;
    }
  }
  if (snap.featuredCard?.id === cardId) return snap.featuredCard;
  return null;
}

function isQuickEvent(
  ev: Pick<BoardcastEvent, "kind" | "cardId">,
  snap: PalworldMatchSnapshot,
  catalogMeta?: ReadonlyMap<string, PalworldCatalogCardMeta>,
): boolean {
  if (ev.kind !== "event_cast" || !ev.cardId) return false;
  const meta = catalogMeta?.get(ev.cardId) ?? findCardMetaInSnapshot(snap, ev.cardId);
  return meta?.quick === true;
}

function boardRichness(snap: PalworldMatchSnapshot): number {
  return (
    snap.p1.pals.length +
    snap.p2.pals.length +
    snap.p1.structures.length +
    snap.p2.structures.length +
    snap.p1.gears.length +
    snap.p2.gears.length +
    0.25 * (snap.p1.souls.total + snap.p2.souls.total)
  );
}

interface BridgedSideCards {
  readonly pals: BoardcastPalCard[];
  readonly structures: BoardcastStructureCard[];
  readonly gears: BoardcastGearCard[];
}

function mergeBridgedSideBoard(
  base: BoardcastSideBoard,
  bridged?: BridgedSideCards,
): BoardcastSideBoard {
  if (!bridged) return base;
  const pals = [...base.pals];
  const structures = [...base.structures];
  const gears = [...base.gears];

  const palCounts = new Map<string, number>();
  for (const p of pals) palCounts.set(p.cardId, (palCounts.get(p.cardId) ?? 0) + 1);
  for (const bp of bridged.pals) {
    if (pals.length >= MAX_PALS) break;
    if ((palCounts.get(bp.cardId) ?? 0) === 0) {
      pals.push(bp);
      palCounts.set(bp.cardId, 1);
    }
  }

  const structCounts = new Map<string, number>();
  for (const s of structures) structCounts.set(s.cardId, (structCounts.get(s.cardId) ?? 0) + 1);
  for (const bs of bridged.structures) {
    if ((structCounts.get(bs.cardId) ?? 0) === 0) {
      structures.push(bs);
      structCounts.set(bs.cardId, 1);
    }
  }

  const gearCounts = new Map<string, number>();
  for (const g of gears) gearCounts.set(g.cardId, (gearCounts.get(g.cardId) ?? 0) + 1);
  for (const bg of bridged.gears) {
    if ((gearCounts.get(bg.cardId) ?? 0) === 0) {
      gears.push(bg);
      gearCounts.set(bg.cardId, 1);
    }
  }

  if (
    pals.length === base.pals.length &&
    structures.length === base.structures.length &&
    gears.length === base.gears.length
  ) {
    return base;
  }

  const totalPower = pals.reduce((acc, p) => acc + (p.power ?? 0), 0);
  const standingStrike = pals.reduce((acc, p) => acc + (p.orientation === "stand" ? (p.strike ?? 0) : 0), 0);
  return {
    ...base,
    pals,
    structures,
    gears,
    totalPower,
    standingStrike,
  };
}

function isPermanentDeployKind(kind: PalworldMatchEventKind): boolean {
  return kind === "pal_deployed" || kind === "structure_built" || kind === "gear_played";
}

function debounceOcclusionBlips(
  snapshots: readonly PalworldMatchSnapshot[],
  frameDeltas: BoardcastEvent[][],
  leaveGraceFrames: number,
  p1Label: string,
  p2Label: string,
): Map<number, Record<PalworldPlayerSide, BridgedSideCards>> {
  const bridgedByFrame = new Map<number, Record<PalworldPlayerSide, BridgedSideCards>>();
  const n = frameDeltas.length;
  if (leaveGraceFrames <= 0 || n < 3) return bridgedByFrame;

  const ensureBridge = (frameIdx: number, side: PalworldPlayerSide): BridgedSideCards => {
    let rec = bridgedByFrame.get(frameIdx);
    if (!rec) {
      rec = {
        p1: { pals: [], structures: [], gears: [] },
        p2: { pals: [], structures: [], gears: [] },
      };
      bridgedByFrame.set(frameIdx, rec);
    }
    return rec[side];
  };

  const dropped = new Set<string>();
  const keyOf = (fi: number, ei: number): string => `${fi}:${ei}`;

  // Pass 1: suppress (card_left_board @ i, permanent deploy @ j) pairs within `leaveGraceFrames`
  // and bridge the occluded card across intermediate frames `i .. j - 1`.
  for (let i = 0; i < n; i += 1) {
    const eventsI = frameDeltas[i]!;
    for (let ei = 0; ei < eventsI.length; ei += 1) {
      if (dropped.has(keyOf(i, ei))) continue;
      const ev = eventsI[ei]!;
      if (ev.kind !== "card_left_board" || !ev.cardId) continue;

      let matchedFrame = -1;
      let matchedIdx = -1;
      const maxJ = Math.min(n - 1, i + leaveGraceFrames);
      for (let j = i + 1; j <= maxJ; j += 1) {
        const eventsJ = frameDeltas[j]!;
        for (let ej = 0; ej < eventsJ.length; ej += 1) {
          if (dropped.has(keyOf(j, ej))) continue;
          const ev2 = eventsJ[ej]!;
          if (
            isPermanentDeployKind(ev2.kind) &&
            ev2.side === ev.side &&
            ev2.cardId === ev.cardId
          ) {
            matchedFrame = j;
            matchedIdx = ej;
            break;
          }
        }
        if (matchedFrame >= 0) break;
      }

      if (matchedFrame >= 0) {
        dropped.add(keyOf(i, ei));
        dropped.add(keyOf(matchedFrame, matchedIdx));

        if (i > 0) {
          const prevSnap = snapshots[i - 1]!;
          const prevBoard = convertSideBoard(
            prevSnap[ev.side],
            ev.side === "p1" ? p1Label : p2Label,
          );
          const pal = prevBoard.pals.find((p) => p.cardId === ev.cardId);
          const st = !pal ? prevBoard.structures.find((s) => s.cardId === ev.cardId) : undefined;
          const gear = !pal && !st ? prevBoard.gears.find((g) => g.cardId === ev.cardId) : undefined;
          for (let fill = i; fill < matchedFrame; fill += 1) {
            const bucket = ensureBridge(fill, ev.side);
            if (pal) bucket.pals.push(pal);
            else if (st) bucket.structures.push(st);
            else if (gear) bucket.gears.push(gear);
          }
        }
      }
    }
  }

  // Pass 2: drop 1-frame transient permanent deployments (deploy @ i immediately followed by
  // card_left_board @ i + 1) on interior frames `1 <= i < n - 1`.
  for (let i = 1; i < n - 1; i += 1) {
    const eventsI = frameDeltas[i]!;
    const eventsNext = frameDeltas[i + 1]!;
    for (let ei = 0; ei < eventsI.length; ei += 1) {
      if (dropped.has(keyOf(i, ei))) continue;
      const ev = eventsI[ei]!;
      if (!isPermanentDeployKind(ev.kind) || !ev.cardId) continue;

      for (let en = 0; en < eventsNext.length; en += 1) {
        if (dropped.has(keyOf(i + 1, en))) continue;
        const evNext = eventsNext[en]!;
        if (
          evNext.kind === "card_left_board" &&
          evNext.side === ev.side &&
          evNext.cardId === ev.cardId &&
          (!ev.trackId || !evNext.trackId || ev.trackId === evNext.trackId)
        ) {
          dropped.add(keyOf(i, ei));
          dropped.add(keyOf(i + 1, en));
          break;
        }
      }
    }
  }

  if (dropped.size > 0) {
    for (let i = 0; i < n; i += 1) {
      const eventsI = frameDeltas[i]!;
      frameDeltas[i] = eventsI.filter((_ev, ei) => !dropped.has(keyOf(i, ei)));
    }
  }

  return bridgedByFrame;
}

type CompactStepSideBoard = Omit<BoardcastSideBoard, "label" | "graveyardSeen">;

function compactStepSide(side: BoardcastSideBoard): CompactStepSideBoard {
  return {
    life: side.life,
    deckRemaining: side.deckRemaining,
    pals: side.pals,
    structures: side.structures,
    gears: side.gears,
    souls: side.souls,
    graveyardTop: side.graveyardTop,
    totalPower: side.totalPower,
    standingStrike: side.standingStrike,
  };
}

/**
 * Resolve a step's compact/optional side snapshot against its parent turn's full canonical board.
 */
export function resolveStepSideBoard(
  turn: BoardcastTurn,
  step: BoardcastStep | null | undefined,
  side: PalworldPlayerSide,
): BoardcastSideBoard {
  const base = turn[side];
  const patch = step?.[side];
  if (!patch) return base;
  return {
    ...base,
    ...patch,
  };
}

function inferDeckColorsFromInferredDeck(
  deck: PlayerInferredDeck,
  cardsMap: ReadonlyMap<string, PalworldCatalogCardMeta>,
): string[] {
  const counts = new Map<string, number>();
  for (const entry of deck.main) {
    const color = cardsMap.get(entry.cardId)?.color;
    if (color && PALWORLD_DECK_COLORS.has(color)) {
      counts.set(color, (counts.get(color) ?? 0) + Math.max(1, entry.count));
    }
  }
  const sorted = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return sorted.slice(0, 2).map(([color]) => color);
}

/**
 * Automatically segment a sequence of `PalworldMatchSnapshot`s into `BoardcastTurn[]`
 * with flicker debouncing, effect text annotations, combat/KO notes, and per-turn `PWCF.` fork codes.
 */
export function segmentBoardcastTurns(
  snapshots: readonly PalworldMatchSnapshot[],
  options: SegmentBoardcastTurnsOptions = {},
): BoardcastTurn[] {
  if (snapshots.length === 0) return [];

  const minTurnGapSec = Math.max(0, options.minTurnGapSec ?? DEFAULT_MIN_TURN_GAP_SEC);
  const shouldDebounceOcclusions =
    options.debounceOcclusions ?? snapshots.length >= AUTO_DEBOUNCE_MIN_SNAPSHOTS;
  const leaveGraceFrames = shouldDebounceOcclusions
    ? Math.max(0, Math.trunc(options.leaveGraceFrames ?? DEFAULT_LEAVE_GRACE_FRAMES))
    : 0;
  const lastSnap = snapshots[snapshots.length - 1]!;
  const p1Label = options.p1Label?.trim() || lastSnap.p1.label || "Player 1";
  const p2Label = options.p2Label?.trim() || lastSnap.p2.label || "Player 2";
  const inferredP1 = options.inferredP1 ?? lastSnap.p1.inferredDeck;
  const inferredP2 = options.inferredP2 ?? lastSnap.p2.inferredDeck;
  const baseUrl = options.baseUrl ?? DEFAULT_PALWORLD_CENTER_BASE_URL;

  // Start Turn 1 at the first snapshot with cards on table (or snapshot 0).
  let firstIdx = snapshots.findIndex((s) => sideCardCount(s.p1) + sideCardCount(s.p2) > 0);
  if (firstIdx < 0) firstIdx = 0;

  // Compute per-frame delta events and annotate them with rules effects + combat/KO notes.
  const frameDeltas: BoardcastEvent[][] = [];
  const lastAggressiveActionSec: Record<PalworldPlayerSide, number> = {
    p1: Number.NEGATIVE_INFINITY,
    p2: Number.NEGATIVE_INFINITY,
  };

  for (let i = 0; i < snapshots.length; i += 1) {
    const snap = snapshots[i]!;
    const prevSnap = i > 0 ? snapshots[i - 1]! : null;
    const rawDelta = extractDeltaEvents(prevSnap ? prevSnap.recentEvents : null, snap.recentEvents);
    const annotated: BoardcastEvent[] = [];

    // First pass: annotate deployments, rests, and event casts, updating aggressive action timestamps.
    for (const ev of rawDelta) {
      const meta = ev.cardId
        ? (options.catalogMeta?.get(ev.cardId) ?? findCardMetaInSnapshot(snap, ev.cardId))
        : null;

      let effectText: string | undefined;
      if (
        meta?.rulesText &&
        (ev.kind === "pal_deployed" ||
          ev.kind === "structure_built" ||
          ev.kind === "gear_played" ||
          ev.kind === "event_cast")
      ) {
        const trimmed = meta.rulesText.trim();
        if (trimmed.length > 0) effectText = trimmed;
      }

      let note: BoardcastEventNote | undefined;
      if (ev.kind === "card_rested") {
        const sideBoard = snap[ev.side];
        const restedPal =
          (ev.trackId ? sideBoard.pals.find((p) => p.trackId === ev.trackId) : undefined) ??
          (ev.cardId ? sideBoard.pals.find((p) => p.cardId === ev.cardId && p.orientation === "rest") : undefined);
        const isPal = restedPal !== undefined || meta?.kind === "pal";
        if (isPal && !restedPal?.assignedStructureTrackId) {
          note = "attack_or_rest";
          lastAggressiveActionSec[ev.side] = ev.tSec;
        }
      } else if (ev.kind === "event_cast") {
        lastAggressiveActionSec[ev.side] = ev.tSec;
      }

      annotated.push({
        tSec: roundTime(ev.tSec),
        side: ev.side,
        kind: ev.kind,
        ...(ev.trackId !== undefined ? { trackId: ev.trackId } : {}),
        cardId: ev.cardId,
        cardName: ev.cardName,
        summary: ev.summary,
        ...(effectText !== undefined ? { effectText } : {}),
        ...(note !== undefined ? { note } : {}),
      });
    }

    // Second pass: mark `card_left_board` on a Pal right after an opposing attack/event as `ko_or_left`.
    const finalAnnotated: BoardcastEvent[] = annotated.map((ev) => {
      if (ev.kind !== "card_left_board") return ev;
      const oppSide: PalworldPlayerSide = ev.side === "p1" ? "p2" : "p1";
      const meta = ev.cardId
        ? (options.catalogMeta?.get(ev.cardId) ?? (prevSnap ? findCardMetaInSnapshot(prevSnap, ev.cardId) : null))
        : null;
      const wasPalInPrev =
        prevSnap !== null &&
        prevSnap[ev.side].pals.some(
          (p) => (ev.trackId && p.trackId === ev.trackId) || (ev.cardId && p.cardId === ev.cardId),
        );
      const isPal = meta?.kind === "pal" || wasPalInPrev;
      const oppActedRecently = ev.tSec - lastAggressiveActionSec[oppSide] <= KO_ACTION_WINDOW_SEC;
      if (isPal && oppActedRecently) {
        return { ...ev, note: "ko_or_left" as const };
      }
      return ev;
    });

    frameDeltas.push(finalAnnotated);
  }

  const bridgedByFrame = debounceOcclusionBlips(
    snapshots,
    frameDeltas,
    leaveGraceFrames,
    p1Label,
    p2Label,
  );

  const boardForFrame = (frameIdx: number, side: PalworldPlayerSide): BoardcastSideBoard => {
    const snap = snapshots[frameIdx]!;
    const label = side === "p1" ? p1Label : p2Label;
    return mergeBridgedSideBoard(convertSideBoard(snap[side], label), bridgedByFrame.get(frameIdx)?.[side]);
  };

  // Pick initial active player.
  const firstSnap = snapshots[firstIdx]!;
  let activePlayer: PalworldPlayerSide =
    options.initialActivePlayer ??
    (sideCardCount(firstSnap.p2) > 0 && sideCardCount(firstSnap.p1) === 0 ? "p2" : "p1");

  const hadRested: Record<PalworldPlayerSide, boolean> = {
    p1: sideHasRestedCard(firstSnap.p1),
    p2: sideHasRestedCard(firstSnap.p2),
  };
  const maxSoulTotal: Record<PalworldPlayerSide, number> = {
    p1: firstSnap.p1.souls.total,
    p2: firstSnap.p2.souls.total,
  };

  let currentTurn = 1;
  let turnStartIdx = firstIdx;
  let lastTurnStartSec = firstSnap.tSec;
  const turns: BoardcastTurn[] = [];

  const flushTurn = (startI: number, endI: number, turnNum: number, active: PalworldPlayerSide): void => {
    const segSnaps = snapshots.slice(startI, endI + 1);
    let bestSnapIdx = startI;
    let bestSnap = segSnaps[0]!;
    let bestScore = boardRichness(bestSnap);
    for (let k = 1; k < segSnaps.length; k += 1) {
      const candidate = segSnaps[k]!;
      const score = boardRichness(candidate);
      if (score >= bestScore) {
        bestScore = score;
        bestSnap = candidate;
        bestSnapIdx = startI + k;
      }
    }

    const turnEvents: BoardcastEvent[] = [];
    const eventFrameIndices: number[] = [];
    for (let idx = startI; idx <= endI; idx += 1) {
      for (const ev of frameDeltas[idx] ?? []) {
        turnEvents.push({ ...ev, turnNumber: turnNum });
        eventFrameIndices.push(idx);
      }
    }

    // Link intra-turn combat/KO targets & friendly Structure assignments onto events.
    const enrichedEvents: BoardcastEvent[] = turnEvents.map((ev, evIdx) => {
      const frameIdx = eventFrameIndices[evIdx]!;
      const snap = snapshots[frameIdx]!;
      const targets: BoardcastActionTarget[] = [];
      const subEffects: string[] = [];

      if (ev.effectText) {
        for (const line of ev.effectText.split(/\r?\n/)) {
          const clean = line.trim();
          if (clean.length > 0) subEffects.push(clean);
        }
      }

      // Friendly Pal -> Structure assignment arrow
      if ((ev.kind === "pal_deployed" || ev.kind === "card_rested") && ev.cardId) {
        const pal = snap[ev.side].pals.find(
          (p) => (ev.trackId && p.trackId === ev.trackId) || p.cardId === ev.cardId,
        );
        if (pal?.assignedStructureTrackId) {
          const st = snap[ev.side].structures.find((s) => s.trackId === pal.assignedStructureTrackId);
          if (st) {
            targets.push({
              side: ev.side,
              cardId: st.cardId,
              cardName: st.name,
              zone: "structure",
              kind: "assign",
              badge: "Assigned",
            });
            subEffects.push(`Assigned to ${st.name}`);
          }
        }
      }

      // Attack / Event -> opposing KO / left-board targets within combat window
      if ((ev.note === "attack_or_rest" || ev.kind === "event_cast") && ev.cardId) {
        const oppSide: PalworldPlayerSide = ev.side === "p1" ? "p2" : "p1";
        const attackerMeta = options.catalogMeta?.get(ev.cardId) ?? findCardMetaInSnapshot(snap, ev.cardId);
        const dmgTag = attackerMeta?.power ? `−${attackerMeta.power} · KO` : "KO";
        const seenKo = new Set<string>();
        for (let k = evIdx + 1; k < turnEvents.length; k += 1) {
          const later = turnEvents[k]!;
          if (later.tSec - ev.tSec > KO_ACTION_WINDOW_SEC) break;
          if (later.side === oppSide && later.note === "ko_or_left" && later.cardId && !seenKo.has(later.cardId)) {
            seenKo.add(later.cardId);
            targets.push({
              side: oppSide,
              cardId: later.cardId,
              cardName: later.cardName,
              zone: "pal",
              kind: "ko",
              badge: dmgTag,
            });
            subEffects.push(`${later.cardName ?? later.cardId} knocked out / left Base`);
          }
        }
      }

      return {
        ...ev,
        ...(targets.length > 0 ? { targets } : {}),
        ...(subEffects.length > 0 ? { subEffects } : {}),
      };
    });

    const p1Board = boardForFrame(bestSnapIdx, "p1");
    const p2Board = boardForFrame(bestSnapIdx, "p2");
    const turnP1Json = JSON.stringify(compactStepSide(p1Board));
    const turnP2Json = JSON.stringify(compactStepSide(p2Board));

    // Build compact intra-turn board steps (omitting redundant label/graveyardSeen and unchanged sides).
    const steps: BoardcastStep[] = [];
    const seenStepKeys = new Set<string>();
    let prevStepSig: string | null = null;
    for (let evIdx = 0; evIdx < enrichedEvents.length; evIdx += 1) {
      const ev = enrichedEvents[evIdx]!;
      if (ev.kind === "soul_economy_changed" && enrichedEvents.some((e) => e.kind !== "soul_economy_changed")) {
        continue;
      }
      const frameIdx = eventFrameIndices[evIdx]!;
      const stepKey = `${frameIdx}:${ev.kind}:${ev.cardId ?? ""}`;
      if (seenStepKeys.has(stepKey)) continue;
      seenStepKeys.add(stepKey);
      const stepP1Compact = compactStepSide(boardForFrame(frameIdx, "p1"));
      const stepP2Compact = compactStepSide(boardForFrame(frameIdx, "p2"));
      const emitP1 = JSON.stringify(stepP1Compact) === turnP1Json ? undefined : stepP1Compact;
      const emitP2 = JSON.stringify(stepP2Compact) === turnP2Json ? undefined : stepP2Compact;
      const stepSig = JSON.stringify([ev.cardId ?? null, ev.targets ?? null, emitP1 ?? null, emitP2 ?? null]);
      if (stepSig === prevStepSig) continue;
      prevStepSig = stepSig;
      steps.push({
        stepIndex: steps.length,
        tSec: ev.tSec,
        side: ev.side,
        headline: ev.summary,
        eventIndex: evIdx,
        actingCardId: ev.cardId,
        actingSide: ev.side,
        ...(ev.casterNote !== undefined ? { casterNote: ev.casterNote } : {}),
        ...(ev.targets ? { targets: ev.targets } : {}),
        ...(ev.subEffects ? { subEffects: ev.subEffects } : {}),
        ...(emitP1 !== undefined ? { p1: emitP1 } : {}),
        ...(emitP2 !== undefined ? { p2: emitP2 } : {}),
      });
    }

    // Collect 1..3 featured non-Soul card IDs for visual card-thumbnail turn scrubber.
    const featuredCardIds: string[] = [];
    const addFeatured = (cid: string | null | undefined): void => {
      if (!cid || cid.toUpperCase().includes("SOUL")) return;
      if (featuredCardIds.length >= 3 || featuredCardIds.includes(cid)) return;
      featuredCardIds.push(cid);
    };
    for (const ev of enrichedEvents) {
      if (ev.kind === "pal_deployed" || ev.kind === "structure_built" || ev.kind === "event_cast" || ev.note === "attack_or_rest") {
        addFeatured(ev.cardId);
      }
    }
    const activeBoard = active === "p1" ? p1Board : p2Board;
    for (const pal of activeBoard.pals) addFeatured(pal.cardId);
    for (const st of activeBoard.structures) addFeatured(st.cardId);
    for (const pal of (active === "p1" ? p2Board : p1Board).pals) addFeatured(pal.cardId);

    const tStartSec = roundTime(segSnaps[0]!.tSec);
    const tEndSec = roundTime(segSnaps[segSnaps.length - 1]!.tSec);
    const snapshotSec = roundTime(bestSnap.tSec);
    const srcTag = options.sourceTagPrefix
      ? `${options.sourceTagPrefix}@${Math.max(0, Math.floor(bestSnap.tSec))}`
      : undefined;

    const forkInput: BoardcastTurnForkInput = {
      turnNumber: turnNum,
      activePlayer: active,
      timeOfDay: bestSnap.timeOfDay,
      p1: p1Board,
      p2: p2Board,
    };
    const forks = buildTurnForkCodes(forkInput, p1Label, p2Label, inferredP1, inferredP2, srcTag, baseUrl);

    turns.push({
      turnNumber: turnNum,
      activePlayer: active,
      tStartSec,
      tEndSec,
      snapshotSec,
      timeOfDay: bestSnap.timeOfDay,
      p1: p1Board,
      p2: p2Board,
      events: enrichedEvents,
      ...(steps.length > 0 ? { steps } : {}),
      ...(featuredCardIds.length > 0 ? { featuredCardIds } : {}),
      ...forks,
    });
  };

  for (let i = firstIdx + 1; i < snapshots.length; i += 1) {
    const prev = snapshots[i - 1]!;
    const curr = snapshots[i]!;
    const next = i + 1 < snapshots.length ? snapshots[i + 1]! : null;
    const rawDelta = extractDeltaEvents(prev.recentEvents, curr.recentEvents);
    const debouncedDelta = frameDeltas[i] ?? [];
    const dt = curr.tSec - lastTurnStartSec;
    const other: PalworldPlayerSide = activePlayer === "p1" ? "p2" : "p1";

    const stoodOther = countStoodTransitions(prev[other], curr[other], rawDelta, other);
    const stoodActive = countStoodTransitions(prev[activePlayer], curr[activePlayer], rawDelta, activePlayer);

    const otherStandRefresh = hadRested[other] && stoodOther.count >= 1;
    const activeStandRefresh = hadRested[activePlayer] && stoodActive.count >= 1;
    const otherSoulGrew = curr[other].souls.total > maxSoulTotal[other];
    const otherBoardDeploy = debouncedDelta.some(
      (ev) =>
        ev.side === other &&
        (ev.kind === "pal_deployed" ||
          ev.kind === "structure_built" ||
          (ev.kind === "event_cast" && !isQuickEvent(ev, curr, options.catalogMeta))),
    );

    // Guard against 1-frame CV orientation/detection flickers even after `minTurnGapSec`.
    const hasCloseNext = next !== null && next.tSec - curr.tSec <= FLICKER_LOOKAHEAD_SEC;

    const isStandFlicker = (side: PalworldPlayerSide, trackIds: readonly string[]): boolean => {
      if (!hasCloseNext || !next || trackIds.length === 0) return false;
      const nextCards = [...next[side].pals, ...next[side].structures, ...next[side].gears];
      return trackIds.every((tid) => {
        const match = nextCards.find((c) => c.trackId === tid);
        return match !== undefined && match.orientation === "rest";
      });
    };

    const isSoulFlicker = (side: PalworldPlayerSide): boolean => {
      if (!hasCloseNext || !next) return false;
      return next[side].souls.total <= maxSoulTotal[side];
    };

    const validOtherStand = otherStandRefresh && !isStandFlicker(other, stoodOther.stoodTrackIds);
    const validOtherSoul = otherSoulGrew && !isSoulFlicker(other);
    const validActiveStand =
      activeStandRefresh &&
      !validOtherStand &&
      !validOtherSoul &&
      !otherBoardDeploy &&
      !isStandFlicker(activePlayer, stoodActive.stoodTrackIds);

    let nextActive: PalworldPlayerSide | null = null;
    if (dt >= minTurnGapSec) {
      if (snapshots.length >= 15) {
        const otherEvidence =
          (validOtherSoul ? 2 : 0) +
          (validOtherStand ? (stoodOther.count >= 2 ? 2 : 1) : 0) +
          (otherBoardDeploy ? 1 : 0);
        const activeEvidence = validActiveStand ? (stoodActive.count >= 2 ? 2 : 1) : 0;
        const requiredEvidence = dt < minTurnGapSec * 2.2 ? 2 : 1;
        if (otherEvidence >= requiredEvidence) {
          nextActive = other;
        } else if (activeEvidence >= requiredEvidence) {
          nextActive = activePlayer;
        }
      } else if (validOtherStand || validOtherSoul || otherBoardDeploy) {
        nextActive = other;
      } else if (validActiveStand) {
        // Active player stood up rested cards again after a turn gap (e.g., opponent turn had no visible cards).
        nextActive = activePlayer;
      }
    }

    if (nextActive !== null) {
      flushTurn(turnStartIdx, i - 1, currentTurn, activePlayer);
      currentTurn += 1;
      activePlayer = nextActive;
      turnStartIdx = i;
      lastTurnStartSec = curr.tSec;
    }

    if (sideHasRestedCard(curr.p1)) hadRested.p1 = true;
    if (sideHasRestedCard(curr.p2)) hadRested.p2 = true;
    if (!isSoulFlicker("p1")) {
      maxSoulTotal.p1 = Math.max(maxSoulTotal.p1, curr.p1.souls.total);
    }
    if (!isSoulFlicker("p2")) {
      maxSoulTotal.p2 = Math.max(maxSoulTotal.p2, curr.p2.souls.total);
    }
  }

  flushTurn(turnStartIdx, snapshots.length - 1, currentTurn, activePlayer);
  return turns;
}

/**
 * Build a complete `PalworldBoardcastV1` replay document from an ordered sequence of
 * `PalworldMatchSnapshot`s (live capture or offline `BoardGraph` VOD consolidation).
 */
export function buildBoardcastFromSnapshots(
  snapshots: readonly PalworldMatchSnapshot[],
  options: BuildBoardcastOptions = {},
): PalworldBoardcastV1 {
  const lastSnap = snapshots.length > 0 ? snapshots[snapshots.length - 1]! : null;
  const p1Label = options.p1Label?.trim() || lastSnap?.p1.label || "Player 1";
  const p2Label = options.p2Label?.trim() || lastSnap?.p2.label || "Player 2";
  const id = options.id?.trim() || "palworld-match";
  const title = options.title?.trim() || `${p1Label} vs ${p2Label}`;
  const inferredP1 = lastSnap?.p1.inferredDeck ?? emptyInferredDeck();
  const inferredP2 = lastSnap?.p2.inferredDeck ?? emptyInferredDeck();
  const sourceTagPrefix = options.source?.youtubeId ?? id;

  const turns = segmentBoardcastTurns(snapshots, {
    ...(options.catalogMeta ? { catalogMeta: options.catalogMeta } : {}),
    p1Label,
    p2Label,
    inferredP1,
    inferredP2,
    sourceTagPrefix,
    ...(options.minTurnGapSec !== undefined ? { minTurnGapSec: options.minTurnGapSec } : {}),
    ...(options.initialActivePlayer !== undefined ? { initialActivePlayer: options.initialActivePlayer } : {}),
    ...(options.debounceOcclusions !== undefined ? { debounceOcclusions: options.debounceOcclusions } : {}),
    ...(options.leaveGraceFrames !== undefined ? { leaveGraceFrames: options.leaveGraceFrames } : {}),
    ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
  });

  const events: BoardcastEvent[] = [];
  for (const turn of turns) {
    events.push(...turn.events);
  }

  // Collect metadata index for every card referenced anywhere in the replay.
  const cardsMap = new Map<string, PalworldCatalogCardMeta>();
  const recordCard = (cardId: string, fallbackName?: string | null, directMeta?: PalworldCatalogCardMeta | null): void => {
    if (!cardId) return;
    const fromCatalog = options.catalogMeta?.get(cardId);
    if (fromCatalog) {
      cardsMap.set(cardId, fromCatalog);
      return;
    }
    if (directMeta) {
      cardsMap.set(cardId, directMeta);
      return;
    }
    if (!cardsMap.has(cardId)) {
      const isSoul = cardId.toUpperCase().includes("SOUL");
      cardsMap.set(cardId, {
        id: cardId,
        name: fallbackName ?? cardId,
        kind: isSoul ? "soul" : "pal",
      });
    }
  };

  for (const snap of snapshots) {
    if (snap.featuredCard) recordCard(snap.featuredCard.id, snap.featuredCard.name, snap.featuredCard);
    for (const side of [snap.p1, snap.p2] as const) {
      for (const c of [
        ...side.pals,
        ...side.structures,
        ...side.gears,
        ...side.eventsActive,
        ...side.souls.tracks,
        ...(side.graveyardTop ? [side.graveyardTop] : []),
      ]) {
        recordCard(c.cardId, c.name, c.meta);
      }
      for (const cid of side.graveyardSeen) recordCard(cid);
      for (const entry of [...side.inferredDeck.main, ...side.inferredDeck.soul]) {
        recordCard(entry.cardId, entry.name);
      }
    }
  }
  for (const ev of events) {
    if (ev.cardId) recordCard(ev.cardId, ev.cardName);
  }

  const cards: Record<string, PalworldCatalogCardMeta> = {};
  for (const cardId of Array.from(cardsMap.keys()).sort()) {
    cards[cardId] = cardsMap.get(cardId)!;
  }

  const durationSec =
    options.source?.durationSec ?? (lastSnap ? roundTime(lastSnap.tSec) : 0);
  const sourceType =
    options.source?.type ??
    (options.source?.youtubeId ? "youtube" : options.source?.videoUrl ? "video" : "frames");

  const source: BoardcastSource = {
    type: sourceType,
    ...(options.source?.youtubeId ? { youtubeId: options.source.youtubeId } : {}),
    ...(options.source?.videoUrl ? { videoUrl: options.source.videoUrl } : {}),
    durationSec,
    ...(options.source?.sampleEverySec !== undefined
      ? { sampleEverySec: options.source.sampleEverySec }
      : {}),
  };

  const deckColors = {
    p1: inferDeckColorsFromInferredDeck(inferredP1, cardsMap),
    p2: inferDeckColorsFromInferredDeck(inferredP2, cardsMap),
  };

  return {
    schemaVersion: BOARDCAST_SCHEMA_VERSION,
    kind: BOARDCAST_KIND,
    id,
    title,
    ...(options.event ? { event: options.event } : {}),
    source,
    players: { p1: p1Label, p2: p2Label },
    deckColors,
    turns,
    events,
    inferredDecks: { p1: inferredP1, p2: inferredP2 },
    cards,
  };
}
