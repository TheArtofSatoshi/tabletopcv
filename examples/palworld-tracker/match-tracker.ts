// SPDX-License-Identifier: Apache-2.0
// Stateful Palworld Official Card Game match & broadcast tracker built on `@tabletopcv/core`
// and `@tabletopcv/core/experimental` (`BoardGraph` + `CardAppearanceScanner`).

import {
  analysisSize,
  analyzeFrame,
  CardAppearanceScanner,
  loadRelease,
  loadSpatial,
  toFrameEvidence,
  type AppearanceEvent,
  type Frame,
  type FrameEvidenceV1,
  type LoadedRelease,
  type LoadOptions,
  type Quad,
} from "@tabletopcv/core";
import {
  BoardGraph,
  observationsFromAnalysis,
  type BoardGraphConfig,
  type BoardStepResult,
  type BoardTrackState,
  type TrackSnapshot,
} from "@tabletopcv/core/experimental";

import {
  buildPalworldCenterImportUrl,
  encodePwcDeckCode,
  formatPalworldDeckTextList,
  type InferredDeckEntry,
  type PlayerInferredDeck,
} from "./deck-export.js";
import {
  buildPalworldZonePriors,
  classifyCardOrientation,
  classifyTableZone,
  DEFAULT_PALWORLD_LAYOUT,
  extractPalworldCatalogMeta,
  trackCenterNormalized,
  type PalworldCardKind,
  type PalworldCatalogCardMeta,
  type PalworldOrientation,
  type PalworldPlayerSide,
  type PalworldZoneKind,
  type PalworldZoneLayout,
} from "./zones.js";

export type { InferredDeckEntry, PlayerInferredDeck };

export type PalworldTimeOfDay = "day" | "night";

export interface TrackedPalworldCard {
  readonly trackId: string;
  readonly cardId: string;
  readonly name: string;
  readonly kind: PalworldCardKind;
  readonly side: PalworldPlayerSide;
  readonly zone: PalworldZoneKind;
  readonly orientation: PalworldOrientation;
  readonly state: BoardTrackState;
  readonly box: readonly [number, number, number, number];
  readonly quad: Quad | null;
  readonly normalizedCenter: { readonly nx: number; readonly ny: number };
  readonly assignedStructureTrackId: string | null;
  readonly meta: PalworldCatalogCardMeta | null;
}

export interface PlayerBoardSnapshot {
  readonly side: PalworldPlayerSide;
  readonly label: string;
  readonly deckRemaining: number;
  readonly pals: readonly TrackedPalworldCard[];
  readonly structures: readonly TrackedPalworldCard[];
  readonly gears: readonly TrackedPalworldCard[];
  readonly eventsActive: readonly TrackedPalworldCard[];
  readonly souls: {
    readonly total: number;
    readonly standing: number;
    readonly rested: number;
    readonly tracks: readonly TrackedPalworldCard[];
  };
  readonly graveyardTop: TrackedPalworldCard | null;
  readonly graveyardSeen: readonly string[];
  readonly totalPower: number;
  readonly standingStrike: number;
  readonly totalStrike: number;
  readonly palLimitUsed: number;
  readonly seenCardIds: readonly string[];
  readonly luckyCardsSeen: number;
  readonly inferredDeck: PlayerInferredDeck;
}

export type PalworldMatchEventKind =
  | "pal_deployed"
  | "structure_built"
  | "gear_played"
  | "event_cast"
  | "card_rested"
  | "card_stood"
  | "soul_economy_changed"
  | "card_left_board";

export interface PalworldMatchEvent {
  readonly tSec: number;
  readonly side: PalworldPlayerSide;
  readonly kind: PalworldMatchEventKind;
  readonly trackId: string | null;
  readonly cardId: string | null;
  readonly cardName: string | null;
  readonly summary: string;
}

export interface PalworldMatchSnapshot {
  readonly tSec: number;
  readonly frameIndex: number;
  readonly timeOfDay: PalworldTimeOfDay;
  readonly turnNumber: number;
  readonly activePlayer: PalworldPlayerSide;
  readonly p1: PlayerBoardSnapshot;
  readonly p2: PlayerBoardSnapshot;
  readonly featuredCard: PalworldCatalogCardMeta | null;
  readonly recentEvents: readonly PalworldMatchEvent[];
}

export interface PalworldTrackerOptions {
  readonly catalogMeta: ReadonlyMap<string, PalworldCatalogCardMeta>;
  readonly layout?: PalworldZoneLayout;
  readonly p1Label?: string;
  readonly p2Label?: string;
  readonly maxEventHistory?: number;
}

const MAX_PALS_IN_BASE = 5;
const ASSIGN_PROXIMITY_NORM = 0.14;

function isTrackOnTable(state: BoardTrackState): boolean {
  return state === "VISIBLE" || state === "OCCLUDED_BY" || state === "MOVING";
}

function defaultMetaFor(cardId: string, name: string | null): PalworldCatalogCardMeta {
  const isSoul = cardId.toUpperCase().includes("SOUL");
  return {
    id: cardId,
    name: name ?? cardId,
    kind: isSoul ? "soul" : "pal",
  };
}

/**
 * Stateful Palworld TCG tabletop board interpreter that turns `BoardGraph` track snapshots into
 * Palworld-specific Base / Structure / Gear / Soul economy / Graveyard state and play-by-play events.
 */
export class PalworldMatchTracker {
  private readonly catalogMeta: ReadonlyMap<string, PalworldCatalogCardMeta>;
  private readonly layout: PalworldZoneLayout;
  private readonly maxEventHistory: number;

  private p1Label: string;
  private p2Label: string;
  private deckRemaining: Record<PalworldPlayerSide, number> = { p1: 50, p2: 50 };
  private timeOfDay: PalworldTimeOfDay = "day";
  private turnNumber = 1;
  private activePlayer: PalworldPlayerSide = "p1";
  private frameIndex = 0;

  private readonly prevTrackState = new Map<
    string,
    { side: PalworldPlayerSide; zone: PalworldZoneKind; cardId: string; name: string; kind: PalworldCardKind; orientation: PalworldOrientation }
  >();
  private readonly prevSoulCounts: Record<PalworldPlayerSide, { total: number; standing: number; rested: number }> = {
    p1: { total: 0, standing: 0, rested: 0 },
    p2: { total: 0, standing: 0, rested: 0 },
  };
  private readonly seenBySide: Record<PalworldPlayerSide, Set<string>> = { p1: new Set(), p2: new Set() };
  private readonly maxCopiesBySide: Record<PalworldPlayerSide, Map<string, number>> = {
    p1: new Map(),
    p2: new Map(),
  };
  private readonly seenMetaBySide: Record<PalworldPlayerSide, Map<string, PalworldCatalogCardMeta>> = {
    p1: new Map(),
    p2: new Map(),
  };
  private readonly graveyardBySide: Record<PalworldPlayerSide, string[]> = { p1: [], p2: [] };
  private readonly events: PalworldMatchEvent[] = [];
  private featuredCard: PalworldCatalogCardMeta | null = null;
  private pinnedCardId: string | null = null;

  constructor(opts: PalworldTrackerOptions) {
    this.catalogMeta = opts.catalogMeta;
    this.layout = opts.layout ?? DEFAULT_PALWORLD_LAYOUT;
    this.p1Label = opts.p1Label ?? "Player 1";
    this.p2Label = opts.p2Label ?? "Player 2";
    this.maxEventHistory = opts.maxEventHistory ?? 120;
  }

  setPlayerNames(p1: string, p2: string): void {
    if (p1.trim()) this.p1Label = p1.trim();
    if (p2.trim()) this.p2Label = p2.trim();
  }

  setTimeOfDay(time: PalworldTimeOfDay): void {
    this.timeOfDay = time;
  }

  toggleTimeOfDay(): PalworldTimeOfDay {
    this.timeOfDay = this.timeOfDay === "day" ? "night" : "day";
    return this.timeOfDay;
  }

  setTurn(turnNumber: number, activePlayer: PalworldPlayerSide): void {
    this.turnNumber = Math.max(1, Math.trunc(turnNumber));
    this.activePlayer = activePlayer;
  }

  adjustDeckRemaining(side: PalworldPlayerSide, delta: number): number {
    this.deckRemaining[side] = Math.max(0, Math.min(50, this.deckRemaining[side] + delta));
    return this.deckRemaining[side];
  }

  pinFeaturedCard(cardId: string | null): void {
    this.pinnedCardId = cardId;
    if (cardId) {
      this.featuredCard =
        this.catalogMeta.get(cardId) ??
        this.seenMetaBySide.p1.get(cardId) ??
        this.seenMetaBySide.p2.get(cardId) ??
        this.featuredCard;
    }
  }

  private pushEvent(ev: PalworldMatchEvent): void {
    this.events.push(ev);
    if (this.events.length > this.maxEventHistory) {
      this.events.splice(0, this.events.length - this.maxEventHistory);
    }
  }

  /** Advance Palworld match state from one `BoardGraph` step (or consolidated snapshot list). */
  updateFromTracks(
    tSec: number,
    tracks: readonly TrackSnapshot[],
    frameWidth: number,
    frameHeight: number,
  ): PalworldMatchSnapshot {
    this.frameIndex += 1;
    const rawTracked: Array<Omit<TrackedPalworldCard, "assignedStructureTrackId">> = [];
    const liveTrackIds = new Set<string>();

    for (const track of tracks) {
      if (!isTrackOnTable(track.state)) continue;
      const resolvedCardId = track.lockedCardId ?? (track.rawAccepted ? track.rawTopId : null);
      const resolvedName = track.lockedName ?? (track.rawAccepted ? track.rawTopName : null);
      if (!resolvedCardId) continue;
      liveTrackIds.add(track.trackId);

      const meta = this.catalogMeta.get(resolvedCardId) ?? defaultMetaFor(resolvedCardId, resolvedName);
      const center = trackCenterNormalized(track, frameWidth, frameHeight);
      const { side, zone } = classifyTableZone(center.nx, center.ny, this.layout);
      const orientation = classifyCardOrientation(track.box, meta.kind, track.quad);

      rawTracked.push({
        trackId: track.trackId,
        cardId: resolvedCardId,
        name: meta.name,
        kind: meta.kind,
        side,
        zone,
        orientation,
        state: track.state,
        box: track.box,
        quad: track.quad,
        normalizedCenter: center,
        meta,
      });

      this.seenBySide[side].add(resolvedCardId);
      this.seenMetaBySide[side].set(resolvedCardId, meta);
      if (zone === "graveyard" && !this.graveyardBySide[side].includes(resolvedCardId)) {
        this.graveyardBySide[side].push(resolvedCardId);
      }

      const prev = this.prevTrackState.get(track.trackId);
      if (!prev) {
        if (!this.pinnedCardId && meta.kind !== "soul") {
          this.featuredCard = meta;
        }
        if (meta.kind === "pal" && zone === "base") {
          this.pushEvent({
            tSec,
            side,
            kind: "pal_deployed",
            trackId: track.trackId,
            cardId: resolvedCardId,
            cardName: meta.name,
            summary: `${side.toUpperCase()} deployed ${meta.name}`,
          });
        } else if (meta.kind === "structure" && zone === "base") {
          this.pushEvent({
            tSec,
            side,
            kind: "structure_built",
            trackId: track.trackId,
            cardId: resolvedCardId,
            cardName: meta.name,
            summary: `${side.toUpperCase()} built ${meta.name}`,
          });
        } else if (meta.kind === "gear" && zone === "base") {
          this.pushEvent({
            tSec,
            side,
            kind: "gear_played",
            trackId: track.trackId,
            cardId: resolvedCardId,
            cardName: meta.name,
            summary: `${side.toUpperCase()} equipped ${meta.name}`,
          });
        } else if (meta.kind === "event") {
          this.pushEvent({
            tSec,
            side,
            kind: "event_cast",
            trackId: track.trackId,
            cardId: resolvedCardId,
            cardName: meta.name,
            summary: `${side.toUpperCase()} played ${meta.name}`,
          });
        }
      } else if (prev.orientation !== orientation && meta.kind !== "soul") {
        this.pushEvent({
          tSec,
          side,
          kind: orientation === "rest" ? "card_rested" : "card_stood",
          trackId: track.trackId,
          cardId: resolvedCardId,
          cardName: meta.name,
          summary: `${side.toUpperCase()} ${orientation === "rest" ? "rested" : "stood"} ${meta.name}`,
        });
      }

      this.prevTrackState.set(track.trackId, {
        side,
        zone,
        cardId: resolvedCardId,
        name: meta.name,
        kind: meta.kind,
        orientation,
      });
    }

    // Detect cards leaving the board (moved to graveyard/hand/removed).
    for (const [trackId, prev] of Array.from(this.prevTrackState.entries())) {
      if (!liveTrackIds.has(trackId)) {
        this.prevTrackState.delete(trackId);
        if (prev.kind !== "soul" && prev.zone === "base") {
          this.pushEvent({
            tSec,
            side: prev.side,
            kind: "card_left_board",
            trackId,
            cardId: prev.cardId,
            cardName: prev.name,
            summary: `${prev.side.toUpperCase()} ${prev.name} left Base`,
          });
        }
      }
    }

    // Link Pals spatially assigned to a landscape Structure on the same player's side.
    const structuresBySide: Record<PalworldPlayerSide, Array<Omit<TrackedPalworldCard, "assignedStructureTrackId">>> = {
      p1: rawTracked.filter((c) => c.side === "p1" && c.kind === "structure" && c.zone === "base"),
      p2: rawTracked.filter((c) => c.side === "p2" && c.kind === "structure" && c.zone === "base"),
    };

    const enriched: TrackedPalworldCard[] = rawTracked.map((card) => {
      let assignedStructureTrackId: string | null = null;
      if (card.kind === "pal" && card.zone === "base") {
        let bestDist = ASSIGN_PROXIMITY_NORM;
        for (const st of structuresBySide[card.side]) {
          const dx = card.normalizedCenter.nx - st.normalizedCenter.nx;
          const dy = card.normalizedCenter.ny - st.normalizedCenter.ny;
          const dist = Math.hypot(dx, dy);
          if (dist < bestDist) {
            bestDist = dist;
            assignedStructureTrackId = st.trackId;
          }
        }
      }
      return { ...card, assignedStructureTrackId };
    });

    const buildSide = (side: PalworldPlayerSide, label: string): PlayerBoardSnapshot => {
      const mine = enriched.filter((c) => c.side === side);
      const pals = mine.filter((c) => c.kind === "pal" && c.zone === "base");
      const structures = mine.filter((c) => c.kind === "structure" && c.zone === "base");
      const gears = mine.filter((c) => c.kind === "gear" && c.zone === "base");
      const eventsActive = mine.filter((c) => c.kind === "event" && c.zone !== "graveyard");
      const soulTracks = mine.filter((c) => c.kind === "soul" || c.zone === "soul-area");
      const standingSouls = soulTracks.filter((c) => c.orientation === "stand").length;
      const restedSouls = soulTracks.length - standingSouls;

      const prevSouls = this.prevSoulCounts[side];
      if (
        prevSouls.total !== soulTracks.length ||
        prevSouls.standing !== standingSouls ||
        prevSouls.rested !== restedSouls
      ) {
        this.prevSoulCounts[side] = { total: soulTracks.length, standing: standingSouls, rested: restedSouls };
        this.pushEvent({
          tSec,
          side,
          kind: "soul_economy_changed",
          trackId: null,
          cardId: null,
          cardName: "Soul",
          summary: `${side.toUpperCase()} Souls: ${standingSouls} ready / ${restedSouls} rested (${soulTracks.length} total)`,
        });
      }

      const graveCards = mine.filter((c) => c.zone === "graveyard");
      const graveyardTop = graveCards[graveCards.length - 1] ?? null;

      let totalPower = 0;
      let totalStrike = 0;
      let standingStrike = 0;
      for (const pal of pals) {
        const pwr = pal.meta?.power ?? 0;
        const str = pal.meta?.strike ?? 0;
        totalPower += pwr;
        totalStrike += str;
        if (pal.orientation === "stand") standingStrike += str;
      }

      // Track simultaneous distinct trackIds per cardId across all on-table zones (including graveyard top)
      // and retain the running maximum copy count seen across the match (minimum 1 once seen).
      const activeTrackIdsByCard = new Map<string, Set<string>>();
      for (const card of mine) {
        let trackIds = activeTrackIdsByCard.get(card.cardId);
        if (!trackIds) {
          trackIds = new Set<string>();
          activeTrackIdsByCard.set(card.cardId, trackIds);
        }
        trackIds.add(card.trackId);
      }
      const maxCopies = this.maxCopiesBySide[side];
      for (const [cardId, trackIds] of activeTrackIdsByCard.entries()) {
        const prevCount = maxCopies.get(cardId) ?? 0;
        const count = Math.max(1, trackIds.size);
        if (count > prevCount) {
          maxCopies.set(cardId, count);
        }
      }

      const mainEntries: InferredDeckEntry[] = [];
      const soulEntries: InferredDeckEntry[] = [];
      const sortedCards = [...maxCopies.entries()].sort(([a], [b]) => {
        const ua = a.toUpperCase();
        const ub = b.toUpperCase();
        return ua < ub ? -1 : ua > ub ? 1 : 0;
      });
      for (const [cardId, count] of sortedCards) {
        const meta = this.catalogMeta.get(cardId) ?? this.seenMetaBySide[side].get(cardId) ?? defaultMetaFor(cardId, null);
        const entry: InferredDeckEntry = {
          cardId,
          name: meta.name,
          kind: meta.kind,
          count,
          palworldCenterUrl: meta.palworldCenterUrl ?? null,
        };
        if (meta.kind === "soul") {
          soulEntries.push(entry);
        } else {
          mainEntries.push(entry);
        }
      }

      const mainIds: string[] = [];
      let totalMainCopies = 0;
      for (const entry of mainEntries) {
        totalMainCopies += entry.count;
        for (let i = 0; i < entry.count; i += 1) mainIds.push(entry.cardId);
      }
      const soulIds: string[] = [];
      let totalSoulCopies = 0;
      for (const entry of soulEntries) {
        totalSoulCopies += entry.count;
        for (let i = 0; i < entry.count; i += 1) soulIds.push(entry.cardId);
      }

      const hasAnyCards = totalMainCopies + totalSoulCopies > 0;
      const deckMeta = { name: `${label} (Live)`, region: "en" };
      const inferredDeck: PlayerInferredDeck = {
        main: mainEntries,
        soul: soulEntries,
        totalMainCopies,
        totalSoulCopies,
        pwcCode: hasAnyCards ? encodePwcDeckCode(mainIds, soulIds, deckMeta) : null,
        palworldCenterImportUrl: hasAnyCards ? buildPalworldCenterImportUrl(mainIds, soulIds, deckMeta) : null,
        textList: formatPalworldDeckTextList(mainEntries, soulEntries),
      };

      const seenCardIds = Array.from(this.seenBySide[side]);
      let luckyCardsSeen = 0;
      for (const cid of seenCardIds) {
        if (this.catalogMeta.get(cid)?.lucky) luckyCardsSeen += 1;
      }

      return {
        side,
        label,
        deckRemaining: this.deckRemaining[side],
        pals,
        structures,
        gears,
        eventsActive,
        souls: {
          total: soulTracks.length,
          standing: standingSouls,
          rested: restedSouls,
          tracks: soulTracks,
        },
        graveyardTop,
        graveyardSeen: [...this.graveyardBySide[side]],
        totalPower,
        standingStrike,
        totalStrike,
        palLimitUsed: Math.min(MAX_PALS_IN_BASE, pals.length),
        seenCardIds,
        luckyCardsSeen,
        inferredDeck,
      };
    };

    return {
      tSec,
      frameIndex: this.frameIndex,
      timeOfDay: this.timeOfDay,
      turnNumber: this.turnNumber,
      activePlayer: this.activePlayer,
      p1: buildSide("p1", this.p1Label),
      p2: buildSide("p2", this.p2Label),
      featuredCard: this.featuredCard,
      recentEvents: [...this.events],
    };
  }

  updateFromBoardStep(tSec: number, step: BoardStepResult, frameWidth: number, frameHeight: number): PalworldMatchSnapshot {
    return this.updateFromTracks(tSec, step.tracks, frameWidth, frameHeight);
  }
}

export interface PalworldLiveConfig {
  readonly releaseUrl: string;
  readonly spatialUrl?: string;
  readonly catalogUrl?: string;
  readonly wasmPaths?: LoadOptions["wasmPaths"];
  readonly layout?: PalworldZoneLayout;
  readonly decklistCardIds?: readonly string[];
  readonly p1Label?: string;
  readonly p2Label?: string;
  readonly boardGraph?: BoardGraphConfig;
  readonly onAppearance?: (event: AppearanceEvent) => void;
}

export interface PalworldLiveHandle {
  readonly loaded: LoadedRelease;
  readonly graph: BoardGraph;
  readonly scanner: CardAppearanceScanner;
  readonly tracker: PalworldMatchTracker;
  readonly catalogMeta: ReadonlyMap<string, PalworldCatalogCardMeta>;
  pushFrame(frame: Frame, tSec: number): Promise<{
    readonly snapshot: PalworldMatchSnapshot;
    readonly evidence: FrameEvidenceV1;
  }>;
  pushVideo(
    video: HTMLVideoElement,
    canvas: HTMLCanvasElement,
    ctx: CanvasRenderingContext2D,
    tSec: number,
  ): Promise<{ readonly snapshot: PalworldMatchSnapshot; readonly evidence: FrameEvidenceV1 } | null>;
  setDecklist(cardIds: readonly string[]): void;
  dispose(): Promise<void>;
}

/**
 * Create a full live Palworld broadcast/match tracker combining `@tabletopcv/core`
 * (`loadRelease`, `loadSpatial`, `CardAppearanceScanner`) + `BoardGraph` with Palworld zone priors.
 */
export async function createPalworldLiveTracker(config: PalworldLiveConfig): Promise<PalworldLiveHandle> {
  const loaded = await loadRelease(config.releaseUrl, {
    ...(config.wasmPaths !== undefined ? { wasmPaths: config.wasmPaths } : {}),
  });

  if (config.spatialUrl) {
    const { stage } = await loadSpatial(loaded, config.spatialUrl);
    loaded.pipeline.setSpatial(stage);
  }

  let catalogMeta = new Map<string, PalworldCatalogCardMeta>();
  const resolvedReleaseBase =
    typeof globalThis.location?.href === "string"
      ? new URL(config.releaseUrl, globalThis.location.href)
      : new URL(config.releaseUrl);
  const catalogFetchUrl = config.catalogUrl ?? new URL(loaded.release.catalog.path, resolvedReleaseBase).href;
  try {
    const resp = await fetch(catalogFetchUrl);
    if (resp.ok) {
      const raw: unknown = await resp.json();
      catalogMeta = extractPalworldCatalogMeta(raw);
    }
  } catch {
    // fallback cleanly to card names from release if catalog fetch is skipped
  }

  const layout = config.layout ?? DEFAULT_PALWORLD_LAYOUT;
  const zonePriors = buildPalworldZonePriors(catalogMeta.values(), layout);

  const graph = new BoardGraph({
    ...config.boardGraph,
    zonePriors,
    ...(config.decklistCardIds && config.decklistCardIds.length > 0
      ? { decklistIdentities: config.decklistCardIds }
      : {}),
  });

  const scanner = new CardAppearanceScanner(loaded.pipeline, {
    ...(config.decklistCardIds && config.decklistCardIds.length > 0
      ? { allowlist: config.decklistCardIds, allowlistMode: "boost", allowlistBoost: 0.06, expandIdentityGroups: true }
      : {}),
    topK: 3,
    excludeRects: layout.excludeRects,
    confirmFrames: 2,
    confirmWindowSec: 3.0,
    disappearAfterSec: 4.0,
    ...(config.onAppearance ? { onEvent: config.onAppearance } : {}),
  });

  const tracker = new PalworldMatchTracker({
    catalogMeta,
    layout,
    ...(config.p1Label !== undefined ? { p1Label: config.p1Label } : {}),
    ...(config.p2Label !== undefined ? { p2Label: config.p2Label } : {}),
  });

  let activeDecklist = config.decklistCardIds ? [...config.decklistCardIds] : [];

  const pushFrame = async (frame: Frame, tSec: number) => {
    const analysis = await analyzeFrame(loaded, frame, tSec, {
      topK: 5,
      tracks: false,
      ...(activeDecklist.length > 0
        ? { allowlist: activeDecklist, allowlistMode: "boost", allowlistBoost: 0.06, expandIdentityGroups: true }
        : {}),
    });
    const observations = observationsFromAnalysis(analysis);
    const step = graph.step(tSec, observations, frame, { frameSize: [frame.width, frame.height] });
    const snapshot = tracker.updateFromBoardStep(tSec, step, frame.width, frame.height);
    const evidence = toFrameEvidence(analysis, tSec, step);
    return { snapshot, evidence };
  };

  return {
    loaded,
    graph,
    scanner,
    tracker,
    catalogMeta,
    pushFrame,
    async pushVideo(video, canvas, ctx, tSec) {
      if (video.videoWidth === 0 || video.videoHeight === 0) return null;
      const size = analysisSize(video.videoWidth, video.videoHeight, loaded.release.runtime.analysisWidth);
      if (canvas.width !== size.width || canvas.height !== size.height) {
        canvas.width = size.width;
        canvas.height = size.height;
      }
      ctx.drawImage(video, 0, 0, size.width, size.height);
      const frame = ctx.getImageData(0, 0, size.width, size.height);
      return pushFrame(frame, tSec);
    },
    setDecklist(cardIds) {
      activeDecklist = [...cardIds];
      graph.setDecklistPrior(cardIds.length > 0 ? cardIds : null);
      scanner.setAllowlist(
        cardIds.length > 0
          ? { allowlist: cardIds, allowlistMode: "boost", allowlistBoost: 0.06, expandIdentityGroups: true }
          : {},
      );
    },
    async dispose() {
      await loaded.dispose();
    },
  };
}
