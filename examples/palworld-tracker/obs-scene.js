// SPDX-License-Identifier: Apache-2.0
// OBS Studio Scene Collection (.json) generator for the Palworld TCG Boardcast overlay.
// Shared ESM module used by both Node (`serve.mjs`) and the browser Caster Deck (`caster.js`).
// Compatible with OBS Studio 28-31+ (`Scene Collection -> Import`).

export const OBS_SCENE_COLLECTION_FILENAME = "PalworldTCG-OBS-Scenes.json";
export const OBS_TRANSPARENT_CSS =
  "body { background-color: rgba(0, 0, 0, 0); margin: 0px auto; overflow: hidden; }";

const OBS_PREV_VER = 503316480;

function normalizeOrigin(raw, fallback) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value) return fallback;
  return value.replace(/\/+$/, "");
}

function normalizeDimension(value, fallback) {
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(320, Math.min(7680, Math.round(parsed)));
}

function sanitizeAsciiName(name, fallback) {
  const raw = typeof name === "string" && name.trim() ? name.trim() : fallback;
  return raw.replace(/[\u2013\u2014]/g, "-");
}

/** Deterministic RFC-4122-shaped UUID from a source/scene name (no Node crypto dependency). */
function deterministicUuid(seed) {
  const text = String(seed);
  const words = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    for (let w = 0; w < 4; w += 1) {
      words[w] = Math.imul(words[w] ^ (ch + w * 31 + i * 17), 0x01000193) >>> 0;
    }
  }
  const bytes = new Uint8Array(16);
  for (let w = 0; w < 4; w += 1) {
    const v = words[w];
    bytes[w * 4] = (v >>> 24) & 0xff;
    bytes[w * 4 + 1] = (v >>> 16) & 0xff;
    bytes[w * 4 + 2] = (v >>> 8) & 0xff;
    bytes[w * 4 + 3] = v & 0xff;
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function createBrowserSource({ name, url, width, height, fps = 30 }) {
  const uuid = deterministicUuid(`source:${name}`);
  return {
    prev_ver: OBS_PREV_VER,
    name,
    uuid,
    id: "browser_source",
    versioned_id: "browser_source",
    settings: {
      url,
      width,
      height,
      fps,
      fps_custom: true,
      css: OBS_TRANSPARENT_CSS,
      shutdown: false,
      restart_when_active: false,
      reroute_audio: false,
    },
    mixers: 0,
    sync: 0,
    flags: 0,
    volume: 1.0,
    balance: 0.5,
    enabled: true,
    muted: false,
    "push-to-mute": false,
    "push-to-mute-delay": 0,
    "push-to-talk": false,
    "push-to-talk-delay": 0,
    hotkeys: {},
    deinterlace_mode: 0,
    deinterlace_field_order: 0,
    filters: [],
  };
}

function createSceneItem({ id, source, visible = true }) {
  return {
    name: source.name,
    source_uuid: source.uuid,
    visible,
    locked: false,
    rot: 0.0,
    scale_ref: {
      x: source.settings.width,
      y: source.settings.height,
    },
    align: 5,
    bounds_type: 0,
    bounds_align: 0,
    bounds_crop: false,
    crop_left: 0,
    crop_top: 0,
    crop_right: 0,
    crop_bottom: 0,
    id,
    group_item_backup: false,
    pos: {
      x: 0.0,
      y: 0.0,
    },
    pos_rel: {
      x: 0.0,
      y: 0.0,
    },
    scale: {
      x: 1.0,
      y: 1.0,
    },
    scale_rel: {
      x: 1.0,
      y: 1.0,
    },
    bounds: {
      x: 0.0,
      y: 0.0,
    },
    bounds_rel: {
      x: 0.0,
      y: 0.0,
    },
    scale_filter: "disable",
    blend_method: "default",
    blend_type: "normal",
    show_transition: {
      duration: 0,
    },
    hide_transition: {
      duration: 0,
    },
    private_settings: {},
  };
}

function createSceneSource({ name, items }) {
  return {
    prev_ver: OBS_PREV_VER,
    name,
    uuid: deterministicUuid(`scene:${name}`),
    id: "scene",
    versioned_id: "scene",
    settings: {
      id_counter: items.length,
      custom_size: false,
      items,
    },
    mixers: 0,
    sync: 0,
    flags: 0,
    volume: 1.0,
    balance: 0.5,
    enabled: true,
    muted: false,
    "push-to-mute": false,
    "push-to-mute-delay": 0,
    "push-to-talk": false,
    "push-to-talk-delay": 0,
    hotkeys: {
      "OBSBasic.SelectScene": [],
    },
    deinterlace_mode: 0,
    deinterlace_field_order: 0,
    filters: [],
  };
}

/**
 * Build a valid OBS Studio Scene Collection JSON object (`Scene Collection -> Import`).
 *
 * @param {object} [options]
 * @param {string} [options.origin] Local TabletopCV server origin (e.g. `http://127.0.0.1:8766`).
 * @param {number} [options.width] Canvas width in pixels (default `1920`).
 * @param {number} [options.height] Canvas height in pixels (default `1080`).
 * @param {string} [options.collectionName] Scene collection name in OBS.
 * @param {string} [options.hostedOrigin] Hosted overlay origin (default `https://palworldcenter.com`).
 * @param {string | null} [options.obsTextDir] Optional local OBS text output directory (reserved for local tooling).
 */
export function buildObsSceneCollection({
  origin = "http://127.0.0.1:8766",
  width = 1920,
  height = 1080,
  collectionName = "Palworld TCG Boardcast",
  hostedOrigin = "https://palworldcenter.com",
  obsTextDir = null,
} = {}) {
  const cleanOrigin = normalizeOrigin(origin, "http://127.0.0.1:8766");
  const cleanHosted = normalizeOrigin(hostedOrigin, "https://palworldcenter.com");
  const w = normalizeDimension(width, 1920);
  const h = normalizeDimension(height, 1080);
  const cleanCollectionName = sanitizeAsciiName(collectionName, "Palworld TCG Boardcast");
  void obsTextDir;

  const scene1Name = "Palworld TCG - Live Tabletop (Corner)";
  const scene2Name = "Palworld TCG - Lower Third";
  const scene3Name = "Palworld TCG - Hosted Overlay Relay";

  const cornerOverlaySource = createBrowserSource({
    name: "Palworld TCG - Overlay (Corner)",
    url: `${cleanOrigin}/obs?layout=corner&bg=transparent&showBoard=1&calloutSec=7`,
    width: w,
    height: h,
    fps: 30,
  });

  const liveCvBoxesSource = createBrowserSource({
    name: "Palworld TCG - Live CV Boxes",
    url: `${cleanOrigin}/?transparent=1`,
    width: w,
    height: h,
    fps: 30,
  });

  const lowerThirdSource = createBrowserSource({
    name: "Palworld TCG - Overlay (Lower Third)",
    url: `${cleanOrigin}/obs?layout=lower-third&bg=transparent&showBoard=1&calloutSec=7`,
    width: w,
    height: h,
    fps: 30,
  });

  const encodedRelay = encodeURIComponent(`${cleanOrigin}/api/obs-state`);
  const hostedRelaySource = createBrowserSource({
    name: "Palworld TCG - Hosted Relay Overlay",
    url: `${cleanHosted}/play/boardcast/overlay?relay=${encodedRelay}&layout=corner&bg=transparent&callout=1&board=1`,
    width: w,
    height: h,
    fps: 30,
  });

  const scene1 = createSceneSource({
    name: scene1Name,
    items: [
      createSceneItem({ id: 1, source: liveCvBoxesSource, visible: false }),
      createSceneItem({ id: 2, source: cornerOverlaySource, visible: true }),
    ],
  });

  const scene2 = createSceneSource({
    name: scene2Name,
    items: [
      createSceneItem({ id: 1, source: lowerThirdSource, visible: true }),
    ],
  });

  const scene3 = createSceneSource({
    name: scene3Name,
    items: [
      createSceneItem({ id: 1, source: hostedRelaySource, visible: true }),
    ],
  });

  return {
    current_scene: scene1Name,
    current_program_scene: scene1Name,
    name: cleanCollectionName,
    scene_order: [
      { name: scene1Name },
      { name: scene2Name },
      { name: scene3Name },
    ],
    modules: {
      "scripts-tool": [],
      "output-timer": {
        streamTimerHours: 0,
        streamTimerMinutes: 0,
        streamTimerSeconds: 30,
        recordTimerHours: 0,
        recordTimerMinutes: 0,
        recordTimerSeconds: 30,
        autoStartStreamTimer: false,
        autoStartRecordTimer: false,
        pauseRecordTimer: true,
      },
      "auto-scene-switcher": {
        interval: 300,
        non_matching_scene: "",
        switch_if_not_matching: false,
        active: false,
        switches: [],
      },
    },
    sources: [
      cornerOverlaySource,
      liveCvBoxesSource,
      lowerThirdSource,
      hostedRelaySource,
      scene1,
      scene2,
      scene3,
    ],
  };
}
