// SPDX-License-Identifier: Apache-2.0
// Shared constants and pinned model asset metadata for TabletopCV Chrome Extension.

import { PACK_LIMITS, UNIVERSAL_MODEL_PROFILE } from "@tabletopcv/pack";

export const EXT_TAG = "tabletopcv";
export const EXT_NAME = "TabletopCV";

/** Built-in read-only Toy Game pack storage id (never collides with `url:<sha256>` or `local:<uuid>`). */
export const BUILTIN_TOY_PACK_KEY: string = "builtin:" + "toy-game";

/** Strictly pinned externally_connectable origins for 1-click pack install handoff. */
export const EXTERNAL_CONNECTABLE_ORIGIN = "https://tabletop.cv";
export const ALLOWED_EXTERNAL_ORIGINS: ReadonlySet<string> = new Set([
  "https://tabletop.cv",
  "https://palworldcenter.com",
  "https://www.palworldcenter.com",
]);

/** Official hosted Palworld TCG (EN+JP) Game Pack manifest URL (fetched via HTTPS CORS `*`). */
export const PALWORLD_HOSTED_PACK_URL = "https://palworldcenter.com/packs/palworld/tabletopcv-pack.json";

/** PalworldCenter Boardcast match replay viewer shortcut URL. */
export const PALWORLD_BOARDCAST_URL = "https://palworldcenter.com/play/boardcast";

/** Pack ID prefix identifying an installed Palworld TCG pack. */
export const PALWORLD_PACK_ID_PREFIX = "palworld-";

/** Return true if a pack entry identifies a Palworld TCG pack. */
export function isPalworldPack(pack: { readonly packId?: string; readonly displayName?: string }): boolean {
  const packId = pack.packId?.trim().toLowerCase();
  if (packId !== undefined && packId.length > 0) {
    return packId.startsWith(PALWORLD_PACK_ID_PREFIX);
  }
  return pack.displayName?.toLowerCase().includes("palworld") ?? false;
}

/** Return true when at least one enabled pack is a Palworld TCG pack. */
export function hasEnabledPalworldPack<
  T extends { readonly enabled: boolean; readonly packId?: string; readonly displayName?: string },
>(packs: readonly T[]): boolean {
  return packs.some((p) => p.enabled && isPalworldPack(p));
}

/** Model profile supported by bundled universal v0.20.0 weights. */
export const SUPPORTED_MODEL_PROFILE = UNIVERSAL_MODEL_PROFILE;

/** Hard watchdog timeout (ms) before terminating an isolated untrusted-pack parse worker. */
export const PARSE_WORKER_TIMEOUT_MS = 15_000;

/** Defensive Mode A pre-allocation ceilings applied inside the isolated parse worker. */
export const MODE_A_PARSE_CEILINGS = Object.freeze({
  manifestBytes: PACK_LIMITS.manifestBytes,
  catalogBytes: PACK_LIMITS.catalogBytes,
  bankBytes: PACK_LIMITS.bankBytes,
  spatialBytes: PACK_LIMITS.spatialBytes,
  maxBankHeaderBytes: 8 * 1024 * 1024,
  maxBankDim: 2048,
  maxBankEntries: 50_000,
  maxSpatialHeaderBytes: 8 * 1024 * 1024,
  maxSpatialCards: 50_000,
  maxSpatialStride: 512 * 1024,
  maxLocalFolderTotalBytes: PACK_LIMITS.manifestBytes + PACK_LIMITS.catalogBytes + PACK_LIMITS.bankBytes + PACK_LIMITS.spatialBytes,
});

/** Storage keys in extension local storage (settings & preferences only; pack blobs live in IndexedDB). */
export const STORAGE_KEYS = Object.freeze({
  enabled: "enabled",
  keepCard: "keepCard",
  showCardArt: "tabletopcv.showCardArt.v1",
  autoMatchYouTube: "tabletopcv.autoMatchYouTube.v1",
  recentCards: "tabletopcv.recentCards.v1",
  channelPrefs: "tabletopcv.channelPrefs.v1",
  packRevision: "tabletopcv.packRevision.v1",
});

/** Pinned universal v0.20.0 ONNX weights (mirrors cardvision/release_assets.py). */
export const PINNED_WEIGHTS = Object.freeze({
  recognizer: Object.freeze({
    name: "universal_dinov2_s_spatial.onnx",
    bytes: 22331558,
    sha256: "bd3415e78207d38d8144239aa5b9eb445e1c5d124a600b6f62618d4540ed2e06",
  }),
  detectorS: Object.freeze({
    name: "yolox_s_quad_v3_960x544-int8w.onnx",
    bytes: 9117668,
    sha256: "ff70a77cf4422baf2eff77f7d927f8315b116185003079d4ed58286451c32f03",
  }),
  detectorNano: Object.freeze({
    name: "yolox_nano_quad_v3_640x384-fp16w.onnx",
    bytes: 1927509,
    sha256: "6964140bbabac250b97b87d1cd62c488749675505de6a0f70bc63bac09b797ae",
  }),
});
