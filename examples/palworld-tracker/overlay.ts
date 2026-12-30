// SPDX-License-Identifier: Apache-2.0
// Interactive OBS Broadcast Overlay & Palworld Match Tracker UI (`overlay.html`).
// Uses pure `document.createElement` + `textContent` (zero `innerHTML`).

import type { FrameEvidenceV1 } from "@tabletopcv/core";

import { buildBoardcastFromSnapshots } from "./boardcast.js";
import {
  createPalworldLiveTracker,
  type PalworldLiveHandle,
  type PalworldMatchSnapshot,
} from "./match-tracker.js";
import {
  layoutForSplit,
  parsePalworldDecklist,
  type PalworldCatalogCardMeta,
  type PalworldPlayerSide,
} from "./zones.js";

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

const statusBadge = byId<HTMLElement>("status-badge");
const cameraBtn = byId<HTMLButtonElement>("camera-btn");
const mediaInput = byId<HTMLInputElement>("media-input");
const timeBtn = byId<HTMLButtonElement>("time-btn");
const obsBtn = byId<HTMLButtonElement>("obs-btn");
const obsOverlayBtn = byId<HTMLButtonElement>("obs-overlay-btn");
const obsOverlayBar = byId<HTMLElement>("obs-overlay-bar");
const obsUrlInput = byId<HTMLInputElement>("obs-url-input");
const obsLayoutSelect = byId<HTMLSelectElement>("obs-layout-select");
const obsCopyUrlBtn = byId<HTMLButtonElement>("obs-copy-url-btn");
const obsPushNowBtn = byId<HTMLButtonElement>("obs-push-now-btn");
const obsOpenLink = byId<HTMLAnchorElement>("obs-open-link");
const exportBtn = byId<HTMLButtonElement>("export-btn");
const exportBoardcastBtn = byId<HTMLButtonElement>("export-boardcast-btn");
const videoEl = byId<HTMLVideoElement>("video");
const stillEl = byId<HTMLImageElement>("still");
const hudCanvas = byId<HTMLCanvasElement>("hud-canvas");
const stagePlaceholder = byId<HTMLElement>("stage-placeholder");
const spotlightIdEl = byId<HTMLElement>("spotlight-id");
const spotlightBody = byId<HTMLElement>("spotlight-body");
const decklistInput = byId<HTMLTextAreaElement>("decklist-input");
const applyDeckBtn = byId<HTMLButtonElement>("apply-deck-btn");
const eventCountEl = byId<HTMLElement>("event-count");
const eventListEl = byId<HTMLElement>("event-list");
const inferredTabP1 = byId<HTMLButtonElement>("inferred-tab-p1");
const inferredTabP2 = byId<HTMLButtonElement>("inferred-tab-p2");
const inferredDeckToggle = byId<HTMLButtonElement>("inferred-deck-toggle");
const inferredDeckBody = byId<HTMLElement>("inferred-deck-body");
const inferredDeckSummary = byId<HTMLElement>("inferred-deck-summary");
const inferredDeckListEl = byId<HTMLElement>("inferred-deck-list");
const copyDeckBtn = byId<HTMLButtonElement>("copy-deck-btn");
const openPwcLink = byId<HTMLAnchorElement>("open-pwc-link");
const p1NameInput = byId<HTMLInputElement>("p1-name");
const p2NameInput = byId<HTMLInputElement>("p2-name");

const params = new URLSearchParams(window.location.search);
if (params.get("transparent") === "1") {
  document.body.classList.add("obs-transparent");
}

const releaseUrl = params.get("release") || "/release/release.json";
const spatialUrl = params.get("spatial") || "/release/spatial.json";
const imagesBase = params.get("images") || "/images/";
const initialFile = params.get("file");

let liveHandle: PalworldLiveHandle | null = null;
let lastSnapshot: PalworldMatchSnapshot | null = null;
let lastOverlaySourceSize: { width: number; height: number } | null = null;
const recordedEvidence: FrameEvidenceV1[] = [];
const recordedSnapshots: PalworldMatchSnapshot[] = [];
const MAX_RECORDED_SNAPSHOTS = 3000;
let analysisCanvas: HTMLCanvasElement | null = null;
let analysisCtx: CanvasRenderingContext2D | null = null;
let loopTimer: number | null = null;
let busy = false;
let pendingSeekStep = false;
let lastDisplayedCardId: string | null = null;
let lastSpotlightCard: PalworldCatalogCardMeta | null = null;
let activeInferredSide: PalworldPlayerSide = "p1";
let copyFeedbackTimer: number | null = null;
let obsUrlCopyTimer: number | null = null;
let lastObsPostMs = 0;

const CALIBRATION_STORAGE_KEY = "tabletopcv:playmat-calibration";

interface SavedPlaymatCalibration {
  readonly split: "vertical" | "horizontal";
  readonly corners: readonly [
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
    readonly [number, number],
  ];
}

function readSavedPlaymatCalibration(): SavedPlaymatCalibration | null {
  try {
    const raw = window.localStorage.getItem(CALIBRATION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const split = parsed.split === "horizontal" ? "horizontal" : "vertical";
    const corners = parsed.corners;
    if (
      !Array.isArray(corners) ||
      corners.length !== 4 ||
      !corners.every(
        (pt) =>
          Array.isArray(pt) &&
          pt.length === 2 &&
          typeof pt[0] === "number" &&
          typeof pt[1] === "number" &&
          Number.isFinite(pt[0]) &&
          Number.isFinite(pt[1]),
      )
    ) {
      return null;
    }
    return {
      split,
      corners: [
        [corners[0][0], corners[0][1]],
        [corners[1][0], corners[1][1]],
        [corners[2][0], corners[2][1]],
        [corners[3][0], corners[3][1]],
      ],
    };
  } catch {
    return null;
  }
}

const savedCalibration = readSavedPlaymatCalibration();

const OBS_CHANNEL_NAME = "tabletopcv-obs-overlay";
const obsChannel: BroadcastChannel | null =
  typeof BroadcastChannel === "function" ? new BroadcastChannel(OBS_CHANNEL_NAME) : null;

function buildObsOverlayUrl(preview = false): string {
  const layout = obsLayoutSelect.value || "corner";
  const base =
    window.location.origin && window.location.origin !== "null"
      ? window.location.origin
      : "http://127.0.0.1:8766";
  const url = new URL("/obs", base);
  if (layout !== "corner") url.searchParams.set("layout", layout);
  if (preview) url.searchParams.set("bg", "dark");
  return url.toString();
}

function syncObsOverlayUrls(): void {
  obsUrlInput.value = buildObsOverlayUrl(false);
  obsOpenLink.href = buildObsOverlayUrl(true);
}

function publishTrackerObsState(opts: { force?: boolean; card?: PalworldCatalogCardMeta | null } = {}): void {
  const now = Date.now();
  if (!opts.force && now - lastObsPostMs < 350) return;
  lastObsPostMs = now;

  const snap = lastSnapshot;
  const spot = opts.card ?? snap?.featuredCard ?? lastSpotlightCard ?? null;
  const latestEv = snap && snap.recentEvents.length > 0 ? snap.recentEvents[snap.recentEvents.length - 1] : null;
  const p1Label = p1NameInput.value.trim() || snap?.p1.label || "Player 1";
  const p2Label = p2NameInput.value.trim() || snap?.p2.label || "Player 2";

  const payload = {
    source: "tracker",
    updatedAt: now,
    title: `${p1Label} vs ${p2Label}`,
    turnNumber: snap?.turnNumber ?? 1,
    activePlayer: snap?.activePlayer ?? "p1",
    timeOfDay: snap?.timeOfDay ?? "day",
    headline: latestEv?.summary ?? (spot ? spot.name : `${p1Label} vs ${p2Label}`),
    spotlight: spot
      ? {
          id: spot.id,
          name: spot.name,
          nameJp: spot.nameJp ?? null,
          kind: spot.kind,
          color: spot.color ?? null,
          cost: spot.cost ?? null,
          power: spot.power ?? null,
          durability: spot.durability ?? null,
          strike: spot.strike ?? null,
          elements: spot.elements ?? [],
          keywords: spot.keywords ?? [],
          lucky: Boolean(spot.lucky),
          quick: Boolean(spot.quick),
          rulesText: spot.rulesText ?? null,
          rarity: spot.rarity ?? null,
          art: spot.art ?? null,
          artUrl: spot.artUrl ?? null,
        }
      : null,
    board: {
      p1: {
        label: p1Label,
        life: 10,
        soulsStanding: snap?.p1.souls.standing ?? 0,
        soulsRested: snap?.p1.souls.rested ?? 0,
        soulsTotal: snap?.p1.souls.total ?? 0,
        pals: snap?.p1.pals.length ?? 0,
        structures: snap?.p1.structures.length ?? 0,
        grave: snap?.p1.graveyardSeen.length ?? 0,
        graveTop: snap?.p1.graveyardTop?.cardId ?? null,
      },
      p2: {
        label: p2Label,
        life: 10,
        soulsStanding: snap?.p2.souls.standing ?? 0,
        soulsRested: snap?.p2.souls.rested ?? 0,
        soulsTotal: snap?.p2.souls.total ?? 0,
        pals: snap?.p2.pals.length ?? 0,
        structures: snap?.p2.structures.length ?? 0,
        grave: snap?.p2.graveyardSeen.length ?? 0,
        graveTop: snap?.p2.graveyardTop?.cardId ?? null,
      },
    },
  };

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
    }).catch(() => {
      // Ignore if server does not expose /api/obs-state.
    });
  }
}

function setStatus(kind: "idle" | "ready" | "error", text: string): void {
  statusBadge.className = `status-text status-${kind}`;
  statusBadge.textContent = text;
}

function formatCardKind(kind: string): string {
  if (!kind) return "Card";
  return kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();
}

function clearEl(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function formatTime(sec: number): string {
  const whole = Math.max(0, Math.floor(sec));
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function renderSpotlight(card: PalworldCatalogCardMeta | null): void {
  if (!card) return;
  lastSpotlightCard = card;
  const changed = lastDisplayedCardId !== card.id;
  if (!changed) return;
  lastDisplayedCardId = card.id;
  spotlightIdEl.textContent = card.rarity ? `${card.id} · ${card.rarity}` : card.id;
  clearEl(spotlightBody);

  // Prefer local /images/<art> (served with CORP: cross-origin under COEP) before remote artUrl.
  const localSrc = card.art ? `${imagesBase}${card.art.replace(/^\/+/, "")}` : null;
  const fallbackSrc = card.artUrl && card.artUrl.startsWith("https://") ? card.artUrl : null;
  const imgSrc = localSrc || fallbackSrc || `${imagesBase}${encodeURIComponent(card.id)}.png`;
  const img = document.createElement("img");
  img.className = "spot-card-art";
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
  img.src = imgSrc;
  spotlightBody.appendChild(img);

  const title = document.createElement("div");
  title.className = "spot-title";
  title.textContent = card.name;
  spotlightBody.appendChild(title);

  if (card.nameJp && card.nameJp !== card.name) {
    const jp = document.createElement("div");
    jp.className = "spot-jp";
    jp.textContent = card.nameJp;
    spotlightBody.appendChild(jp);
  }

  const pills = document.createElement("div");
  pills.className = "spot-pills";
  const addPill = (txt: string): void => {
    const span = document.createElement("span");
    span.className = "spot-pill";
    span.textContent = txt;
    pills.appendChild(span);
  };
  addPill(formatCardKind(card.kind));
  if (card.color) addPill(card.color);
  if (card.cost !== null && card.cost !== undefined) addPill(`Cost ${card.cost}`);
  if (card.power !== null && card.power !== undefined) addPill(`Power ${card.power}`);
  if (card.durability !== null && card.durability !== undefined) addPill(`Durability ${card.durability}`);
  if (card.strike !== null && card.strike !== undefined) addPill(`Strike ${card.strike}`);
  if (card.lucky) addPill("Lucky");
  if (card.quick) addPill("Quick");
  for (const el of card.elements ?? []) addPill(el);
  for (const wk of card.workSuitability ?? []) addPill(wk);
  spotlightBody.appendChild(pills);

  if (card.rulesText) {
    const rules = document.createElement("p");
    rules.className = "spot-rules";
    rules.textContent = card.rulesText;
    spotlightBody.appendChild(rules);
  }

  if (card.palworldCenterUrl && card.palworldCenterUrl.startsWith("https://")) {
    const link = document.createElement("a");
    link.className = "spot-link";
    link.href = card.palworldCenterUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Open on PalworldCenter.com";
    spotlightBody.appendChild(link);
  }
  publishTrackerObsState({ force: true, card });
}

function pinCardInSpotlight(cardId: string, fallbackName?: string | null): void {
  liveHandle?.tracker.pinFeaturedCard(cardId);
  const cardMeta: PalworldCatalogCardMeta = liveHandle?.catalogMeta.get(cardId) ?? {
    id: cardId,
    name: fallbackName ?? cardId,
    kind: cardId.toUpperCase().includes("SOUL") ? "soul" : "pal",
  };
  renderSpotlight(cardMeta);
  publishTrackerObsState({ force: true, card: cardMeta });
}

function renderInferredDeck(snap: PalworldMatchSnapshot | null): void {
  inferredTabP1.classList.toggle("is-active", activeInferredSide === "p1");
  inferredTabP1.setAttribute("aria-pressed", String(activeInferredSide === "p1"));
  inferredTabP2.classList.toggle("is-active", activeInferredSide === "p2");
  inferredTabP2.setAttribute("aria-pressed", String(activeInferredSide === "p2"));

  clearEl(inferredDeckListEl);
  if (!snap) {
    inferredDeckSummary.textContent = "0 main · 0 soul";
    const empty = document.createElement("li");
    empty.className = "empty-note";
    empty.textContent = "Cards detected on the table will populate each player's inferred decklist.";
    inferredDeckListEl.appendChild(empty);
    copyDeckBtn.disabled = true;
    openPwcLink.removeAttribute("href");
    openPwcLink.setAttribute("aria-disabled", "true");
    openPwcLink.classList.add("is-disabled");
    return;
  }

  const player = snap[activeInferredSide];
  const deck = player.inferredDeck;
  inferredDeckSummary.textContent = `${deck.totalMainCopies} main · ${deck.totalSoulCopies} soul`;

  const entries = [...deck.main, ...deck.soul];
  if (entries.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty-note";
    empty.textContent = `No cards detected for ${player.label} yet.`;
    inferredDeckListEl.appendChild(empty);
  } else {
    for (const entry of entries) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "inferred-deck-item";
      btn.textContent = `${entry.count}x ${entry.name} (${entry.cardId})`;
      btn.addEventListener("click", () => {
        pinCardInSpotlight(entry.cardId, entry.name);
      });
      li.appendChild(btn);
      inferredDeckListEl.appendChild(li);
    }
  }

  copyDeckBtn.disabled = deck.textList.length === 0;
  if (deck.palworldCenterImportUrl && /^https?:\/\//i.test(deck.palworldCenterImportUrl)) {
    openPwcLink.href = deck.palworldCenterImportUrl;
    openPwcLink.removeAttribute("aria-disabled");
    openPwcLink.classList.remove("is-disabled");
  } else {
    openPwcLink.removeAttribute("href");
    openPwcLink.setAttribute("aria-disabled", "true");
    openPwcLink.classList.add("is-disabled");
  }
}

function renderSnapshot(snap: PalworldMatchSnapshot): void {
  lastSnapshot = snap;
  byId("p1-souls").textContent = `${snap.p1.souls.standing} ready · ${snap.p1.souls.rested} rest`;
  byId("p1-pals").textContent = `${snap.p1.palLimitUsed} / 5`;
  byId("p1-strike").textContent = String(snap.p1.standingStrike);
  byId("p1-structs").textContent = String(snap.p1.structures.length);
  byId("p1-deck").textContent = String(snap.p1.deckRemaining);

  byId("p2-souls").textContent = `${snap.p2.souls.standing} ready · ${snap.p2.souls.rested} rest`;
  byId("p2-pals").textContent = `${snap.p2.palLimitUsed} / 5`;
  byId("p2-strike").textContent = String(snap.p2.standingStrike);
  byId("p2-structs").textContent = String(snap.p2.structures.length);
  byId("p2-deck").textContent = String(snap.p2.deckRemaining);

  if (snap.featuredCard) {
    renderSpotlight(snap.featuredCard);
  }
  renderInferredDeck(snap);

  eventCountEl.textContent = `${snap.recentEvents.length} events`;
  clearEl(eventListEl);
  for (const ev of [...snap.recentEvents].reverse().slice(0, 40)) {
    const li = document.createElement("li");
    li.className = "event-row";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "event-item";
    const ts = document.createElement("span");
    ts.className = "event-time";
    ts.textContent = formatTime(ev.tSec);
    const txt = document.createElement("span");
    txt.className = "event-summary";
    txt.textContent = ev.summary;
    btn.appendChild(ts);
    btn.appendChild(txt);
    btn.addEventListener("click", () => {
      if (!videoEl.hidden && Number.isFinite(videoEl.duration)) {
        videoEl.currentTime = Math.max(0, Math.min(videoEl.duration, ev.tSec));
      }
      if (ev.cardId) {
        pinCardInSpotlight(ev.cardId, ev.cardName);
      }
    });
    li.appendChild(btn);
    eventListEl.appendChild(li);
  }
  publishTrackerObsState();
}

function drawOverlay(snap: PalworldMatchSnapshot, sourceWidth: number, sourceHeight: number): void {
  lastOverlaySourceSize = { width: sourceWidth, height: sourceHeight };
  const canvasRect = hudCanvas.getBoundingClientRect();
  if (canvasRect.width <= 0 || canvasRect.height <= 0) return;
  hudCanvas.width = Math.round(canvasRect.width);
  hudCanvas.height = Math.round(canvasRect.height);
  const ctx = hudCanvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, hudCanvas.width, hudCanvas.height);

  const mediaEl = !stillEl.hidden ? stillEl : !videoEl.hidden ? videoEl : null;
  const mediaRect = mediaEl ? mediaEl.getBoundingClientRect() : canvasRect;
  const drawW = mediaRect.width > 0 ? mediaRect.width : canvasRect.width;
  const drawH = mediaRect.height > 0 ? mediaRect.height : canvasRect.height;
  const ox = mediaRect.width > 0 ? mediaRect.left - canvasRect.left : 0;
  const oy = mediaRect.height > 0 ? mediaRect.top - canvasRect.top : 0;
  const sx = drawW / Math.max(1, sourceWidth);
  const sy = drawH / Math.max(1, sourceHeight);

  if (savedCalibration) {
    const c = savedCalibration.corners;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(ox + c[0][0] * drawW, oy + c[0][1] * drawH);
    ctx.lineTo(ox + c[1][0] * drawW, oy + c[1][1] * drawH);
    ctx.lineTo(ox + c[2][0] * drawW, oy + c[2][1] * drawH);
    ctx.lineTo(ox + c[3][0] * drawW, oy + c[3][1] * drawH);
    ctx.closePath();
    ctx.strokeStyle = "rgba(245, 242, 235, 0.35)";
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.stroke();
    ctx.restore();
  }

  const allTracks = [
    ...snap.p1.pals,
    ...snap.p1.structures,
    ...snap.p1.gears,
    ...snap.p1.souls.tracks,
    ...snap.p2.pals,
    ...snap.p2.structures,
    ...snap.p2.gears,
    ...snap.p2.souls.tracks,
  ];
  for (const t of allTracks) {
    ctx.strokeStyle = t.side === "p1" ? "#60a5fa" : "#e57373";
    ctx.lineWidth = t.orientation === "rest" ? 2 : 2.5;
    ctx.setLineDash(t.orientation === "rest" ? [5, 3] : []);

    let labelX = ox + t.box[0] * sx;
    let labelY = oy + t.box[1] * sy;
    if (t.quad) {
      const q = t.quad;
      ctx.beginPath();
      ctx.moveTo(ox + q[0][0] * sx, oy + q[0][1] * sy);
      ctx.lineTo(ox + q[1][0] * sx, oy + q[1][1] * sy);
      ctx.lineTo(ox + q[2][0] * sx, oy + q[2][1] * sy);
      ctx.lineTo(ox + q[3][0] * sx, oy + q[3][1] * sy);
      ctx.closePath();
      ctx.stroke();
      labelX = ox + Math.min(q[0][0], q[1][0], q[2][0], q[3][0]) * sx;
      labelY = oy + Math.min(q[0][1], q[1][1], q[2][1], q[3][1]) * sy;
    } else {
      const x = ox + t.box[0] * sx;
      const y = oy + t.box[1] * sy;
      const w = t.box[2] * sx;
      const h = t.box[3] * sy;
      ctx.strokeRect(x, y, w, h);
    }
    ctx.setLineDash([]);

    const label = t.kind === "soul" ? (t.orientation === "rest" ? "Soul (Rest)" : "Soul") : t.name;
    ctx.font = "500 12px Geist, -apple-system, sans-serif";
    const tw = ctx.measureText(label).width + 12;
    ctx.fillStyle = "rgba(12, 13, 15, 0.88)";
    ctx.fillRect(labelX, Math.max(0, labelY - 20), tw, 18);
    ctx.fillStyle = "#f5f2eb";
    ctx.fillText(label, labelX + 6, Math.max(13, labelY - 6));
  }
}

async function stepVideoFrame(allowPaused = false): Promise<void> {
  if (!liveHandle || videoEl.hidden || (!allowPaused && videoEl.paused) || videoEl.videoWidth === 0) return;
  if (busy) {
    if (allowPaused) pendingSeekStep = true;
    return;
  }
  busy = true;
  try {
    if (!analysisCanvas) {
      analysisCanvas = document.createElement("canvas");
      analysisCtx = analysisCanvas.getContext("2d", { willReadFrequently: true });
    }
    if (!analysisCtx) return;
    const tSec = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : performance.now() / 1000;
    const res = await liveHandle.pushVideo(videoEl, analysisCanvas, analysisCtx, tSec);
    if (res) {
      recordedEvidence.push(res.evidence);
      recordedSnapshots.push(res.snapshot);
      if (recordedSnapshots.length > MAX_RECORDED_SNAPSHOTS) {
        recordedSnapshots.splice(0, recordedSnapshots.length - MAX_RECORDED_SNAPSHOTS);
      }
      renderSnapshot(res.snapshot);
      drawOverlay(res.snapshot, analysisCanvas.width, analysisCanvas.height);
    }
  } finally {
    busy = false;
    if (pendingSeekStep) {
      pendingSeekStep = false;
      void stepVideoFrame(true);
    }
  }
}

async function analyzeStillImage(img: HTMLImageElement): Promise<void> {
  if (!liveHandle || img.naturalWidth === 0) return;
  if (!analysisCanvas) {
    analysisCanvas = document.createElement("canvas");
    analysisCtx = analysisCanvas.getContext("2d", { willReadFrequently: true });
  }
  if (!analysisCtx) return;
  analysisCanvas.width = img.naturalWidth;
  analysisCanvas.height = img.naturalHeight;
  analysisCtx.drawImage(img, 0, 0);
  const frame = analysisCtx.getImageData(0, 0, img.naturalWidth, img.naturalHeight);
  // Step BoardGraph twice on a static still image so tracks promote from TENTATIVE -> VISIBLE.
  await liveHandle.pushFrame(frame, 0);
  const res = await liveHandle.pushFrame(frame, 0.5);
  recordedEvidence.push(res.evidence);
  recordedSnapshots.push(res.snapshot);
  renderSnapshot(res.snapshot);
  drawOverlay(res.snapshot, img.naturalWidth, img.naturalHeight);
  window.requestAnimationFrame(() => {
    if (lastSnapshot && lastOverlaySourceSize) {
      drawOverlay(lastSnapshot, lastOverlaySourceSize.width, lastOverlaySourceSize.height);
    }
  });
}

async function isImageMediaUrl(url: string): Promise<boolean> {
  if (/\.(png|jpe?g|webp|gif|avif)(?:[?#].*)?$/i.test(url)) return true;
  if (/\.(mp4|webm|mov|m4v)(?:[?#].*)?$/i.test(url)) return false;
  try {
    const resp = await fetch(url, { method: "HEAD" });
    const ct = resp.headers.get("content-type") ?? "";
    if (ct.startsWith("image/")) return true;
  } catch {
    // fall back to video handling
  }
  return false;
}

function startVideoLoop(): void {
  if (loopTimer !== null) window.clearInterval(loopTimer);
  loopTimer = window.setInterval(() => {
    void stepVideoFrame();
  }, 500);
}

async function init(): Promise<void> {
  try {
    liveHandle = await createPalworldLiveTracker({
      releaseUrl,
      spatialUrl,
      wasmPaths: "/ort/",
      p1Label: p1NameInput.value,
      p2Label: p2NameInput.value,
      ...(savedCalibration ? { layout: layoutForSplit(savedCalibration.split) } : {}),
    });
    const calSuffix = savedCalibration ? ` · ${savedCalibration.split} mat` : "";
    setStatus(
      "ready",
      `Ready · ${liveHandle.loaded.release.game} (${liveHandle.loaded.release.catalog.cardCount} cards${calSuffix})`,
    );
    if (initialFile) {
      stagePlaceholder.hidden = true;
      if (await isImageMediaUrl(initialFile)) {
        stillEl.hidden = false;
        videoEl.hidden = true;
        stillEl.onload = () => void analyzeStillImage(stillEl);
        stillEl.src = initialFile;
      } else {
        videoEl.hidden = false;
        stillEl.hidden = true;
        videoEl.src = initialFile;
        startVideoLoop();
      }
    }
  } catch (err) {
    setStatus("error", `Load failed: ${String(err)}`);
  }
}

async function startCamera(): Promise<void> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    stagePlaceholder.hidden = true;
    stillEl.hidden = true;
    videoEl.hidden = false;
    videoEl.srcObject = stream;
    await videoEl.play();
    startVideoLoop();
  } catch (err) {
    setStatus("error", `Camera error: ${String(err)}`);
  }
}

cameraBtn.addEventListener("click", () => {
  void startCamera();
});

videoEl.addEventListener("seeked", () => {
  if (videoEl.paused) {
    void stepVideoFrame(true);
  }
});

inferredTabP1.addEventListener("click", () => {
  activeInferredSide = "p1";
  renderInferredDeck(lastSnapshot);
});

inferredTabP2.addEventListener("click", () => {
  activeInferredSide = "p2";
  renderInferredDeck(lastSnapshot);
});

inferredDeckToggle.addEventListener("click", () => {
  const nextHidden = !inferredDeckBody.hidden;
  inferredDeckBody.hidden = nextHidden;
  inferredDeckToggle.setAttribute("aria-expanded", String(!nextHidden));
  inferredDeckToggle.textContent = nextHidden ? "Show" : "Hide";
});

async function copyInferredDeckList(): Promise<void> {
  const deck = lastSnapshot?.[activeInferredSide].inferredDeck;
  if (!deck || !deck.textList) return;
  try {
    await navigator.clipboard.writeText(deck.textList);
    copyDeckBtn.textContent = "Copied";
    if (copyFeedbackTimer !== null) window.clearTimeout(copyFeedbackTimer);
    copyFeedbackTimer = window.setTimeout(() => {
      copyDeckBtn.textContent = "Copy list";
      copyFeedbackTimer = null;
    }, 1500);
  } catch (err) {
    setStatus("error", `Clipboard error: ${String(err)}`);
  }
}

copyDeckBtn.addEventListener("click", () => {
  void copyInferredDeckList();
});

openPwcLink.addEventListener("click", (ev) => {
  if (openPwcLink.getAttribute("aria-disabled") === "true" || !openPwcLink.getAttribute("href")) {
    ev.preventDefault();
  }
});

mediaInput.addEventListener("change", () => {
  const file = mediaInput.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  stagePlaceholder.hidden = true;
  if (file.type.startsWith("image/")) {
    videoEl.hidden = true;
    stillEl.hidden = false;
    stillEl.onload = () => void analyzeStillImage(stillEl);
    stillEl.src = url;
  } else {
    stillEl.hidden = true;
    videoEl.hidden = false;
    videoEl.srcObject = null;
    videoEl.src = url;
    void videoEl.play();
    startVideoLoop();
  }
});

timeBtn.addEventListener("click", () => {
  if (!liveHandle) return;
  const next = liveHandle.tracker.toggleTimeOfDay();
  timeBtn.textContent = next === "day" ? "Day" : "Night";
});

obsBtn.addEventListener("click", () => {
  document.body.classList.toggle("obs-transparent");
});

obsOverlayBtn.addEventListener("click", () => {
  const nextVisible = obsOverlayBar.hidden;
  obsOverlayBar.hidden = !nextVisible;
  obsOverlayBtn.setAttribute("aria-expanded", String(nextVisible));
  syncObsOverlayUrls();
  publishTrackerObsState({ force: true });
});

obsLayoutSelect.addEventListener("change", () => {
  syncObsOverlayUrls();
});

obsCopyUrlBtn.addEventListener("click", () => {
  syncObsOverlayUrls();
  publishTrackerObsState({ force: true });
  void navigator.clipboard
    .writeText(obsUrlInput.value)
    .then(() => {
      obsCopyUrlBtn.textContent = "Copied URL";
      if (obsUrlCopyTimer !== null) window.clearTimeout(obsUrlCopyTimer);
      obsUrlCopyTimer = window.setTimeout(() => {
        obsCopyUrlBtn.textContent = "Copy OBS URL";
        obsUrlCopyTimer = null;
      }, 1500);
    })
    .catch((err) => {
      setStatus("error", `Clipboard error: ${String(err)}`);
    });
});

obsPushNowBtn.addEventListener("click", () => {
  publishTrackerObsState({ force: true });
  setStatus("ready", "Pushed live state to OBS Overlay");
});

syncObsOverlayUrls();

applyDeckBtn.addEventListener("click", () => {
  if (!liveHandle) return;
  const parsed = parsePalworldDecklist(decklistInput.value);
  liveHandle.setDecklist(parsed.allIds);
  setStatus("ready", `Deck prior active (${parsed.allIds.length} cards)`);
});

exportBtn.addEventListener("click", () => {
  const payload = {
    game: "palworld",
    exportedAt: new Date().toISOString(),
    frames: recordedEvidence,
    latestBoard: lastSnapshot,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `palworld-match-timeline-${Date.now()}.json`;
  a.click();
});

exportBoardcastBtn.addEventListener("click", () => {
  const p1Label = p1NameInput.value.trim() || "Player 1";
  const p2Label = p2NameInput.value.trim() || "Player 2";
  const sourceVideoUrl =
    !videoEl.hidden && initialFile && /^(?:https?:\/\/|\/[^/])/i.test(initialFile)
      ? initialFile
      : undefined;
  const boardcast = buildBoardcastFromSnapshots(recordedSnapshots, {
    id: `palworld-live-${Date.now()}`,
    title: `${p1Label} vs ${p2Label}`,
    p1Label,
    p2Label,
    ...(liveHandle ? { catalogMeta: liveHandle.catalogMeta } : {}),
    source: {
      type: sourceVideoUrl ? "video" : "frames",
      ...(sourceVideoUrl ? { videoUrl: sourceVideoUrl } : {}),
    },
  });
  const blob = new Blob([JSON.stringify(boardcast, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `palworld-boardcast-${Date.now()}.json`;
  a.click();
});

for (const [id, side, delta] of [
  ["p1-deck-dec", "p1", -1],
  ["p1-deck-inc", "p1", 1],
  ["p2-deck-dec", "p2", -1],
  ["p2-deck-inc", "p2", 1],
] as const) {
  byId(id).addEventListener("click", () => {
    if (!liveHandle) return;
    const n = liveHandle.tracker.adjustDeckRemaining(side, delta);
    byId(`${side}-deck`).textContent = String(n);
  });
}

p1NameInput.addEventListener("change", () => liveHandle?.tracker.setPlayerNames(p1NameInput.value, p2NameInput.value));
p2NameInput.addEventListener("change", () => liveHandle?.tracker.setPlayerNames(p1NameInput.value, p2NameInput.value));

if (typeof ResizeObserver === "function") {
  const redraw = () => {
    if (lastSnapshot && lastOverlaySourceSize) {
      drawOverlay(lastSnapshot, lastOverlaySourceSize.width, lastOverlaySourceSize.height);
    }
  };
  const ro = new ResizeObserver(redraw);
  ro.observe(hudCanvas);
  ro.observe(stillEl);
  ro.observe(videoEl);
}

void init();
