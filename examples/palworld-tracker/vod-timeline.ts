// SPDX-License-Identifier: Apache-2.0
// Offline Palworld Official Card Game VOD Match Timeline extractor.
// Uses `@tabletopcv/core` + `BoardGraph` bidirectional occlusion backfill to reconstruct
// accurate Palworld board timelines, Soul economy history, and play-by-play events.

import {
  analyzeFrame,
  FRAME_EVIDENCE_SCHEMA_VERSION,
  loadRelease,
  loadSpatial,
  toFrameEvidence,
  type Frame,
  type FrameEvidenceV1,
  type LoadOptions,
} from "@tabletopcv/core";
import {
  BoardGraph,
  observationsFromAnalysis,
  trackSnapshotToJson,
  type BoardGraphConfig,
} from "@tabletopcv/core/experimental";

import {
  buildBoardcastFromSnapshots,
  type BuildBoardcastOptions,
  type PalworldBoardcastV1,
} from "./boardcast.js";
import type { PlayerInferredDeck } from "./deck-export.js";
import {
  PalworldMatchTracker,
  type PalworldMatchEvent,
  type PalworldMatchSnapshot,
} from "./match-tracker.js";
import {
  buildPalworldZonePriors,
  DEFAULT_PALWORLD_LAYOUT,
  extractPalworldCatalogMeta,
  type PalworldCatalogCardMeta,
  type PalworldZoneLayout,
} from "./zones.js";

export interface TimestampedFrame {
  readonly frame: Frame;
  readonly tSec: number;
}

export interface PalworldVodConfig {
  readonly releaseUrl: string;
  readonly spatialUrl?: string;
  readonly catalogUrl?: string;
  readonly wasmPaths?: LoadOptions["wasmPaths"];
  readonly layout?: PalworldZoneLayout;
  readonly decklistCardIds?: readonly string[];
  readonly p1Label?: string;
  readonly p2Label?: string;
  readonly boardGraph?: Omit<BoardGraphConfig, "recordHistory">;
  readonly boardcast?: Omit<BuildBoardcastOptions, "catalogMeta" | "p1Label" | "p2Label">;
}

export interface PalworldVodTimelineJson {
  readonly schemaVersion: typeof FRAME_EVIDENCE_SCHEMA_VERSION;
  readonly game: string;
  readonly releaseId: string;
  readonly frames: readonly FrameEvidenceV1[];
  readonly consolidatedTracks: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  readonly playByPlay: readonly PalworldMatchEvent[];
  readonly finalBoard: PalworldMatchSnapshot | null;
  readonly inferredDecks: {
    readonly p1: PlayerInferredDeck;
    readonly p2: PlayerInferredDeck;
  } | null;
  readonly boardcast?: PalworldBoardcastV1;
}

export async function extractPalworldVodTimeline(
  frames: AsyncIterable<TimestampedFrame> | Iterable<TimestampedFrame>,
  config: PalworldVodConfig,
): Promise<PalworldVodTimelineJson> {
  const loaded = await loadRelease(config.releaseUrl, {
    ...(config.wasmPaths !== undefined ? { wasmPaths: config.wasmPaths } : {}),
  });

  try {
    if (config.spatialUrl) {
      const { stage } = await loadSpatial(loaded, config.spatialUrl);
      loaded.pipeline.setSpatial(stage);
    }

    let catalogMeta = new Map<string, PalworldCatalogCardMeta>();
    const resolvedReleaseBase =
      typeof globalThis.location?.href === "string"
        ? new URL(config.releaseUrl, globalThis.location.href)
        : new URL(config.releaseUrl);
    const catalogUrl = config.catalogUrl ?? new URL(loaded.release.catalog.path, resolvedReleaseBase).href;
    try {
      const resp = await fetch(catalogUrl);
      if (resp.ok) {
        const raw: unknown = await resp.json();
        catalogMeta = extractPalworldCatalogMeta(raw);
      }
    } catch {
      // keep empty fallback map if catalog isn't fetchable separately
    }

    const layout = config.layout ?? DEFAULT_PALWORLD_LAYOUT;
    const zonePriors = buildPalworldZonePriors(catalogMeta.values(), layout);
    const graph = new BoardGraph({
      ...config.boardGraph,
      zonePriors,
      ...(config.decklistCardIds && config.decklistCardIds.length > 0
        ? { decklistIdentities: config.decklistCardIds }
        : {}),
      recordHistory: true,
    });

    const evidence: FrameEvidenceV1[] = [];
    const frameDims: Array<{ tSec: number; w: number; h: number }> = [];

    for await (const { frame, tSec } of frames) {
      const analysis = await analyzeFrame(loaded, frame, tSec, {
        topK: 5,
        tracks: false,
        ...(config.decklistCardIds && config.decklistCardIds.length > 0
          ? { allowlist: config.decklistCardIds, allowlistMode: "boost", allowlistBoost: 0.06, expandIdentityGroups: true }
          : {}),
      });
      const observations = observationsFromAnalysis(analysis);
      const step = graph.step(tSec, observations, frame, { frameSize: [frame.width, frame.height] });
      evidence.push(toFrameEvidence(analysis, tSec, step));
      frameDims.push({ tSec, w: frame.width, h: frame.height });
    }

    // Bidirectionally backfill card identities across earlier occluded/blurry frames.
    const consolidated = graph.consolidateBidirectional();
    const consolidatedTracks: Record<string, Record<string, unknown>[]> = {};
    const replayTracker = new PalworldMatchTracker({
      catalogMeta,
      layout,
      ...(config.p1Label !== undefined ? { p1Label: config.p1Label } : {}),
      ...(config.p2Label !== undefined ? { p2Label: config.p2Label } : {}),
      maxEventHistory: 2000,
    });

    const snapshots: PalworldMatchSnapshot[] = [];
    let finalBoard: PalworldMatchSnapshot | null = null;
    for (let idx = 0; idx < frameDims.length; idx += 1) {
      const snaps = consolidated.get(idx) ?? [];
      consolidatedTracks[String(idx)] = snaps.map((s) => trackSnapshotToJson(s));
      const dim = frameDims[idx]!;
      finalBoard = replayTracker.updateFromTracks(dim.tSec, snaps, dim.w, dim.h);
      snapshots.push(finalBoard);
    }

    const boardcast = buildBoardcastFromSnapshots(snapshots, {
      ...config.boardcast,
      catalogMeta,
      ...(config.p1Label !== undefined ? { p1Label: config.p1Label } : {}),
      ...(config.p2Label !== undefined ? { p2Label: config.p2Label } : {}),
    });

    return {
      schemaVersion: FRAME_EVIDENCE_SCHEMA_VERSION,
      game: loaded.release.game,
      releaseId: loaded.release.id,
      frames: evidence,
      consolidatedTracks,
      playByPlay: finalBoard ? finalBoard.recentEvents : [],
      finalBoard,
      inferredDecks: finalBoard
        ? { p1: finalBoard.p1.inferredDeck, p2: finalBoard.p2.inferredDeck }
        : null,
      boardcast,
    };
  } finally {
    await loaded.dispose();
  }
}

/**
 * Convenience wrapper over `extractPalworldVodTimeline` that returns the segmented
 * `PalworldBoardcastV1` replay JSON directly.
 */
export async function extractPalworldBoardcastVod(
  frames: AsyncIterable<TimestampedFrame> | Iterable<TimestampedFrame>,
  config: PalworldVodConfig,
): Promise<PalworldBoardcastV1> {
  const timeline = await extractPalworldVodTimeline(frames, config);
  if (timeline.boardcast) return timeline.boardcast;
  return buildBoardcastFromSnapshots([]);
}
