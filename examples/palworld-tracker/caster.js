// SPDX-License-Identifier: Apache-2.0
// Palworld TCG Caster Control Deck + In-Browser 4-Corner Playmat Calibration (`caster.html`).
// Publishes real-time Card Spotlight & Scoreboard updates via BOTH:
//   1. `BroadcastChannel("tabletopcv-obs-overlay")`
//   2. `POST /api/obs-state` (relayed over SSE to OBS Browser Sources)
// Includes real 2D homography calibration with live perspective-warped preview,
// `localStorage("tabletopcv:playmat-calibration")` persistence, and one-click
// `PalworldBoardcastV1` JSON export.
// Uses pure `document.createElement` + `textContent` (zero `innerHTML`).

import { buildObsSceneCollection, OBS_SCENE_COLLECTION_FILENAME } from "./obs-scene.js";
import { ObsWebSocketClient } from "./obs-ws.js";

const OBS_CHANNEL_NAME = "tabletopcv-obs-overlay";
const CALIBRATION_STORAGE_KEY = "tabletopcv:playmat-calibration";
const OBS_WS_PREFS_STORAGE_KEY = "tabletopcv:obs-ws-prefs";
const HOSTED_OVERLAY_BASE = "https://palworldcenter.com/play/boardcast/overlay";
const PALWORLD_CENTER_BASE = "https://palworldcenter.com";
const FORK_CODE_PREFIX = "PWCF.";

const CASTER_CLIENT_ID = `caster-${Math.random().toString(36).slice(2, 10)}`;

const DEFAULT_CORNERS = [
  [0.11, 0.08], // TL
  [0.89, 0.08], // TR
  [0.95, 0.92], // BR
  [0.05, 0.92], // BL
];

const CORNER_LABELS = ["TL", "TR", "BR", "BL"];

// Normalized [x0, y0, x1, y1] zone rectangles matching `zones.ts` and `cardvision/palworld/boardcast.py`.
const ZONE_GUIDES = {
  vertical: [
    { side: "p2", kind: "soul", label: "P2 Soul", rect: [0.20, 0.02, 0.80, 0.22] },
    { side: "p2", kind: "base", label: "P2 Base", rect: [0.20, 0.23, 0.80, 0.50] },
    { side: "p2", kind: "grave", label: "P2 Grave", rect: [0.02, 0.26, 0.19, 0.50] },
    { side: "p2", kind: "life", label: "P2 Life", rect: [0.82, 0.10, 0.98, 0.50] },
    { side: "p1", kind: "base", label: "P1 Base", rect: [0.20, 0.50, 0.80, 0.77] },
    { side: "p1", kind: "soul", label: "P1 Soul", rect: [0.20, 0.78, 0.80, 0.98] },
    { side: "p1", kind: "grave", label: "P1 Grave", rect: [0.81, 0.50, 0.98, 0.74] },
    { side: "p1", kind: "life", label: "P1 Life", rect: [0.02, 0.50, 0.18, 0.90] },
  ],
  horizontal: [
    { side: "p1", kind: "life", label: "P1 Life", rect: [0.02, 0.02, 0.44, 0.24] },
    { side: "p1", kind: "soul", label: "P1 Soul", rect: [0.02, 0.26, 0.18, 0.66] },
    { side: "p1", kind: "grave", label: "P1 Grave", rect: [0.02, 0.68, 0.28, 0.98] },
    { side: "p1", kind: "base", label: "P1 Base", rect: [0.20, 0.26, 0.49, 0.96] },
    { side: "p2", kind: "base", label: "P2 Base", rect: [0.51, 0.04, 0.80, 0.74] },
    { side: "p2", kind: "grave", label: "P2 Grave", rect: [0.65, 0.02, 0.98, 0.24] },
    { side: "p2", kind: "soul", label: "P2 Soul", rect: [0.82, 0.26, 0.98, 0.74] },
    { side: "p2", kind: "life", label: "P2 Life", rect: [0.56, 0.76, 0.98, 0.98] },
  ],
};

const ZONE_COLORS = {
  p1Base: { fill: "rgba(96, 165, 250, 0.18)", stroke: "rgba(96, 165, 250, 0.85)" },
  p2Base: { fill: "rgba(229, 115, 115, 0.18)", stroke: "rgba(229, 115, 115, 0.85)" },
  soul: { fill: "rgba(76, 195, 138, 0.18)", stroke: "rgba(76, 195, 138, 0.85)" },
  grave: { fill: "rgba(226, 184, 87, 0.20)", stroke: "rgba(226, 184, 87, 0.88)" },
  life: { fill: "rgba(168, 85, 247, 0.18)", stroke: "rgba(168, 85, 247, 0.88)" },
};

const textEncoder = new TextEncoder();

function byId(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el;
}

function clearEl(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function formatTime(sec) {
  const whole = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatKind(kind) {
  if (!kind || typeof kind !== "string") return "Card";
  return kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();
}

function colorDotClass(color) {
  const norm = typeof color === "string" ? color.trim().toLowerCase() : "";
  if (norm === "red") return "dot-red";
  if (norm === "blue") return "dot-blue";
  if (norm === "green") return "dot-green";
  if (norm === "purple") return "dot-purple";
  return "dot-neutral";
}

function isTypingTarget(el) {
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

// --- DOM References ---
const relayStatusEl = byId("relay-status");
const catalogFileInput = byId("catalog-file-input");
const catalogFileLabel = byId("catalog-file-label");
const headerRecordBtn = byId("header-record-btn");
const headerRecordLabel = byId("header-record-label");
const headerExportBtn = byId("header-export-btn");

const catalogCountEl = byId("catalog-count");
const clearSpotlightBtn = byId("clear-spotlight-btn");
const cardSearchInput = byId("card-search-input");
const calloutHeadlineInput = byId("callout-headline-input");
const pushSpotlightBtn = byId("push-spotlight-btn");
const cardResultsListEl = byId("card-results-list");
const onAirBadgeEl = byId("on-air-badge");
const onAirIdEl = byId("on-air-id");
const onAirBodyEl = byId("on-air-body");
const filterChips = Array.from(document.querySelectorAll(".filter-chip"));

const turnDecBtn = byId("turn-dec-btn");
const turnIncBtn = byId("turn-inc-btn");
const turnValueEl = byId("turn-value");
const nextTurnBtn = byId("next-turn-btn");
const activeP1Btn = byId("active-p1-btn");
const activeP2Btn = byId("active-p2-btn");
const timeToggleBtn = byId("time-toggle-btn");
const timeToggleLabel = byId("time-toggle-label");
const p1CardEl = byId("p1-card");
const p2CardEl = byId("p2-card");
const p1NameInput = byId("p1-name-input");
const p2NameInput = byId("p2-name-input");

const obsBuilderDetails = byId("obs-builder-details");
const calibrationDetails = byId("calibration-details");
const obsLayoutSelect = byId("obs-layout-select");
const obsPositionSelect = byId("obs-position-select");
const obsBgSelect = byId("obs-bg-select");
const obsCalloutSelect = byId("obs-callout-select");
const obsShowBoardCheck = byId("obs-show-board-check");
const obsLocalUrlInput = byId("obs-local-url");
const obsDockUrlInput = byId("obs-dock-url");
const obsHostedUrlInput = byId("obs-hosted-url");
const copyLocalObsBtn = byId("copy-local-obs-btn");
const openLocalObsLink = byId("open-local-obs-link");
const copyDockObsBtn = byId("copy-dock-obs-btn");
const openDockObsLink = byId("open-dock-obs-link");
const copyHostedObsBtn = byId("copy-hosted-obs-btn");
const openHostedObsLink = byId("open-hosted-obs-link");

const obsWsStatusEl = byId("obs-ws-status");
const obsWsBadgesEl = byId("obs-ws-badges");
const obsBadgeRecEl = byId("obs-badge-rec");
const obsBadgeLiveEl = byId("obs-badge-live");
const obsBadgeReplayEl = byId("obs-badge-replay");
const obsWsUrlInput = byId("obs-ws-url-input");
const obsWsPasswordInput = byId("obs-ws-password-input");
const obsWsConnectBtn = byId("obs-ws-connect-btn");
const obsAutoRecordCheck = byId("obs-auto-record-check");
const obsWsRecordBtn = byId("obs-ws-record-btn");
const obsWsRecordLabel = byId("obs-ws-record-label");
const obsClipHighlightBtn = byId("obs-clip-highlight-btn");
const obsScenesWrapEl = byId("obs-scenes-wrap");
const obsActiveSceneTagEl = byId("obs-active-scene-tag");
const obsScenePillsEl = byId("obs-scene-pills");
const obsSceneResSelect = byId("obs-scene-res-select");
const downloadObsSceneBtn = byId("download-obs-scene-btn");
const obsWsFeedbackEl = byId("obs-ws-feedback");

const calSourceTagEl = byId("cal-source-tag");
const calCameraBtn = byId("cal-camera-btn");
const calMediaInput = byId("cal-media-input");
const splitVerticalBtn = byId("split-vertical-btn");
const splitHorizontalBtn = byId("split-horizontal-btn");
const calStageEl = byId("cal-stage");
const calVideoEl = byId("cal-video");
const calImageEl = byId("cal-image");
const calCanvas = byId("cal-canvas");
const calDropOverlay = byId("cal-drop-overlay");
const warpCanvas = byId("warp-canvas");
const calQuadStatusEl = byId("cal-quad-status");
const perspectiveFlagInput = byId("perspective-flag-input");
const copyPerspectiveBtn = byId("copy-perspective-btn");
const saveCalBtn = byId("save-cal-btn");
const resetCalBtn = byId("reset-cal-btn");
const testMatBtn = byId("test-mat-btn");
const calSavedNoteEl = byId("cal-saved-note");
const cornerPills = Array.from(document.querySelectorAll(".corner-pill"));

const recClockEl = byId("rec-clock");
const recCountEl = byId("rec-count");
const recordToggleBtn = byId("record-toggle-btn");
const recordToggleLabel = byId("record-toggle-label");
const clearLogBtn = byId("clear-log-btn");
const exportBoardcastBtn = byId("export-boardcast-btn");
const sessionLogListEl = byId("session-log-list");
const srAnnouncer = byId("sr-announcer");

// --- Application State ---
const params = new URLSearchParams(window.location.search);
const imagesBase = (params.get("images") || "/images/").replace(/\/?$/, "/");
const isDockMode = params.get("dock") === "1" || params.get("dock") === "true";

if (isDockMode) {
  document.body.classList.add("is-dock");
  obsBuilderDetails.open = false;
  calibrationDetails.open = false;
}

const obsWs = new ObsWebSocketClient();
let obsFeedbackTimer = null;

const obsChannel = typeof window.BroadcastChannel === "function"
  ? new window.BroadcastChannel(OBS_CHANNEL_NAME)
  : null;

/** @type {Array<Record<string, any>>} */
let catalogCards = [];
/** @type {Map<string, Record<string, any>>} */
const catalogById = new Map();
/** @type {Array<Record<string, any>>} */
let filteredCards = [];
let activeFilter = "all";
let highlightedIndex = 0;

const matchState = {
  turnNumber: 1,
  activePlayer: "p1",
  timeOfDay: "day",
  headline: "",
  spotlight: null,
  p1: {
    label: "Player 1",
    colors: [],
    life: 10,
    soulsStanding: 0,
    soulsTotal: 0,
    pals: 0,
    grave: 0,
  },
  p2: {
    label: "Player 2",
    colors: [],
    life: 10,
    soulsStanding: 0,
    soulsTotal: 0,
    pals: 0,
    grave: 0,
  },
};

const recState = {
  recording: false,
  startedAtMs: 0,
  clockTimer: null,
  /** @type {Array<Record<string, any>>} */
  entries: [],
};

const calState = {
  split: "vertical",
  corners: DEFAULT_CORNERS.map((pt) => [pt[0], pt[1]]),
  selectedCorner: 0,
  draggingCorner: -1,
  sourceMode: "test", // "test" | "camera" | "video" | "image"
  cameraStream: null,
  objectUrl: null,
  rafId: null,
  lastWarpMs: 0,
  sourceCanvas: document.createElement("canvas"),
};
calState.sourceCanvas.width = 640;
calState.sourceCanvas.height = 360;

let lastRelaySeq = 0;
let lastExternalEventKey = "";
const copyTimers = new WeakMap();

function setRelayStatus(kind, text) {
  relayStatusEl.className = `status-text status-${kind}`;
  relayStatusEl.textContent = text;
}

function announce(text) {
  srAnnouncer.textContent = "";
  window.requestAnimationFrame(() => {
    srAnnouncer.textContent = text;
  });
}

async function copyWithFeedback(button, text, fallbackLabel) {
  try {
    await navigator.clipboard.writeText(text);
    const prev = button.dataset.origLabel || button.textContent || fallbackLabel;
    button.dataset.origLabel = prev;
    button.textContent = "Copied";
    const oldTimer = copyTimers.get(button);
    if (oldTimer) window.clearTimeout(oldTimer);
    copyTimers.set(
      button,
      window.setTimeout(() => {
        button.textContent = prev;
      }, 1400),
    );
  } catch {
    setRelayStatus("error", "Clipboard permission blocked");
  }
}

// --- Catalog Loading & Card Search ---

function normalizeCatalogEntry(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return null;
  const extra = raw.extra && typeof raw.extra === "object" && !Array.isArray(raw.extra) ? raw.extra : {};
  const kindRaw = typeof raw.kind === "string" ? raw.kind.toLowerCase() : "pal";
  const kind = ["pal", "structure", "gear", "event", "soul"].includes(kindRaw) ? kindRaw : "pal";
  const card = {
    id: raw.id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : raw.id,
    nameJp: typeof extra.nameJp === "string" ? extra.nameJp : (typeof raw.nameJp === "string" ? raw.nameJp : null),
    kind,
    color: typeof extra.color === "string" ? extra.color : (typeof raw.color === "string" ? raw.color : null),
    cost: typeof extra.cost === "number" ? extra.cost : (typeof raw.cost === "number" ? raw.cost : null),
    power: typeof extra.power === "number" ? extra.power : (typeof raw.power === "number" ? raw.power : null),
    durability: typeof extra.durability === "number" ? extra.durability : (typeof raw.durability === "number" ? raw.durability : null),
    strike: typeof extra.strike === "number" ? extra.strike : (typeof raw.strike === "number" ? raw.strike : null),
    elements: Array.isArray(extra.elements) ? extra.elements : (Array.isArray(raw.elements) ? raw.elements : []),
    keywords: Array.isArray(extra.keywords) ? extra.keywords : (Array.isArray(raw.keywords) ? raw.keywords : []),
    lucky: Boolean(extra.lucky ?? raw.lucky),
    quick: Boolean(extra.quick ?? raw.quick),
    rulesText: typeof extra.rulesText === "string" ? extra.rulesText : (typeof raw.rulesText === "string" ? raw.rulesText : null),
    rarity: typeof extra.rarity === "string" ? extra.rarity : (typeof raw.rarity === "string" ? raw.rarity : null),
    setCode: typeof extra.setCode === "string" ? extra.setCode : (typeof raw.setCode === "string" ? raw.setCode : null),
    art: typeof raw.art === "string" ? raw.art : null,
    artUrl: typeof extra.artUrl === "string" ? extra.artUrl : (typeof raw.artUrl === "string" ? raw.artUrl : null),
    printingOf: typeof raw.printingOf === "string" ? raw.printingOf : null,
  };
  card._search = [
    card.id,
    card.name,
    card.nameJp || "",
    card.color || "",
    card.kind,
    card.rarity || "",
    card.setCode || "",
    ...(card.elements || []),
    ...(card.keywords || []),
  ]
    .join(" ")
    .toLowerCase();
  return card;
}

function ingestCatalogDocument(doc, sourceLabel) {
  const entries = [];
  if (doc && Array.isArray(doc.cards)) {
    for (const raw of doc.cards) {
      const card = normalizeCatalogEntry(raw);
      if (card) entries.push(card);
    }
  } else if (doc && doc.cards && typeof doc.cards === "object") {
    for (const raw of Object.values(doc.cards)) {
      const card = normalizeCatalogEntry(raw);
      if (card) entries.push(card);
    }
  }

  // Sort canonical base printings first, then collector ID.
  entries.sort((a, b) => {
    const aBase = a.printingOf ? 1 : 0;
    const bBase = b.printingOf ? 1 : 0;
    if (aBase !== bBase) return aBase - bBase;
    return a.id.localeCompare(b.id);
  });

  catalogCards = entries;
  catalogById.clear();
  for (const card of entries) {
    catalogById.set(card.id, card);
  }
  catalogCountEl.textContent = `${entries.length} cards`;
  if (entries.length > 0) {
    setRelayStatus("ready", `${sourceLabel} · ${entries.length} cards`);
    catalogFileLabel.hidden = true;
  } else {
    setRelayStatus("idle", "No catalog loaded");
    catalogFileLabel.hidden = false;
  }
  applyCardSearch();
}

async function loadCatalogAutomatically() {
  // 1. Primary: /release/catalog.json (served by serve.mjs when --release is configured).
  try {
    const resp = await fetch("/release/catalog.json", { cache: "no-store" });
    if (resp.ok) {
      const doc = await resp.json();
      ingestCatalogDocument(doc, "Release catalog");
      return;
    }
  } catch {
    // Try fallbacks below.
  }

  // 2. Fallback: read catalog path from /release/release.json.
  try {
    const relResp = await fetch("/release/release.json", { cache: "no-store" });
    if (relResp.ok) {
      const rel = await relResp.json();
      const catPath = rel && rel.catalog && typeof rel.catalog.path === "string" ? rel.catalog.path : null;
      if (catPath) {
        const catUrl = new URL(catPath, `${window.location.origin}/release/release.json`).href;
        const catResp = await fetch(catUrl, { cache: "no-store" });
        if (catResp.ok) {
          ingestCatalogDocument(await catResp.json(), "Release catalog");
          return;
        }
      }
    }
  } catch {
    // Try boardcast fallback below.
  }

  // 3. Fallback: extract cards from configured /boardcast-data.json.
  try {
    const bcResp = await fetch("/boardcast-data.json", { cache: "no-store" });
    if (bcResp.ok) {
      const bc = await bcResp.json();
      if (bc && bc.cards && typeof bc.cards === "object" && Object.keys(bc.cards).length > 0) {
        ingestCatalogDocument(bc, "Boardcast catalog");
        return;
      }
    }
  } catch {
    // No preloaded catalog available.
  }

  catalogCountEl.textContent = "0 cards";
  catalogFileLabel.hidden = false;
  setRelayStatus("idle", "Ready · load catalog or start with --release");
  applyCardSearch();
}

function applyCardSearch() {
  const query = cardSearchInput.value.trim().toLowerCase();
  const tokens = query ? query.split(/\s+/).filter(Boolean) : [];
  const results = [];

  for (const card of catalogCards) {
    if (activeFilter.startsWith("color:")) {
      const targetColor = activeFilter.slice(6);
      if ((card.color || "").toLowerCase() !== targetColor) continue;
    } else if (activeFilter.startsWith("kind:")) {
      const targetKind = activeFilter.slice(5);
      if (card.kind !== targetKind) continue;
    }

    if (tokens.length > 0) {
      let matched = true;
      for (const tok of tokens) {
        if (!card._search.includes(tok)) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;
    }
    results.push(card);
    if (results.length >= 60) break;
  }

  filteredCards = results;
  highlightedIndex = filteredCards.length > 0 ? clamp(highlightedIndex, 0, filteredCards.length - 1) : -1;
  renderCardResults();
}

function renderCardResults() {
  clearEl(cardResultsListEl);
  if (filteredCards.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = catalogCards.length === 0
      ? "Start serve.mjs with --release DIR or use Load catalog to search cards."
      : "No cards match this filter.";
    cardResultsListEl.appendChild(li);
    cardSearchInput.removeAttribute("aria-activedescendant");
    return;
  }

  const activeSpotId = matchState.spotlight ? matchState.spotlight.id : null;
  filteredCards.forEach((card, idx) => {
    const li = document.createElement("li");
    const optId = `card-opt-${idx}`;
    li.id = optId;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", String(idx === highlightedIndex));
    li.className = "card-result-row";
    if (idx === highlightedIndex) li.classList.add("is-highlighted");
    if (activeSpotId && activeSpotId === card.id) li.classList.add("is-on-air");

    const main = document.createElement("div");
    main.className = "card-result-main";
    const dot = document.createElement("span");
    dot.className = `color-dot ${colorDotClass(card.color)}`;
    dot.setAttribute("aria-hidden", "true");
    main.appendChild(dot);

    const nameSpan = document.createElement("span");
    nameSpan.className = "card-result-name";
    nameSpan.textContent = card.name;
    main.appendChild(nameSpan);
    li.appendChild(main);

    const meta = document.createElement("div");
    meta.className = "card-result-meta";
    const idSpan = document.createElement("span");
    idSpan.textContent = card.id;
    meta.appendChild(idSpan);

    const statBits = [];
    if (card.cost !== null && card.cost !== undefined) statBits.push(`C${card.cost}`);
    if (card.power !== null && card.power !== undefined) statBits.push(`${card.power}`);
    else if (card.durability !== null && card.durability !== undefined) statBits.push(`D${card.durability}`);
    if (statBits.length > 0) {
      const st = document.createElement("span");
      st.textContent = statBits.join(" · ");
      meta.appendChild(st);
    }
    li.appendChild(meta);

    li.addEventListener("mouseenter", () => {
      highlightedIndex = idx;
      syncHighlightedRow();
    });
    li.addEventListener("click", () => {
      highlightedIndex = idx;
      pushCardSpotlight(card);
    });

    cardResultsListEl.appendChild(li);
  });

  syncHighlightedRow();
}

function syncHighlightedRow() {
  const rows = cardResultsListEl.querySelectorAll(".card-result-row");
  rows.forEach((row, idx) => {
    const isSel = idx === highlightedIndex;
    row.classList.toggle("is-highlighted", isSel);
    row.setAttribute("aria-selected", String(isSel));
    if (isSel) {
      cardSearchInput.setAttribute("aria-activedescendant", row.id);
      row.scrollIntoView({ block: "nearest" });
    }
  });
}

function renderOnAirPreview() {
  clearEl(onAirBodyEl);
  const card = matchState.spotlight;
  if (!card) {
    onAirBadgeEl.textContent = "Spotlight off air";
    onAirBadgeEl.classList.remove("on-air-badge-live");
    onAirIdEl.textContent = "—";
    const p = document.createElement("p");
    p.className = "empty-note";
    p.textContent = "Select a card or press Enter to push to the OBS spotlight.";
    onAirBodyEl.appendChild(p);
    return;
  }

  onAirBadgeEl.textContent = "On air";
  onAirBadgeEl.classList.add("on-air-badge-live");
  onAirIdEl.textContent = card.rarity ? `${card.id} · ${card.rarity}` : card.id;

  const artRow = document.createElement("div");
  artRow.className = "on-air-art-row";

  const localSrc = typeof card.art === "string" && card.art.trim()
    ? `${imagesBase}${card.art.replace(/^\/+/, "")}`
    : `${imagesBase}${encodeURIComponent(card.id)}.png`;
  const fallbackSrc = typeof card.artUrl === "string" && card.artUrl.startsWith("https://")
    ? card.artUrl
    : null;

  const img = document.createElement("img");
  img.className = "on-air-art";
  img.alt = card.name;
  img.referrerPolicy = "no-referrer";
  let triedFallback = false;
  img.addEventListener("error", () => {
    if (!triedFallback && fallbackSrc && img.src !== fallbackSrc) {
      triedFallback = true;
      img.src = fallbackSrc;
    } else {
      img.hidden = true;
    }
  });
  img.src = localSrc;
  artRow.appendChild(img);

  const metaCol = document.createElement("div");
  metaCol.className = "on-air-meta-col";

  if (matchState.headline.trim()) {
    const hl = document.createElement("div");
    hl.className = "on-air-headline";
    hl.textContent = matchState.headline.trim();
    metaCol.appendChild(hl);
  }

  const title = document.createElement("div");
  title.className = "on-air-title";
  title.textContent = card.name;
  metaCol.appendChild(title);

  const stats = document.createElement("div");
  stats.className = "on-air-stats";
  const addChip = (txt) => {
    const chip = document.createElement("span");
    chip.className = "stat-chip";
    chip.textContent = txt;
    stats.appendChild(chip);
  };
  addChip(formatKind(card.kind));
  if (card.color) addChip(card.color);
  if (card.cost !== null && card.cost !== undefined) addChip(`Cost ${card.cost}`);
  if (card.power !== null && card.power !== undefined) addChip(`Power ${card.power}`);
  if (card.strike !== null && card.strike !== undefined) addChip(`Strike ${card.strike}`);
  if (card.durability !== null && card.durability !== undefined) addChip(`Dur ${card.durability}`);
  metaCol.appendChild(stats);

  artRow.appendChild(metaCol);
  onAirBodyEl.appendChild(artRow);

  if (typeof card.rulesText === "string" && card.rulesText.trim()) {
    const rules = document.createElement("p");
    rules.className = "on-air-rules";
    rules.textContent = card.rulesText.trim();
    onAirBodyEl.appendChild(rules);
  }
}

// --- OBS State Relay Publishing & Subscription ---

function serializeSpotlight(card) {
  if (!card) return null;
  return {
    id: card.id,
    name: card.name,
    nameJp: card.nameJp ?? null,
    kind: card.kind || "pal",
    color: card.color ?? null,
    cost: card.cost ?? null,
    power: card.power ?? null,
    durability: card.durability ?? null,
    strike: card.strike ?? null,
    elements: Array.isArray(card.elements) ? card.elements : [],
    keywords: Array.isArray(card.keywords) ? card.keywords : [],
    lucky: Boolean(card.lucky),
    quick: Boolean(card.quick),
    rulesText: card.rulesText ?? null,
    rarity: card.rarity ?? null,
    art: card.art ?? null,
    artUrl: card.artUrl ?? null,
  };
}

function buildObsPayload({ clearSpotlight = false } = {}) {
  const p1 = matchState.p1;
  const p2 = matchState.p2;
  const now = Date.now();
  const spot = clearSpotlight ? null : serializeSpotlight(matchState.spotlight);
  const headline = matchState.headline.trim()
    || (spot ? spot.name : `Turn ${matchState.turnNumber}`);

  return {
    source: "caster",
    clientId: CASTER_CLIENT_ID,
    updatedAt: now,
    title: `${p1.label} vs ${p2.label}`,
    turnNumber: matchState.turnNumber,
    activePlayer: matchState.activePlayer,
    timeOfDay: matchState.timeOfDay,
    headline,
    clearSpotlight,
    spotlight: spot,
    board: {
      p1: {
        label: p1.label,
        colors: [...p1.colors],
        life: p1.life,
        soulsStanding: p1.soulsStanding,
        soulsRested: Math.max(0, p1.soulsTotal - p1.soulsStanding),
        soulsTotal: p1.soulsTotal,
        pals: p1.pals,
        structures: 0,
        grave: p1.grave,
        graveTop: null,
      },
      p2: {
        label: p2.label,
        colors: [...p2.colors],
        life: p2.life,
        soulsStanding: p2.soulsStanding,
        soulsRested: Math.max(0, p2.soulsTotal - p2.soulsStanding),
        soulsTotal: p2.soulsTotal,
        pals: p2.pals,
        structures: 0,
        grave: p2.grave,
        graveTop: null,
      },
    },
  };
}

function publishObsState(opts = {}) {
  const payload = buildObsPayload(opts);
  try {
    obsChannel?.postMessage(payload);
  } catch {
    // Ignore restricted BroadcastChannel.
  }

  if (window.location.protocol === "http:" || window.location.protocol === "https:") {
    void fetch("/api/obs-state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })
      .then((resp) => (resp.ok ? resp.json() : null))
      .then((doc) => {
        if (doc && typeof doc.seq === "number") {
          lastRelaySeq = doc.seq;
          if (!recState.recording) {
            setRelayStatus("ready", `On air · seq #${doc.seq}`);
          }
        }
      })
      .catch(() => {
        // Ignore offline relay errors.
      });
  }
}

function pushCardSpotlight(card) {
  if (!card) return;
  matchState.spotlight = card;
  matchState.headline = calloutHeadlineInput.value.trim();
  renderOnAirPreview();
  renderCardResults();
  publishObsState({ clearSpotlight: false });
  const label = matchState.headline
    ? `${matchState.headline} (${card.name})`
    : `Spotlight: ${card.name}`;
  recordMatchEntry({
    kind: "spotlight",
    side: matchState.activePlayer,
    headline: label,
    actingCardId: card.id,
    card,
  });
  announce(`Spotlight pushed: ${card.name}`);
}

function clearCardSpotlight() {
  matchState.spotlight = null;
  renderOnAirPreview();
  renderCardResults();
  publishObsState({ clearSpotlight: true });
  announce("Spotlight cleared");
}

function handleExternalObsState(payload) {
  if (!payload || typeof payload !== "object") return;
  if (payload.clientId === CASTER_CLIENT_ID) return;
  const key = `${payload.source || "ext"}:${payload.updatedAt || ""}:${payload.turnNumber || ""}:${payload.headline || ""}:${payload.spotlight ? payload.spotlight.id : ""}`;
  if (key === lastExternalEventKey) return;
  lastExternalEventKey = key;

  if (!recState.recording) return;

  const spotCard = payload.spotlight && payload.spotlight.id
    ? (catalogById.get(payload.spotlight.id) || normalizeCatalogEntry(payload.spotlight))
    : null;
  const headline = typeof payload.headline === "string" && payload.headline.trim()
    ? payload.headline.trim()
    : (spotCard ? `Tracker: ${spotCard.name}` : "Live tracker state update");

  recordMatchEntry({
    kind: "external",
    side: payload.activePlayer === "p2" ? "p2" : "p1",
    headline,
    actingCardId: spotCard ? spotCard.id : null,
    card: spotCard,
    overrideBoard: payload.board || null,
    overrideTurn: typeof payload.turnNumber === "number" ? payload.turnNumber : null,
    overrideTime: payload.timeOfDay === "night" ? "night" : null,
  });
}

function subscribeExternalObsUpdates() {
  if (obsChannel) {
    obsChannel.addEventListener("message", (ev) => {
      handleExternalObsState(ev.data);
    });
  }
  if (typeof window.EventSource === "function" && (window.location.protocol === "http:" || window.location.protocol === "https:")) {
    try {
      const es = new window.EventSource("/api/obs-state?stream=1");
      es.addEventListener("state", (ev) => {
        try {
          const doc = JSON.parse(ev.data);
          if (doc && doc.state) {
            if (typeof doc.seq === "number" && doc.seq > lastRelaySeq) {
              lastRelaySeq = doc.seq;
            }
            handleExternalObsState(doc.state);
          }
        } catch {
          // Ignore malformed SSE payload.
        }
      });
    } catch {
      // Ignore SSE errors.
    }
  }
}

// --- Scoreboard Rendering & Updates ---

function renderLifePips(container, life) {
  clearEl(container);
  for (let i = 0; i < 10; i += 1) {
    const pip = document.createElement("span");
    pip.className = i < life ? "life-pip is-filled" : "life-pip";
    container.appendChild(pip);
  }
}

function renderScoreboard() {
  turnValueEl.textContent = `Turn ${matchState.turnNumber}`;
  const isP1 = matchState.activePlayer === "p1";
  activeP1Btn.classList.toggle("is-active", isP1);
  activeP1Btn.setAttribute("aria-pressed", String(isP1));
  activeP2Btn.classList.toggle("is-active", !isP1);
  activeP2Btn.setAttribute("aria-pressed", String(!isP1));
  p1CardEl.classList.toggle("is-active", isP1);
  p2CardEl.classList.toggle("is-active", !isP1);

  const isNight = matchState.timeOfDay === "night";
  timeToggleLabel.textContent = isNight ? "Night" : "Day";
  timeToggleBtn.setAttribute("aria-pressed", String(isNight));

  for (const side of ["p1", "p2"]) {
    const s = matchState[side];
    byId(`${side}-life-val`).textContent = String(s.life);
    renderLifePips(byId(`${side}-life-pips`), s.life);
    byId(`${side}-souls-stand-val`).textContent = String(s.soulsStanding);
    byId(`${side}-souls-total-val`).textContent = String(s.soulsTotal);
    byId(`${side}-pals-val`).textContent = String(s.pals);
    byId(`${side}-grave-val`).textContent = String(s.grave);

    const picker = document.querySelector(`.deck-color-picker[data-side="${side}"]`);
    if (picker) {
      for (const btn of picker.querySelectorAll(".color-tag-btn")) {
        const col = btn.dataset.color || "";
        const selected = s.colors.includes(col);
        btn.classList.toggle("is-selected", selected);
        btn.setAttribute("aria-pressed", String(selected));
      }
    }
  }
}

function adjustLife(side, delta) {
  const s = matchState[side];
  const next = clamp(s.life + delta, 0, 10);
  if (next === s.life) return;
  s.life = next;
  renderScoreboard();
  publishObsState();
  recordMatchEntry({
    kind: "life",
    side,
    headline: `${s.label} Life ${delta > 0 ? "+" : ""}${delta} → ${next}`,
    actingCardId: null,
  });
}

function adjustSoulsStanding(side, delta) {
  const s = matchState[side];
  const nextStand = clamp(s.soulsStanding + delta, 0, 10);
  s.soulsStanding = nextStand;
  if (s.soulsTotal < nextStand) s.soulsTotal = nextStand;
  renderScoreboard();
  publishObsState();
  recordMatchEntry({
    kind: "souls",
    side,
    headline: `${s.label} Souls ${s.soulsStanding}/${s.soulsTotal}`,
    actingCardId: null,
  });
}

function adjustSoulsTotal(side, delta) {
  const s = matchState[side];
  const nextTotal = clamp(s.soulsTotal + delta, 0, 10);
  if (nextTotal === s.soulsTotal) return;
  const grew = nextTotal > s.soulsTotal;
  s.soulsTotal = nextTotal;
  if (grew) {
    s.soulsStanding = Math.min(s.soulsTotal, s.soulsStanding + (nextTotal - (nextTotal - delta)));
  } else {
    s.soulsStanding = Math.min(s.soulsStanding, s.soulsTotal);
  }
  renderScoreboard();
  publishObsState();
  recordMatchEntry({
    kind: "souls",
    side,
    headline: `${s.label} Souls ${s.soulsStanding}/${s.soulsTotal}`,
    actingCardId: null,
  });
}

function adjustPals(side, delta) {
  const s = matchState[side];
  const next = clamp(s.pals + delta, 0, 5);
  if (next === s.pals) return;
  s.pals = next;
  renderScoreboard();
  publishObsState();
  recordMatchEntry({
    kind: "pals",
    side,
    headline: `${s.label} Base Pals → ${next}/5`,
    actingCardId: null,
  });
}

function adjustGrave(side, delta) {
  const s = matchState[side];
  const next = clamp(s.grave + delta, 0, 60);
  if (next === s.grave) return;
  s.grave = next;
  renderScoreboard();
  publishObsState();
  recordMatchEntry({
    kind: "grave",
    side,
    headline: `${s.label} Graveyard → ${next}`,
    actingCardId: null,
  });
}

function advanceTurn(flipActive) {
  matchState.turnNumber += 1;
  if (flipActive) {
    matchState.activePlayer = matchState.activePlayer === "p1" ? "p2" : "p1";
  }
  renderScoreboard();
  publishObsState();
  const activeLabel = matchState[matchState.activePlayer].label;
  recordMatchEntry({
    kind: "turn",
    side: matchState.activePlayer,
    headline: `Turn ${matchState.turnNumber} · ${activeLabel} active (${matchState.timeOfDay})`,
    actingCardId: null,
  });
  announce(`Turn ${matchState.turnNumber}, ${activeLabel} active`);
}

function decrementTurn() {
  if (matchState.turnNumber <= 1) return;
  matchState.turnNumber -= 1;
  renderScoreboard();
  publishObsState();
}

function setActivePlayer(side) {
  if (matchState.activePlayer === side) return;
  matchState.activePlayer = side;
  renderScoreboard();
  publishObsState();
}

function toggleTimeOfDay() {
  matchState.timeOfDay = matchState.timeOfDay === "day" ? "night" : "day";
  renderScoreboard();
  publishObsState();
  recordMatchEntry({
    kind: "time",
    side: matchState.activePlayer,
    headline: `Time shifted to ${matchState.timeOfDay === "night" ? "Night" : "Day"}`,
    actingCardId: null,
  });
}

// --- OBS Browser Source URL Builder ---

function syncObsBuilderUrls() {
  const origin = window.location.origin && window.location.origin !== "null"
    ? window.location.origin
    : "http://127.0.0.1:8766";
  const layout = obsLayoutSelect.value || "corner";
  const position = obsPositionSelect.value || "right";
  const bg = obsBgSelect.value || "transparent";
  const calloutSec = obsCalloutSelect.value || "7";
  const showBoard = obsShowBoardCheck.checked;

  const applyCommonParams = (url, previewDark) => {
    if (layout !== "corner") url.searchParams.set("layout", layout);
    if (position !== "right") url.searchParams.set("position", position);
    if (previewDark) {
      url.searchParams.set("bg", bg === "chroma" ? "chroma" : "dark");
    } else if (bg !== "transparent") {
      url.searchParams.set("bg", bg);
    }
    if (calloutSec !== "7") url.searchParams.set("calloutSec", calloutSec);
    if (!showBoard) url.searchParams.set("showBoard", "0");
  };

  const localUrl = new URL("/obs", origin);
  applyCommonParams(localUrl, false);
  const localPreviewUrl = new URL("/obs", origin);
  applyCommonParams(localPreviewUrl, true);

  const hostedUrl = new URL(HOSTED_OVERLAY_BASE);
  hostedUrl.searchParams.set("relay", `${origin}/api/obs-state`);
  applyCommonParams(hostedUrl, false);
  const hostedPreviewUrl = new URL(HOSTED_OVERLAY_BASE);
  hostedPreviewUrl.searchParams.set("relay", `${origin}/api/obs-state`);
  applyCommonParams(hostedPreviewUrl, true);

  obsLocalUrlInput.value = localUrl.toString();
  openLocalObsLink.href = localPreviewUrl.toString();
  const dockUrl = new URL("/caster", origin);
  dockUrl.searchParams.set("dock", "1");
  obsDockUrlInput.value = dockUrl.toString();
  openDockObsLink.href = dockUrl.toString();
  obsHostedUrlInput.value = hostedUrl.toString();
  openHostedObsLink.href = hostedPreviewUrl.toString();
}

// --- OBS Studio WebSocket v5 & Scene Collection Export ---

function showObsFeedback(text) {
  obsWsFeedbackEl.textContent = text;
  obsWsFeedbackEl.hidden = !text;
  if (obsFeedbackTimer !== null) {
    window.clearTimeout(obsFeedbackTimer);
    obsFeedbackTimer = null;
  }
  if (text) {
    obsFeedbackTimer = window.setTimeout(() => {
      obsWsFeedbackEl.hidden = true;
      obsFeedbackTimer = null;
    }, 4500);
  }
}

function loadObsWsPrefs() {
  try {
    const raw = window.localStorage.getItem(OBS_WS_PREFS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    if (typeof parsed.url === "string" && parsed.url.trim()) {
      obsWsUrlInput.value = parsed.url.trim();
    }
    if (typeof parsed.autoRecordWithObs === "boolean") {
      obsAutoRecordCheck.checked = parsed.autoRecordWithObs;
    }
  } catch {
    // Ignore malformed prefs.
  }
}

function saveObsWsPrefs() {
  // Never store the OBS WebSocket password in localStorage (in-memory only).
  try {
    window.localStorage.setItem(
      OBS_WS_PREFS_STORAGE_KEY,
      JSON.stringify({
        url: obsWsUrlInput.value.trim() || "ws://127.0.0.1:4455",
        autoRecordWithObs: Boolean(obsAutoRecordCheck.checked),
      }),
    );
  } catch {
    // Ignore restricted localStorage.
  }
}

function renderObsScenePills(scenes, activeScene) {
  clearEl(obsScenePillsEl);
  if (!Array.isArray(scenes) || scenes.length === 0) {
    obsScenesWrapEl.hidden = true;
    return;
  }
  obsScenesWrapEl.hidden = false;
  obsActiveSceneTagEl.textContent = activeScene || "";

  for (const name of scenes) {
    const btn = document.createElement("button");
    btn.type = "button";
    const isAct = name === activeScene;
    btn.className = isAct ? "obs-scene-pill is-active" : "obs-scene-pill";
    btn.setAttribute("aria-pressed", String(isAct));
    btn.textContent = name;
    btn.title = `Switch OBS program scene to ${name}`;
    btn.addEventListener("click", () => {
      void obsWs.setCurrentProgramScene(name).catch((err) => {
        showObsFeedback(err instanceof Error ? err.message : "Failed to switch OBS scene");
      });
    });
    obsScenePillsEl.appendChild(btn);
  }
}

function renderObsWsState(st) {
  const isConn = st.status === "connected";
  const isBusy = st.status === "connecting" || st.status === "authenticating";

  if (isConn) {
    obsWsStatusEl.className = st.recordActive ? "status-text status-recording" : "status-text status-ready";
    obsWsStatusEl.textContent = st.obsWebSocketVersion ? `Connected · v${st.obsWebSocketVersion}` : "Connected";
  } else if (isBusy) {
    obsWsStatusEl.className = "status-text status-idle";
    obsWsStatusEl.textContent = st.status === "authenticating" ? "Authenticating…" : "Connecting…";
  } else if (st.status === "error") {
    obsWsStatusEl.className = "status-text status-error";
    obsWsStatusEl.textContent = "Error";
    if (st.message) showObsFeedback(st.message);
  } else {
    obsWsStatusEl.className = "status-text status-idle";
    obsWsStatusEl.textContent = "Disconnected";
  }

  obsWsConnectBtn.textContent = isConn || isBusy ? "Disconnect" : "Connect";
  obsWsRecordBtn.disabled = !isConn;
  obsWsRecordBtn.classList.toggle("is-recording", Boolean(isConn && st.recordActive));
  obsWsRecordBtn.setAttribute("aria-pressed", String(Boolean(isConn && st.recordActive)));
  obsWsRecordLabel.textContent = isConn && st.recordActive ? "Stop OBS Rec" : "OBS Record";

  const showBadges = isConn && (st.recordActive || st.streamActive || st.replayBufferActive);
  obsWsBadgesEl.hidden = !showBadges;
  obsBadgeRecEl.hidden = !(isConn && st.recordActive);
  obsBadgeLiveEl.hidden = !(isConn && st.streamActive);
  obsBadgeReplayEl.hidden = !(isConn && st.replayBufferActive);

  renderObsScenePills(isConn ? st.scenes : [], st.currentProgramScene);
}

function downloadObsSceneCollection() {
  const origin = window.location.origin && window.location.origin !== "null"
    ? window.location.origin
    : "http://127.0.0.1:8766";
  const [rawW, rawH] = (obsSceneResSelect.value || "1920x1080").split("x");
  const width = Number.parseInt(rawW, 10) || 1920;
  const height = Number.parseInt(rawH, 10) || 1080;
  const doc = buildObsSceneCollection({ origin, width, height });
  const blob = new Blob([`${JSON.stringify(doc, null, 2)}\n`], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = OBS_SCENE_COLLECTION_FILENAME;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  showObsFeedback(`Downloaded ${OBS_SCENE_COLLECTION_FILENAME} (${width} × ${height}) — import via OBS Scene Collection > Import.`);
  announce("OBS scene collection downloaded");
}

async function triggerClipHighlight() {
  const activeLabel = matchState[matchState.activePlayer].label;
  const spot = matchState.spotlight;
  const customHeadline = calloutHeadlineInput.value.trim();
  const headline = customHeadline
    ? `Highlight: ${customHeadline}`
    : spot
      ? `Highlight / KO: ${spot.name} (${activeLabel})`
      : `Highlight / KO (${activeLabel} · Turn ${matchState.turnNumber})`;

  recordMatchEntry({
    kind: "highlight",
    side: matchState.activePlayer,
    headline,
    actingCardId: spot ? spot.id : null,
    card: spot,
    forceRecord: true,
  });

  if (obsWs.connected && obsWs.state.replayBufferActive) {
    try {
      await obsWs.saveReplayBuffer();
      showObsFeedback("OBS Replay Buffer saved and highlight logged.");
      announce("OBS replay saved and highlight logged");
      return;
    } catch (err) {
      showObsFeedback(
        `Highlight logged; OBS replay failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }
  }

  if (obsWs.connected) {
    showObsFeedback("Highlight logged (enable OBS Replay Buffer to also save video clips).");
  } else {
    showObsFeedback("Highlight logged to match timeline.");
  }
  announce("Highlight logged");
}

// --- 2D Projective Homography & 4-Corner Calibration ---

/**
 * Solve 8x8 linear system `A x = b` via Gaussian elimination with partial pivoting.
 * Maps unit square `(0,0),(1,0),(1,1),(0,1)` -> `dst` 4-corner quad `[TL, TR, BR, BL]`.
 */
function computeUnitToQuadHomography(dst) {
  const src = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i += 1) {
    const [u, v] = src[i];
    const [x, y] = dst[i];
    A.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
    b.push(x);
    A.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
    b.push(y);
  }

  const n = 8;
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    let maxAbs = Math.abs(A[col][col]);
    for (let r = col + 1; r < n; r += 1) {
      const v = Math.abs(A[r][col]);
      if (v > maxAbs) {
        maxAbs = v;
        pivot = r;
      }
    }
    if (maxAbs < 1e-10) return null;
    if (pivot !== col) {
      const tmpRow = A[col];
      A[col] = A[pivot];
      A[pivot] = tmpRow;
      const tmpB = b[col];
      b[col] = b[pivot];
      b[pivot] = tmpB;
    }
    const diag = A[col][col];
    for (let c = col; c < n; c += 1) A[col][c] /= diag;
    b[col] /= diag;

    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const factor = A[r][col];
      if (Math.abs(factor) < 1e-12) continue;
      for (let c = col; c < n; c += 1) {
        A[r][c] -= factor * A[col][c];
      }
      b[r] -= factor * b[col];
    }
  }
  return [b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], 1];
}

function projectPoint(H, u, v) {
  const denom = H[6] * u + H[7] * v + H[8];
  if (Math.abs(denom) < 1e-9) return [0, 0];
  return [
    (H[0] * u + H[1] * v + H[2]) / denom,
    (H[3] * u + H[4] * v + H[5]) / denom,
  ];
}

function isQuadConvex(pts) {
  let sign = 0;
  let area2 = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = pts[i];
    const b = pts[(i + 1) % 4];
    const c = pts[(i + 2) % 4];
    area2 += a[0] * b[1] - b[0] * a[1];
    const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
    if (Math.abs(cross) < 1e-5) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return Math.abs(area2) * 0.5 > 0.01;
}

function formatPerspectiveFlag(corners) {
  const spec = corners
    .map(([x, y]) => `${clamp(x, 0, 1).toFixed(4)},${clamp(y, 0, 1).toFixed(4)}`)
    .join(";");
  return `--perspective ${spec}`;
}

function drawTestPlaymatDiagram(ctx, w, h) {
  ctx.fillStyle = "#0b0c0f";
  ctx.fillRect(0, 0, w, h);

  // Subtle table wood/mat surface perspective trapezoid matching default corners
  const matPts = [
    [w * 0.11, h * 0.08],
    [w * 0.89, h * 0.08],
    [w * 0.95, h * 0.92],
    [w * 0.05, h * 0.92],
  ];
  const H = computeUnitToQuadHomography(matPts);
  if (!H) return;

  ctx.beginPath();
  ctx.moveTo(matPts[0][0], matPts[0][1]);
  for (let i = 1; i < 4; i += 1) ctx.lineTo(matPts[i][0], matPts[i][1]);
  ctx.closePath();
  ctx.fillStyle = "#16191f";
  ctx.fill();
  ctx.strokeStyle = "rgba(245, 242, 235, 0.22)";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Draw crisp playmat grid & card slot outlines onto the synthetic playmat
  const drawMatRect = (x0, y0, x1, y1, fill, stroke) => {
    const p0 = projectPoint(H, x0, y0);
    const p1 = projectPoint(H, x1, y0);
    const p2 = projectPoint(H, x1, y1);
    const p3 = projectPoint(H, x0, y1);
    ctx.beginPath();
    ctx.moveTo(p0[0], p0[1]);
    ctx.lineTo(p1[0], p1[1]);
    ctx.lineTo(p2[0], p2[1]);
    ctx.lineTo(p3[0], p3[1]);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
  };

  // Midline
  const midL = projectPoint(H, 0.02, 0.50);
  const midR = projectPoint(H, 0.98, 0.50);
  ctx.beginPath();
  ctx.moveTo(midL[0], midL[1]);
  ctx.lineTo(midR[0], midR[1]);
  ctx.strokeStyle = "rgba(245, 242, 235, 0.16)";
  ctx.setLineDash([6, 4]);
  ctx.stroke();
  ctx.setLineDash([]);

  // Five Base Pal slots per player
  for (let i = 0; i < 5; i += 1) {
    const x0 = 0.22 + i * 0.115;
    drawMatRect(x0, 0.54, x0 + 0.095, 0.74, "rgba(245, 242, 235, 0.03)", "rgba(245, 242, 235, 0.14)");
    drawMatRect(x0, 0.26, x0 + 0.095, 0.46, "rgba(245, 242, 235, 0.03)", "rgba(245, 242, 235, 0.14)");
  }
  // Soul strips
  drawMatRect(0.22, 0.80, 0.78, 0.95, "rgba(245, 242, 235, 0.02)", "rgba(245, 242, 235, 0.11)");
  drawMatRect(0.22, 0.05, 0.78, 0.20, "rgba(245, 242, 235, 0.02)", "rgba(245, 242, 235, 0.11)");

  // Life & Graveyard boxes
  drawMatRect(0.03, 0.53, 0.16, 0.88, "rgba(245, 242, 235, 0.02)", "rgba(245, 242, 235, 0.11)");
  drawMatRect(0.84, 0.12, 0.97, 0.47, "rgba(245, 242, 235, 0.02)", "rgba(245, 242, 235, 0.11)");
  drawMatRect(0.83, 0.53, 0.96, 0.73, "rgba(245, 242, 235, 0.02)", "rgba(245, 242, 235, 0.11)");
  drawMatRect(0.04, 0.27, 0.17, 0.47, "rgba(245, 242, 235, 0.02)", "rgba(245, 242, 235, 0.11)");

  // Corner registration ticks
  ctx.fillStyle = "rgba(245, 242, 235, 0.45)";
  ctx.font = "500 11px Geist Mono, monospace";
  ctx.fillText("PALWORLD TCG OVERHEAD PLAYMAT TEST TARGET", w * 0.30, h * 0.045);
}

function renderSourceToOffscreen() {
  const sCanvas = calState.sourceCanvas;
  const sCtx = sCanvas.getContext("2d", { willReadFrequently: true });
  if (!sCtx) return;
  const w = sCanvas.width;
  const h = sCanvas.height;

  if ((calState.sourceMode === "camera" || calState.sourceMode === "video") && calVideoEl.videoWidth > 0) {
    sCtx.drawImage(calVideoEl, 0, 0, w, h);
  } else if (calState.sourceMode === "image" && calImageEl.naturalWidth > 0) {
    sCtx.drawImage(calImageEl, 0, 0, w, h);
  } else {
    drawTestPlaymatDiagram(sCtx, w, h);
  }
}

function zoneStyleFor(zone) {
  if (zone.kind === "base") return zone.side === "p1" ? ZONE_COLORS.p1Base : ZONE_COLORS.p2Base;
  if (zone.kind === "soul") return ZONE_COLORS.soul;
  if (zone.kind === "grave") return ZONE_COLORS.grave;
  return ZONE_COLORS.life;
}

function drawCalibrationOverlay(ctx, w, h, H, convex) {
  const pxCorners = calState.corners.map(([nx, ny]) => [nx * w, ny * h]);

  // Dim outside the playmat quad slightly
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  ctx.moveTo(pxCorners[0][0], pxCorners[0][1]);
  ctx.lineTo(pxCorners[3][0], pxCorners[3][1]);
  ctx.lineTo(pxCorners[2][0], pxCorners[2][1]);
  ctx.lineTo(pxCorners[1][0], pxCorners[1][1]);
  ctx.closePath();
  ctx.fillStyle = "rgba(7, 8, 10, 0.45)";
  ctx.fill("evenodd");
  ctx.restore();

  if (H && convex) {
    const zones = ZONE_GUIDES[calState.split] || ZONE_GUIDES.vertical;
    for (const z of zones) {
      const [x0, y0, x1, y1] = z.rect;
      const pts = [
        projectPoint(H, x0, y0),
        projectPoint(H, x1, y0),
        projectPoint(H, x1, y1),
        projectPoint(H, x0, y1),
      ];
      const st = zoneStyleFor(z);
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      ctx.lineTo(pts[1][0], pts[1][1]);
      ctx.lineTo(pts[2][0], pts[2][1]);
      ctx.lineTo(pts[3][0], pts[3][1]);
      ctx.closePath();
      ctx.fillStyle = st.fill;
      ctx.fill();
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const center = projectPoint(H, (x0 + x1) * 0.5, (y0 + y1) * 0.5);
      ctx.font = "500 11px Geist, -apple-system, sans-serif";
      const tw = ctx.measureText(z.label).width + 10;
      ctx.fillStyle = "rgba(12, 13, 15, 0.82)";
      ctx.fillRect(center[0] - tw / 2, center[1] - 9, tw, 18);
      ctx.fillStyle = "#f5f2eb";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(z.label, center[0], center[1]);
    }

    // Center split divider line
    const d0 = calState.split === "vertical" ? projectPoint(H, 0, 0.5) : projectPoint(H, 0.5, 0);
    const d1 = calState.split === "vertical" ? projectPoint(H, 1, 0.5) : projectPoint(H, 0.5, 1);
    ctx.beginPath();
    ctx.moveTo(d0[0], d0[1]);
    ctx.lineTo(d1[0], d1[1]);
    ctx.strokeStyle = "rgba(245, 242, 235, 0.72)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Outer quad border
  ctx.beginPath();
  ctx.moveTo(pxCorners[0][0], pxCorners[0][1]);
  for (let i = 1; i < 4; i += 1) ctx.lineTo(pxCorners[i][0], pxCorners[i][1]);
  ctx.closePath();
  ctx.strokeStyle = convex ? "#f5f2eb" : "#e5484d";
  ctx.lineWidth = 2;
  ctx.stroke();

  // Draggable 4-corner handles
  for (let i = 0; i < 4; i += 1) {
    const [cx, cy] = pxCorners[i];
    const isSel = i === calState.selectedCorner;
    ctx.beginPath();
    ctx.arc(cx, cy, isSel ? 12 : 10, 0, Math.PI * 2);
    ctx.fillStyle = isSel ? "#3b82f6" : "#131417";
    ctx.fill();
    ctx.strokeStyle = "#f5f2eb";
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = "#f5f2eb";
    ctx.font = "600 9px Geist Mono, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(CORNER_LABELS[i], cx, cy + 0.5);
  }
  ctx.textAlign = "start";
  ctx.textBaseline = "alphabetic";
}

function renderWarpedMiniPreview(convex) {
  const wCtx = warpCanvas.getContext("2d");
  if (!wCtx) return;
  const dw = warpCanvas.width;
  const dh = warpCanvas.height;

  if (!convex) {
    wCtx.fillStyle = "#0b0c0f";
    wCtx.fillRect(0, 0, dw, dh);
    wCtx.fillStyle = "#e5484d";
    wCtx.font = "500 12px Geist, sans-serif";
    wCtx.textAlign = "center";
    wCtx.fillText("Adjust corners to form a convex quad", dw / 2, dh / 2);
    wCtx.textAlign = "start";
    return;
  }

  const sCanvas = calState.sourceCanvas;
  const sCtx = sCanvas.getContext("2d", { willReadFrequently: true });
  if (!sCtx) return;
  const sw = sCanvas.width;
  const sh = sCanvas.height;
  const srcPts = calState.corners.map(([nx, ny]) => [nx * sw, ny * sh]);
  const H = computeUnitToQuadHomography(srcPts);
  if (!H) return;

  const srcData = sCtx.getImageData(0, 0, sw, sh).data;
  const outImg = wCtx.createImageData(dw, dh);
  const dstData = outImg.data;

  const h0 = H[0], h1 = H[1], h2 = H[2];
  const h3 = H[3], h4 = H[4], h5 = H[5];
  const h6 = H[6], h7 = H[7], h8 = H[8];
  const invDw = 1 / Math.max(1, dw - 1);
  const invDh = 1 / Math.max(1, dh - 1);

  for (let y = 0; y < dh; y += 1) {
    const v = y * invDh;
    const rowX = h1 * v + h2;
    const rowY = h4 * v + h5;
    const rowW = h7 * v + h8;
    const dstRow = y * dw * 4;
    for (let x = 0; x < dw; x += 1) {
      const u = x * invDw;
      const denom = h6 * u + rowW;
      const sx = Math.round((h0 * u + rowX) / denom);
      const sy = Math.round((h3 * u + rowY) / denom);
      const di = dstRow + x * 4;
      if (sx >= 0 && sx < sw && sy >= 0 && sy < sh) {
        const si = (sy * sw + sx) * 4;
        dstData[di] = srcData[si];
        dstData[di + 1] = srcData[si + 1];
        dstData[di + 2] = srcData[si + 2];
        dstData[di + 3] = 255;
      } else {
        dstData[di] = 11;
        dstData[di + 1] = 12;
        dstData[di + 2] = 15;
        dstData[di + 3] = 255;
      }
    }
  }

  wCtx.putImageData(outImg, 0, 0);

  // Overlay crisp axis-aligned zone outlines on the flattened preview
  const zones = ZONE_GUIDES[calState.split] || ZONE_GUIDES.vertical;
  for (const z of zones) {
    const [x0, y0, x1, y1] = z.rect;
    const st = zoneStyleFor(z);
    wCtx.strokeStyle = st.stroke;
    wCtx.lineWidth = 1;
    wCtx.strokeRect(x0 * dw, y0 * dh, (x1 - x0) * dw, (y1 - y0) * dh);
  }
}

function syncCalibrationMeta() {
  const convex = isQuadConvex(calState.corners);
  calQuadStatusEl.textContent = convex ? "Convex quad" : "Non-convex quad";
  calQuadStatusEl.classList.toggle("cal-status-warn", !convex);

  perspectiveFlagInput.value = formatPerspectiveFlag(calState.corners);

  for (let i = 0; i < 4; i += 1) {
    const [x, y] = calState.corners[i];
    byId(`corner-coord-${i}`).textContent = `${x.toFixed(2)}, ${y.toFixed(2)}`;
    const pill = cornerPills[i];
    if (pill) {
      const isSel = i === calState.selectedCorner;
      pill.classList.toggle("is-active", isSel);
      pill.setAttribute("aria-pressed", String(isSel));
    }
  }

  const isVert = calState.split === "vertical";
  splitVerticalBtn.classList.toggle("is-active", isVert);
  splitVerticalBtn.setAttribute("aria-pressed", String(isVert));
  splitHorizontalBtn.classList.toggle("is-active", !isVert);
  splitHorizontalBtn.setAttribute("aria-pressed", String(!isVert));
}

function renderCalibrationFrame(forceWarp = false) {
  renderSourceToOffscreen();
  const ctx = calCanvas.getContext("2d");
  if (!ctx) return;
  const w = calCanvas.width;
  const h = calCanvas.height;

  ctx.drawImage(calState.sourceCanvas, 0, 0, w, h);

  const convex = isQuadConvex(calState.corners);
  const pxCorners = calState.corners.map(([nx, ny]) => [nx * w, ny * h]);
  const H = convex ? computeUnitToQuadHomography(pxCorners) : null;
  drawCalibrationOverlay(ctx, w, h, H, convex);

  const now = performance.now();
  if (forceWarp || now - calState.lastWarpMs > 75) {
    calState.lastWarpMs = now;
    renderWarpedMiniPreview(convex);
  }
}

function startCalibrationLoop() {
  if (calState.rafId !== null) return;
  const tick = () => {
    renderCalibrationFrame(false);
    if (calState.sourceMode === "camera" || calState.sourceMode === "video") {
      calState.rafId = window.requestAnimationFrame(tick);
    } else {
      calState.rafId = null;
    }
  };
  calState.rafId = window.requestAnimationFrame(tick);
}

function stopCalibrationCamera() {
  if (calState.cameraStream) {
    for (const track of calState.cameraStream.getTracks()) track.stop();
    calState.cameraStream = null;
  }
  calVideoEl.srcObject = null;
  calCameraBtn.textContent = "Camera";
}

async function toggleCalibrationCamera() {
  if (calState.sourceMode === "camera" && calState.cameraStream) {
    stopCalibrationCamera();
    calState.sourceMode = "test";
    calSourceTagEl.textContent = "Test playmat";
    renderCalibrationFrame(true);
    return;
  }
  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
    calSavedNoteEl.textContent = "Camera API unavailable in this browser context.";
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    stopCalibrationCamera();
    calState.cameraStream = stream;
    calState.sourceMode = "camera";
    calVideoEl.srcObject = stream;
    await calVideoEl.play();
    calCameraBtn.textContent = "Stop camera";
    calSourceTagEl.textContent = "Live camera";
    startCalibrationLoop();
  } catch (err) {
    calSavedNoteEl.textContent = `Camera error: ${String(err)}`;
  }
}

function loadCalibrationMediaFile(file) {
  if (!file) return;
  stopCalibrationCamera();
  if (calState.objectUrl) {
    URL.revokeObjectURL(calState.objectUrl);
  }
  const url = URL.createObjectURL(file);
  calState.objectUrl = url;
  if (file.type.startsWith("image/")) {
    calState.sourceMode = "image";
    calImageEl.onload = () => {
      calSourceTagEl.textContent = file.name;
      renderCalibrationFrame(true);
    };
    calImageEl.src = url;
  } else {
    calState.sourceMode = "video";
    calVideoEl.src = url;
    calSourceTagEl.textContent = file.name;
    void calVideoEl.play().catch(() => {});
    calVideoEl.addEventListener("loadeddata", () => renderCalibrationFrame(true), { once: true });
    startCalibrationLoop();
  }
}

function saveCalibrationToStorage() {
  const convex = isQuadConvex(calState.corners);
  if (!convex) {
    calSavedNoteEl.textContent = "Cannot save a non-convex quad. Drag corners to TL, TR, BR, BL order.";
    return;
  }
  const record = {
    version: 1,
    split: calState.split,
    corners: calState.corners.map(([x, y]) => [Number(x.toFixed(4)), Number(y.toFixed(4))]),
    perspectiveFlag: formatPerspectiveFlag(calState.corners),
    updatedAt: Date.now(),
  };
  try {
    window.localStorage.setItem(CALIBRATION_STORAGE_KEY, JSON.stringify(record));
    calSavedNoteEl.textContent = `Saved (${calState.split}) to localStorage for live tracker.`;
    announce("Playmat calibration saved for live tracker");
  } catch {
    calSavedNoteEl.textContent = "Unable to write localStorage in this browser context.";
  }
}

function loadCalibrationFromStorage() {
  try {
    const raw = window.localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;
    if (parsed.split === "horizontal" || parsed.split === "vertical") {
      calState.split = parsed.split;
    }
    if (
      Array.isArray(parsed.corners) &&
      parsed.corners.length === 4 &&
      parsed.corners.every((p) => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    ) {
      calState.corners = parsed.corners.map(([x, y]) => [clamp(x, 0, 1), clamp(y, 0, 1)]);
      calSavedNoteEl.textContent = `Loaded saved ${calState.split} calibration from localStorage.`;
    }
  } catch {
    // Ignore malformed saved calibration.
  }
}

function canvasNormalizedPoint(ev) {
  const rect = calCanvas.getBoundingClientRect();
  return [
    clamp((ev.clientX - rect.left) / Math.max(1, rect.width), 0, 1),
    clamp((ev.clientY - rect.top) / Math.max(1, rect.height), 0, 1),
  ];
}

function findNearestCorner(nx, ny) {
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < 4; i += 1) {
    const dx = calState.corners[i][0] - nx;
    const dy = calState.corners[i][1] - ny;
    const d = Math.hypot(dx, dy);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return { idx: bestIdx, dist: bestDist };
}

calCanvas.addEventListener("pointerdown", (ev) => {
  const [nx, ny] = canvasNormalizedPoint(ev);
  const nearest = findNearestCorner(nx, ny);
  calState.selectedCorner = nearest.idx;
  calState.draggingCorner = nearest.idx;
  calState.corners[nearest.idx] = [nx, ny];
  calCanvas.setPointerCapture(ev.pointerId);
  syncCalibrationMeta();
  renderCalibrationFrame(true);
});

calCanvas.addEventListener("pointermove", (ev) => {
  if (calState.draggingCorner < 0) return;
  const [nx, ny] = canvasNormalizedPoint(ev);
  calState.corners[calState.draggingCorner] = [nx, ny];
  syncCalibrationMeta();
  renderCalibrationFrame(true);
});

calCanvas.addEventListener("pointerup", (ev) => {
  if (calState.draggingCorner >= 0) {
    calState.draggingCorner = -1;
    try {
      calCanvas.releasePointerCapture(ev.pointerId);
    } catch {
      // Ignore if pointer capture already released.
    }
    renderCalibrationFrame(true);
  }
});

calCanvas.addEventListener("keydown", (ev) => {
  const step = ev.shiftKey ? 0.02 : 0.005;
  const pt = calState.corners[calState.selectedCorner];
  if (!pt) return;
  let handled = true;
  if (ev.key === "ArrowLeft") pt[0] = clamp(pt[0] - step, 0, 1);
  else if (ev.key === "ArrowRight") pt[0] = clamp(pt[0] + step, 0, 1);
  else if (ev.key === "ArrowUp") pt[1] = clamp(pt[1] - step, 0, 1);
  else if (ev.key === "ArrowDown") pt[1] = clamp(pt[1] + step, 0, 1);
  else handled = false;

  if (handled) {
    ev.preventDefault();
    syncCalibrationMeta();
    renderCalibrationFrame(true);
  }
});

// Drag-and-drop local media directly onto calibration stage
calStageEl.addEventListener("dragover", (ev) => {
  ev.preventDefault();
  calStageEl.classList.add("is-dragging-file");
  calDropOverlay.hidden = false;
});
calStageEl.addEventListener("dragleave", () => {
  calStageEl.classList.remove("is-dragging-file");
  calDropOverlay.hidden = true;
});
calStageEl.addEventListener("drop", (ev) => {
  ev.preventDefault();
  calStageEl.classList.remove("is-dragging-file");
  calDropOverlay.hidden = true;
  const file = ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0];
  if (file) loadCalibrationMediaFile(file);
});

// --- Recording & PalworldBoardcastV1 JSON Export ---

function snapshotSideState(sideKey, overrideSide) {
  const s = matchState[sideKey];
  if (overrideSide && typeof overrideSide === "object") {
    return {
      label: String(overrideSide.label || s.label),
      life: clamp(Number.isFinite(overrideSide.life) ? overrideSide.life : s.life, 0, 10),
      soulsStanding: clamp(Number.isFinite(overrideSide.soulsStanding) ? overrideSide.soulsStanding : s.soulsStanding, 0, 10),
      soulsTotal: clamp(Number.isFinite(overrideSide.soulsTotal) ? overrideSide.soulsTotal : s.soulsTotal, 0, 10),
      pals: clamp(Number.isFinite(overrideSide.pals) ? overrideSide.pals : s.pals, 0, 5),
      grave: clamp(Number.isFinite(overrideSide.grave) ? overrideSide.grave : s.grave, 0, 60),
    };
  }
  return {
    label: s.label,
    life: s.life,
    soulsStanding: s.soulsStanding,
    soulsTotal: s.soulsTotal,
    pals: s.pals,
    grave: s.grave,
  };
}

function recordMatchEntry({
  kind,
  side,
  headline,
  actingCardId,
  card = null,
  overrideBoard = null,
  overrideTurn = null,
  overrideTime = null,
  forceRecord = false,
}) {
  if (!recState.recording && !forceRecord) return;
  const tSec = recState.recording
    ? Math.round(((Date.now() - recState.startedAtMs) / 1000) * 100) / 100
    : (recState.entries.length > 0 ? recState.entries[recState.entries.length - 1].tSec : 0);
  const entry = {
    tSec,
    turnNumber: overrideTurn ?? matchState.turnNumber,
    activePlayer: matchState.activePlayer,
    timeOfDay: overrideTime ?? matchState.timeOfDay,
    kind,
    side: side === "p2" ? "p2" : "p1",
    headline,
    actingCardId: actingCardId || null,
    card: card ? serializeSpotlight(card) : null,
    p1: snapshotSideState("p1", overrideBoard && overrideBoard.p1),
    p2: snapshotSideState("p2", overrideBoard && overrideBoard.p2),
  };
  recState.entries.push(entry);
  renderSessionLog();
}

function renderSessionLog() {
  recCountEl.textContent = `${recState.entries.length} ${recState.entries.length === 1 ? "entry" : "entries"}`;
  clearLogBtn.disabled = recState.entries.length === 0;
  clearEl(sessionLogListEl);

  if (recState.entries.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = recState.recording
      ? "Recording live — advance turns, adjust life, or spotlight cards to append timeline entries."
      : "Click Record to capture turn changes, life swings, card spotlights, and live tracker pushes with timestamps.";
    sessionLogListEl.appendChild(li);
    return;
  }

  for (const entry of [...recState.entries].reverse()) {
    const li = document.createElement("li");
    li.className = "log-row";

    const ts = document.createElement("span");
    ts.className = "log-time";
    ts.textContent = formatTime(entry.tSec);
    li.appendChild(ts);

    const turnTag = document.createElement("span");
    turnTag.className = "log-turn";
    turnTag.textContent = `T${entry.turnNumber}`;
    li.appendChild(turnTag);

    const dot = document.createElement("span");
    dot.className = `side-dot ${entry.side === "p2" ? "dot-p2" : "dot-p1"}`;
    dot.setAttribute("aria-hidden", "true");
    li.appendChild(dot);

    const txt = document.createElement("span");
    txt.className = "log-text";
    txt.textContent = entry.headline;
    li.appendChild(txt);

    if (entry.actingCardId) {
      const cid = document.createElement("span");
      cid.className = "log-card-id";
      cid.textContent = entry.actingCardId;
      li.appendChild(cid);
    }

    sessionLogListEl.appendChild(li);
  }
}

function updateRecordingUi() {
  const rec = recState.recording;
  headerRecordBtn.classList.toggle("is-recording", rec);
  headerRecordBtn.setAttribute("aria-pressed", String(rec));
  headerRecordLabel.textContent = rec ? "Stop recording" : "Record match";

  recordToggleBtn.classList.toggle("is-recording", rec);
  recordToggleBtn.setAttribute("aria-pressed", String(rec));
  recordToggleLabel.textContent = rec ? "Stop" : "Record";

  if (rec) {
    setRelayStatus("recording", "Recording live match");
  } else {
    setRelayStatus("ready", catalogCards.length > 0 ? `Ready · ${catalogCards.length} cards` : "Ready");
  }
}

function startRecording({ reason = null } = {}) {
  if (recState.recording) return;
  recState.recording = true;
  recState.startedAtMs = Date.now();
  recClockEl.textContent = "00:00";
  if (recState.clockTimer !== null) window.clearInterval(recState.clockTimer);
  recState.clockTimer = window.setInterval(() => {
    recClockEl.textContent = formatTime((Date.now() - recState.startedAtMs) / 1000);
  }, 500);

  updateRecordingUi();
  recordMatchEntry({
    kind: "turn",
    side: matchState.activePlayer,
    headline: reason
      ? `${reason} · Turn ${matchState.turnNumber} (${matchState[matchState.activePlayer].label})`
      : `Match started · Turn ${matchState.turnNumber} (${matchState[matchState.activePlayer].label})`,
    actingCardId: matchState.spotlight ? matchState.spotlight.id : null,
    card: matchState.spotlight,
  });
  announce("Recording started");
}

function stopRecording() {
  if (!recState.recording) return;
  recState.recording = false;
  if (recState.clockTimer !== null) {
    window.clearInterval(recState.clockTimer);
    recState.clockTimer = null;
  }
  updateRecordingUi();
  renderSessionLog();
  announce("Recording stopped");
}

function toggleRecording() {
  if (recState.recording) {
    stopRecording();
    return;
  }
  startRecording();
}

function encodeForkCode(payload) {
  const utf8 = textEncoder.encode(JSON.stringify(payload));
  let sum = 0;
  for (let i = 0; i < utf8.length; i += 1) sum = (sum + utf8[i]) & 0xff;
  const combined = new Uint8Array(utf8.length + 1);
  combined.set(utf8, 0);
  combined[utf8.length] = sum;
  let bin = "";
  for (let i = 0; i < combined.length; i += 1) bin += String.fromCharCode(combined[i]);
  return FORK_CODE_PREFIX + btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function buildSideBoardForExport(sideSnap, recentPalCards) {
  const palList = [];
  const seenPalCards = recentPalCards.slice(-sideSnap.pals);
  for (const c of seenPalCards) {
    palList.push({
      cardId: c.id,
      name: c.name,
      orientation: "stand",
      power: c.power ?? null,
      strike: c.strike ?? null,
    });
  }
  const standing = clamp(sideSnap.soulsStanding, 0, 10);
  const total = Math.max(standing, clamp(sideSnap.soulsTotal, 0, 10));
  const rested = Math.max(0, total - standing);
  const graveCount = clamp(sideSnap.grave, 0, 60);
  const graveyardSeen = [];
  for (let i = 0; i < graveCount; i += 1) {
    graveyardSeen.push(`GRAVE-${i + 1}`);
  }
  const totalPower = palList.reduce((acc, p) => acc + (p.power || 0), 0);
  const standingStrike = palList.reduce((acc, p) => acc + (p.strike || 0), 0);
  return {
    label: sideSnap.label,
    life: clamp(sideSnap.life, 0, 10),
    deckRemaining: Math.max(0, 50 - graveCount - palList.length),
    pals: palList,
    structures: [],
    gears: [],
    souls: { total, standing, rested },
    graveyardTop: graveyardSeen.length > 0 ? graveyardSeen[graveyardSeen.length - 1] : null,
    graveyardSeen,
    totalPower,
    standingStrike,
  };
}

function buildForkPair(turnNum, activePlayer, timeOfDay, p1Board, p2Board) {
  const toCompact = (b) => ({
    name: b.label.slice(0, 32),
    life: clamp(b.life, 1, 10),
    pals: b.pals.slice(0, 5).map((p) => [p.cardId, p.orientation === "rest" ? 1 : 0]),
    structs: [],
    souls: [b.souls.standing, b.souls.rested],
  });
  const c1 = toCompact(p1Board);
  const c2 = toCompact(p2Board);
  const nightBit = timeOfDay === "night" ? 1 : 0;
  const forkP1Code = encodeForkCode({
    v: 1,
    t: turnNum,
    a: activePlayer === "p1" ? 0 : 1,
    n: nightBit,
    p: [c1, c2],
  });
  const forkP2Code = encodeForkCode({
    v: 1,
    t: turnNum,
    a: activePlayer === "p2" ? 0 : 1,
    n: nightBit,
    p: [c2, c1],
  });
  return {
    forkP1Code,
    forkP2Code,
    forkP1Url: `${PALWORLD_CENTER_BASE}/play/local?fork=${encodeURIComponent(forkP1Code)}`,
    forkP2Url: `${PALWORLD_CENTER_BASE}/play/local?fork=${encodeURIComponent(forkP2Code)}`,
  };
}

function buildBoardcastJsonExport() {
  const entries = recState.entries.length > 0
    ? recState.entries
    : [
        {
          tSec: 0,
          turnNumber: matchState.turnNumber,
          activePlayer: matchState.activePlayer,
          timeOfDay: matchState.timeOfDay,
          kind: "turn",
          side: matchState.activePlayer,
          headline: matchState.headline.trim() || `Turn ${matchState.turnNumber}`,
          actingCardId: matchState.spotlight ? matchState.spotlight.id : null,
          card: matchState.spotlight ? serializeSpotlight(matchState.spotlight) : null,
          p1: snapshotSideState("p1"),
          p2: snapshotSideState("p2"),
        },
      ];

  const cardsMap = {};
  const sidePalsSeen = { p1: [], p2: [] };
  const sideMainCounts = { p1: new Map(), p2: new Map() };
  const byTurn = new Map();
  const allEvents = [];

  for (const entry of entries) {
    if (entry.card && entry.card.id) {
      cardsMap[entry.card.id] = entry.card;
      if (entry.card.kind !== "soul") {
        const counts = sideMainCounts[entry.side];
        counts.set(entry.card.id, Math.min(4, (counts.get(entry.card.id) || 0) + 1));
      }
      if (entry.card.kind === "pal" && !sidePalsSeen[entry.side].some((c) => c.id === entry.card.id)) {
        sidePalsSeen[entry.side].push(entry.card);
      }
    }

    const tNum = Math.max(1, Math.trunc(entry.turnNumber || 1));
    if (!byTurn.has(tNum)) byTurn.set(tNum, []);
    byTurn.get(tNum).push(entry);
  }

  const turns = [];
  const sortedTurnNums = Array.from(byTurn.keys()).sort((a, b) => a - b);

  for (const tNum of sortedTurnNums) {
    const group = byTurn.get(tNum);
    const first = group[0];
    const last = group[group.length - 1];
    const turnEvents = [];
    const turnSteps = [];
    const featuredCardIds = [];

    for (let idx = 0; idx < group.length; idx += 1) {
      const e = group[idx];
      const evKind = e.kind === "highlight"
        ? "card_left_board"
        : e.actingCardId
          ? (e.card && e.card.kind === "structure"
              ? "structure_built"
              : e.card && e.card.kind === "event"
                ? "event_cast"
                : e.card && e.card.kind === "gear"
                  ? "gear_played"
                  : "pal_deployed")
          : "soul_economy_changed";
      const ev = {
        tSec: e.tSec,
        side: e.side,
        kind: evKind,
        cardId: e.actingCardId,
        cardName: e.card ? e.card.name : null,
        summary: e.headline,
        turnNumber: tNum,
        ...(e.kind === "highlight" ? { note: "ko_or_left" } : {}),
      };
      turnEvents.push(ev);
      allEvents.push(ev);

      if (e.actingCardId && !featuredCardIds.includes(e.actingCardId) && featuredCardIds.length < 4) {
        featuredCardIds.push(e.actingCardId);
      }

      const stepP1 = buildSideBoardForExport(e.p1, sidePalsSeen.p1);
      const stepP2 = buildSideBoardForExport(e.p2, sidePalsSeen.p2);

      turnSteps.push({
        stepIndex: idx,
        tSec: e.tSec,
        side: e.side,
        headline: e.headline,
        eventIndex: idx,
        actingCardId: e.actingCardId,
        actingSide: e.side,
        p1: stepP1,
        p2: stepP2,
      });
    }

    const p1Board = buildSideBoardForExport(last.p1, sidePalsSeen.p1);
    const p2Board = buildSideBoardForExport(last.p2, sidePalsSeen.p2);
    const forks = buildForkPair(tNum, first.activePlayer, last.timeOfDay, p1Board, p2Board);

    turns.push({
      turnNumber: tNum,
      activePlayer: first.activePlayer,
      tStartSec: first.tSec,
      tEndSec: last.tSec,
      timeOfDay: last.timeOfDay,
      p1: p1Board,
      p2: p2Board,
      events: turnEvents,
      steps: turnSteps,
      featuredCardIds,
      ...forks,
    });
  }

  const buildInferred = (side) => {
    const main = Array.from(sideMainCounts[side].entries()).map(([cardId, count]) => ({
      cardId,
      name: (cardsMap[cardId] && cardsMap[cardId].name) || cardId,
      count,
      kind: (cardsMap[cardId] && cardsMap[cardId].kind) || "pal",
    }));
    const totalMainCopies = main.reduce((acc, m) => acc + m.count, 0);
    return {
      main,
      soul: [],
      totalMainCopies,
      totalSoulCopies: 0,
      pwcCode: null,
      palworldCenterImportUrl: null,
      textList: main.map((m) => `${m.count} ${m.cardId} ${m.name}`).join("\n"),
    };
  };

  const durationSec = entries.length > 0 ? entries[entries.length - 1].tSec : 0;
  const p1Label = matchState.p1.label || "Player 1";
  const p2Label = matchState.p2.label || "Player 2";

  return {
    schemaVersion: 1,
    kind: "palworld-boardcast",
    id: `palworld-caster-${Date.now()}`,
    title: `${p1Label} vs ${p2Label}`,
    source: {
      type: "frames",
      durationSec,
    },
    players: {
      p1: p1Label,
      p2: p2Label,
    },
    deckColors: {
      p1: [...matchState.p1.colors],
      p2: [...matchState.p2.colors],
    },
    turns,
    events: allEvents,
    inferredDecks: {
      p1: buildInferred("p1"),
      p2: buildInferred("p2"),
    },
    cards: cardsMap,
  };
}

function downloadBoardcastJson() {
  const doc = buildBoardcastJsonExport();
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `palworld-boardcast-${Date.now()}.json`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  announce("Boardcast JSON exported");
}

// --- Event Wiring ---

cardSearchInput.addEventListener("input", () => {
  highlightedIndex = 0;
  applyCardSearch();
});

// IME-safe keyboard navigation inside Card Search (supports Japanese card names safely)
cardSearchInput.addEventListener("keydown", (ev) => {
  if (ev.key === "ArrowDown") {
    ev.preventDefault();
    if (filteredCards.length > 0) {
      highlightedIndex = (highlightedIndex + 1) % filteredCards.length;
      syncHighlightedRow();
    }
    return;
  }
  if (ev.key === "ArrowUp") {
    ev.preventDefault();
    if (filteredCards.length > 0) {
      highlightedIndex = (highlightedIndex - 1 + filteredCards.length) % filteredCards.length;
      syncHighlightedRow();
    }
    return;
  }
  if (ev.key === "Enter") {
    ev.preventDefault();
    if (ev.isComposing || ev.keyCode === 229) return;
    const card = filteredCards[highlightedIndex >= 0 ? highlightedIndex : 0];
    if (card) pushCardSpotlight(card);
    return;
  }
  if (ev.key === "Escape") {
    cardSearchInput.blur();
  }
});

calloutHeadlineInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    if (ev.isComposing || ev.keyCode === 229) return;
    const target = matchState.spotlight || filteredCards[highlightedIndex >= 0 ? highlightedIndex : 0];
    if (target) {
      pushCardSpotlight(target);
    } else {
      matchState.headline = calloutHeadlineInput.value.trim();
      publishObsState();
    }
  }
});

pushSpotlightBtn.addEventListener("click", () => {
  const target = matchState.spotlight || filteredCards[highlightedIndex >= 0 ? highlightedIndex : 0];
  if (target) {
    pushCardSpotlight(target);
  } else {
    matchState.headline = calloutHeadlineInput.value.trim();
    publishObsState();
  }
});

clearSpotlightBtn.addEventListener("click", clearCardSpotlight);

for (const chip of filterChips) {
  chip.addEventListener("click", () => {
    activeFilter = chip.dataset.filter || "all";
    for (const c of filterChips) {
      const isAct = c === chip;
      c.classList.toggle("is-active", isAct);
      c.setAttribute("aria-pressed", String(isAct));
    }
    highlightedIndex = 0;
    applyCardSearch();
  });
}

catalogFileInput.addEventListener("change", () => {
  const file = catalogFileInput.files && catalogFileInput.files[0];
  if (!file) return;
  void file.text().then((txt) => {
    try {
      ingestCatalogDocument(JSON.parse(txt), file.name);
    } catch {
      setRelayStatus("error", "Invalid catalog JSON file");
    }
  });
});

// Scoreboard listeners
turnDecBtn.addEventListener("click", decrementTurn);
turnIncBtn.addEventListener("click", () => advanceTurn(false));
nextTurnBtn.addEventListener("click", () => advanceTurn(true));
activeP1Btn.addEventListener("click", () => setActivePlayer("p1"));
activeP2Btn.addEventListener("click", () => setActivePlayer("p2"));
timeToggleBtn.addEventListener("click", toggleTimeOfDay);

p1NameInput.addEventListener("input", () => {
  matchState.p1.label = p1NameInput.value.trim() || "Player 1";
  publishObsState();
});
p2NameInput.addEventListener("input", () => {
  matchState.p2.label = p2NameInput.value.trim() || "Player 2";
  publishObsState();
});

for (const side of ["p1", "p2"]) {
  byId(`${side}-life-dec`).addEventListener("click", () => adjustLife(side, -1));
  byId(`${side}-life-inc`).addEventListener("click", () => adjustLife(side, 1));
  byId(`${side}-souls-stand-dec`).addEventListener("click", () => adjustSoulsStanding(side, -1));
  byId(`${side}-souls-stand-inc`).addEventListener("click", () => adjustSoulsStanding(side, 1));
  byId(`${side}-souls-total-dec`).addEventListener("click", () => adjustSoulsTotal(side, -1));
  byId(`${side}-souls-total-inc`).addEventListener("click", () => adjustSoulsTotal(side, 1));
  byId(`${side}-pals-dec`).addEventListener("click", () => adjustPals(side, -1));
  byId(`${side}-pals-inc`).addEventListener("click", () => adjustPals(side, 1));
  byId(`${side}-grave-dec`).addEventListener("click", () => adjustGrave(side, -1));
  byId(`${side}-grave-inc`).addEventListener("click", () => adjustGrave(side, 1));

  const picker = document.querySelector(`.deck-color-picker[data-side="${side}"]`);
  if (picker) {
    for (const btn of picker.querySelectorAll(".color-tag-btn")) {
      btn.addEventListener("click", () => {
        const col = btn.dataset.color || "";
        const list = matchState[side].colors;
        const idx = list.indexOf(col);
        if (idx >= 0) {
          list.splice(idx, 1);
        } else {
          if (list.length >= 2) list.shift();
          list.push(col);
        }
        renderScoreboard();
        publishObsState();
      });
    }
  }
}

// OBS URL Builder listeners
for (const ctrl of [obsLayoutSelect, obsPositionSelect, obsBgSelect, obsCalloutSelect, obsShowBoardCheck]) {
  ctrl.addEventListener("change", syncObsBuilderUrls);
}
copyLocalObsBtn.addEventListener("click", () => {
  void copyWithFeedback(copyLocalObsBtn, obsLocalUrlInput.value, "Copy");
});
copyDockObsBtn.addEventListener("click", () => {
  void copyWithFeedback(copyDockObsBtn, obsDockUrlInput.value, "Copy");
});
copyHostedObsBtn.addEventListener("click", () => {
  void copyWithFeedback(copyHostedObsBtn, obsHostedUrlInput.value, "Copy");
});

// OBS WebSocket v5 & Scene Collection Export listeners
obsWs.addEventListener("state", (ev) => {
  renderObsWsState(ev.detail);
});
obsWs.addEventListener("record", (ev) => {
  if (!obsAutoRecordCheck.checked) return;
  const detail = ev.detail || {};
  if (detail.outputState === "OBS_WEBSOCKET_OUTPUT_STARTED" || (detail.outputActive && !recState.recording && !detail.outputState)) {
    startRecording({ reason: "OBS recording started" });
    showObsFeedback("OBS recording started — Boardcast match recorder synced to 00:00.");
  } else if (detail.outputState === "OBS_WEBSOCKET_OUTPUT_STOPPED" || (!detail.outputActive && recState.recording && !detail.outputState)) {
    stopRecording();
    showObsFeedback("OBS recording stopped — Boardcast match recorder stopped.");
  }
});

obsWsUrlInput.addEventListener("change", saveObsWsPrefs);
obsAutoRecordCheck.addEventListener("change", saveObsWsPrefs);

obsWsConnectBtn.addEventListener("click", () => {
  const st = obsWs.state.status;
  if (st === "connected" || st === "connecting" || st === "authenticating") {
    obsWs.disconnect();
    return;
  }
  saveObsWsPrefs();
  obsWs.connect(obsWsUrlInput.value.trim(), obsWsPasswordInput.value);
});

obsWsPasswordInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    saveObsWsPrefs();
    obsWs.connect(obsWsUrlInput.value.trim(), obsWsPasswordInput.value);
  }
});

obsWsRecordBtn.addEventListener("click", () => {
  if (!obsWs.connected) return;
  const action = obsWs.state.recordActive ? obsWs.stopRecord() : obsWs.startRecord();
  void action.catch((err) => {
    showObsFeedback(err instanceof Error ? err.message : "OBS record command failed");
  });
});

obsClipHighlightBtn.addEventListener("click", () => {
  void triggerClipHighlight();
});

downloadObsSceneBtn.addEventListener("click", downloadObsSceneCollection);

calibrationDetails.addEventListener("toggle", () => {
  if (calibrationDetails.open) {
    renderCalibrationFrame(true);
  }
});

// Calibration listeners
calCameraBtn.addEventListener("click", () => {
  void toggleCalibrationCamera();
});
calMediaInput.addEventListener("change", () => {
  const file = calMediaInput.files && calMediaInput.files[0];
  if (file) loadCalibrationMediaFile(file);
});
splitVerticalBtn.addEventListener("click", () => {
  calState.split = "vertical";
  syncCalibrationMeta();
  renderCalibrationFrame(true);
});
splitHorizontalBtn.addEventListener("click", () => {
  calState.split = "horizontal";
  syncCalibrationMeta();
  renderCalibrationFrame(true);
});
for (const pill of cornerPills) {
  pill.addEventListener("click", () => {
    calState.selectedCorner = Number.parseInt(pill.dataset.corner || "0", 10) || 0;
    syncCalibrationMeta();
    renderCalibrationFrame(true);
    calCanvas.focus();
  });
}
copyPerspectiveBtn.addEventListener("click", () => {
  void copyWithFeedback(copyPerspectiveBtn, perspectiveFlagInput.value, "Copy");
});
saveCalBtn.addEventListener("click", saveCalibrationToStorage);
resetCalBtn.addEventListener("click", () => {
  calState.corners = DEFAULT_CORNERS.map((pt) => [pt[0], pt[1]]);
  syncCalibrationMeta();
  renderCalibrationFrame(true);
});
testMatBtn.addEventListener("click", () => {
  stopCalibrationCamera();
  calState.sourceMode = "test";
  calSourceTagEl.textContent = "Test playmat";
  renderCalibrationFrame(true);
});

// Recording & Export listeners
headerRecordBtn.addEventListener("click", toggleRecording);
recordToggleBtn.addEventListener("click", toggleRecording);
clearLogBtn.addEventListener("click", () => {
  recState.entries = [];
  renderSessionLog();
});
headerExportBtn.addEventListener("click", downloadBoardcastJson);
exportBoardcastBtn.addEventListener("click", downloadBoardcastJson);

// Global Broadcast Keyboard Shortcuts (disabled while typing inside inputs)
window.addEventListener("keydown", (ev) => {
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (isTypingTarget(document.activeElement)) return;
  if (document.activeElement === calCanvas && ev.key.startsWith("Arrow")) return;

  const key = ev.key;
  if (key === "/") {
    ev.preventDefault();
    cardSearchInput.focus();
    cardSearchInput.select();
    return;
  }

  const lower = key.toLowerCase();
  if (lower === "q") {
    ev.preventDefault();
    adjustLife("p1", 1);
  } else if (lower === "a") {
    ev.preventDefault();
    adjustLife("p1", -1);
  } else if (lower === "w") {
    ev.preventDefault();
    adjustLife("p2", 1);
  } else if (lower === "s") {
    ev.preventDefault();
    adjustLife("p2", -1);
  } else if (lower === "t") {
    ev.preventDefault();
    advanceTurn(true);
  } else if (lower === "d") {
    ev.preventDefault();
    toggleTimeOfDay();
  } else if (lower === "c") {
    ev.preventDefault();
    clearCardSpotlight();
  }
});

window.addEventListener("beforeunload", () => {
  obsWs.disconnect();
  stopCalibrationCamera();
  if (calState.objectUrl) URL.revokeObjectURL(calState.objectUrl);
  if (recState.clockTimer !== null) window.clearInterval(recState.clockTimer);
  if (calState.rafId !== null) window.cancelAnimationFrame(calState.rafId);
  if (obsFeedbackTimer !== null) window.clearTimeout(obsFeedbackTimer);
});

// --- Initialization ---
loadObsWsPrefs();
renderObsWsState(obsWs.state);
loadCalibrationFromStorage();
syncCalibrationMeta();
renderCalibrationFrame(true);
renderScoreboard();
renderOnAirPreview();
renderSessionLog();
syncObsBuilderUrls();
subscribeExternalObsUpdates();
void loadCatalogAutomatically();
