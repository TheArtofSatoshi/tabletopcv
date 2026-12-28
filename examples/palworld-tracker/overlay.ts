// SPDX-License-Identifier: Apache-2.0
// Interactive OBS Broadcast Overlay & Palworld Match Tracker UI (`overlay.html`).
// Uses pure `document.createElement` + `textContent` (zero `innerHTML`).

import type { FrameEvidenceV1 } from "@tabletopcv/core";

import {
  createPalworldLiveTracker,
  type PalworldLiveHandle,
  type PalworldMatchSnapshot,
} from "./match-tracker.js";
import { parsePalworldDecklist, type PalworldCatalogCardMeta } from "./zones.js";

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
const exportBtn = byId<HTMLButtonElement>("export-btn");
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
const recordedEvidence: FrameEvidenceV1[] = [];
let analysisCanvas: HTMLCanvasElement | null = null;
let analysisCtx: CanvasRenderingContext2D | null = null;
let loopTimer: number | null = null;
let busy = false;
let lastDisplayedCardId: string | null = null;

function setStatus(kind: "idle" | "ready" | "error", text: string): void {
  statusBadge.className = `pill pill-${kind}`;
  statusBadge.textContent = text;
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
  if (lastDisplayedCardId === card.id) return;
  lastDisplayedCardId = card.id;
  spotlightIdEl.textContent = card.rarity ? `${card.id} · ${card.rarity}` : card.id;
  clearEl(spotlightBody);

  // Prefer local images base if serving local card images, falling back to card.artUrl.
  const imgSrc = card.artUrl || `${imagesBase}${encodeURIComponent(card.id)}.png`;
  const img = document.createElement("img");
  img.className = "spot-card-art";
  img.alt = card.name;
  img.referrerPolicy = "no-referrer";
  img.addEventListener("error", () => {
    img.hidden = true;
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
  addPill(card.kind.toUpperCase());
  if (card.color) addPill(card.color);
  if (card.cost !== null && card.cost !== undefined) addPill(`◇ ${card.cost}`);
  if (card.power !== null && card.power !== undefined) addPill(`PWR ${card.power}`);
  if (card.durability !== null && card.durability !== undefined) addPill(`DUR ${card.durability}`);
  if (card.strike !== null && card.strike !== undefined) addPill(`STR ${card.strike}`);
  if (card.lucky) addPill("☆ Lucky");
  if (card.quick) addPill("⚡ Quick");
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
    link.textContent = "Open on PalworldCenter.com ↗";
    spotlightBody.appendChild(link);
  }
}

function renderSnapshot(snap: PalworldMatchSnapshot): void {
  lastSnapshot = snap;
  byId("p1-souls").textContent = `${snap.p1.souls.standing} ready / ${snap.p1.souls.rested} rest`;
  byId("p1-pals").textContent = `${snap.p1.palLimitUsed} / 5`;
  byId("p1-strike").textContent = String(snap.p1.standingStrike);
  byId("p1-structs").textContent = String(snap.p1.structures.length);
  byId("p1-deck").textContent = String(snap.p1.deckRemaining);

  byId("p2-souls").textContent = `${snap.p2.souls.standing} ready / ${snap.p2.souls.rested} rest`;
  byId("p2-pals").textContent = `${snap.p2.palLimitUsed} / 5`;
  byId("p2-strike").textContent = String(snap.p2.standingStrike);
  byId("p2-structs").textContent = String(snap.p2.structures.length);
  byId("p2-deck").textContent = String(snap.p2.deckRemaining);

  if (snap.featuredCard) {
    renderSpotlight(snap.featuredCard);
  }

  eventCountEl.textContent = `${snap.recentEvents.length} events`;
  clearEl(eventListEl);
  for (const ev of [...snap.recentEvents].reverse().slice(0, 40)) {
    const li = document.createElement("li");
    li.className = "event-item";
    const ts = document.createElement("span");
    ts.className = "event-time";
    ts.textContent = formatTime(ev.tSec);
    const txt = document.createElement("span");
    txt.textContent = ev.summary;
    li.appendChild(ts);
    li.appendChild(txt);
    eventListEl.appendChild(li);
  }
}

function drawOverlay(snap: PalworldMatchSnapshot, sourceWidth: number, sourceHeight: number): void {
  const rect = hudCanvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  hudCanvas.width = Math.round(rect.width);
  hudCanvas.height = Math.round(rect.height);
  const ctx = hudCanvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, hudCanvas.width, hudCanvas.height);

  const sx = hudCanvas.width / Math.max(1, sourceWidth);
  const sy = hudCanvas.height / Math.max(1, sourceHeight);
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
    const x = t.box[0] * sx;
    const y = t.box[1] * sy;
    const w = t.box[2] * sx;
    const h = t.box[3] * sy;
    ctx.strokeStyle = t.side === "p1" ? "#38bdf8" : "#f87171";
    ctx.lineWidth = t.orientation === "rest" ? 2 : 2.5;
    ctx.setLineDash(t.orientation === "rest" ? [5, 3] : []);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);

    const label = t.kind === "soul" ? (t.orientation === "rest" ? "Soul (Rest)" : "Soul") : t.name;
    ctx.font = "600 11px Inter, system-ui, sans-serif";
    const tw = ctx.measureText(label).width + 10;
    ctx.fillStyle = "rgba(11, 14, 20, 0.85)";
    ctx.fillRect(x, Math.max(0, y - 18), tw, 17);
    ctx.fillStyle = "#f1f5f9";
    ctx.fillText(label, x + 5, Math.max(12, y - 5));
  }
}

async function stepVideoFrame(): Promise<void> {
  if (!liveHandle || busy || videoEl.hidden || videoEl.paused || videoEl.videoWidth === 0) return;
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
      renderSnapshot(res.snapshot);
      drawOverlay(res.snapshot, analysisCanvas.width, analysisCanvas.height);
    }
  } finally {
    busy = false;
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
  const res = await liveHandle.pushFrame(frame, 0);
  recordedEvidence.push(res.evidence);
  renderSnapshot(res.snapshot);
  drawOverlay(res.snapshot, img.naturalWidth, img.naturalHeight);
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
    });
    setStatus(
      "ready",
      `Ready · ${liveHandle.loaded.release.game} (${liveHandle.loaded.release.catalog.cardCount} cards)`,
    );
    if (initialFile) {
      stagePlaceholder.hidden = true;
      if (/\.(png|jpe?g|webp)$/i.test(initialFile)) {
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

cameraBtn.addEventListener("click", async () => {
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

void init();
