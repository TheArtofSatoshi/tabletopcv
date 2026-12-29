// SPDX-License-Identifier: Apache-2.0
// Standalone Interactive Palworld Boardcast Replay Dashboard (`boardcast.html`).
// Synchronizes YouTube IFrame / local `<video>` playback with card-thumbnail turn chips,
// intra-turn play-by-play stepping, SVG targeting/combat/assignment arrows, KO overlays,
// live pre-fork Life adjusters, multi-match library switching, Card Inspector Spotlight,
// inferred decklists, and per-turn `PWCF.` Fork-Turn-to-Play links.
// Uses pure `document.createElement` + `document.createElementNS` + `textContent` (zero `innerHTML`).

import {
  buildTurnForkCodes,
  type BoardcastActionTarget,
  type BoardcastEvent,
  type BoardcastGearCard,
  type BoardcastPalCard,
  type BoardcastSideBoard,
  type BoardcastStep,
  type BoardcastStructureCard,
  type BoardcastTurn,
  type PalworldBoardcastV1,
} from "./boardcast.js";
import type { PalworldCatalogCardMeta, PalworldOrientation, PalworldPlayerSide } from "./zones.js";

interface LibraryEntry {
  readonly id: string;
  readonly title: string;
  readonly event?: string | null;
  readonly turns?: number;
  readonly dataUrl: string;
}

type EditableCardZone = "pal" | "structure" | "gear";

interface SelectedCardSlot {
  readonly side: PalworldPlayerSide;
  readonly zone: EditableCardZone;
  readonly index: number;
}

type EditableBoardcastStep = BoardcastStep & {
  readonly casterNote?: string;
};

type EditableBoardcastEvent = BoardcastEvent & {
  readonly casterNote?: string;
};

interface KeyMoment {
  readonly turnIndex: number;
  readonly turnNumber: number;
  readonly stepIndex: number;
  readonly side: PalworldPlayerSide;
  readonly isKo: boolean;
  readonly tag: string;
  readonly tSec: number;
  readonly tooltip: string;
  readonly score: number;
}

type BoardcastDeckColorsMap = {
  readonly deckColors?: {
    readonly p1?: readonly string[];
    readonly p2?: readonly string[];
  };
};

type CardSlotMutation =
  | { readonly kind: "replace"; readonly cardId: string }
  | { readonly kind: "orientation"; readonly orientation: PalworldOrientation }
  | { readonly kind: "damage"; readonly damageTaken: number }
  | { readonly kind: "remove" };

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

const matchTitleEl = byId<HTMLElement>("match-title");
const matchEventEl = byId<HTMLElement>("match-event");
const libraryWrapEl = byId<HTMLElement>("library-wrap");
const librarySelectEl = byId<HTMLSelectElement>("library-select");
const statusBadge = byId<HTMLElement>("status-badge");
const boardcastFileInput = byId<HTMLInputElement>("boardcast-file");
const editModeBtn = byId<HTMLButtonElement>("edit-mode-btn");
const exportJsonBtn = byId<HTMLButtonElement>("export-json-btn");
const flipBtn = byId<HTMLButtonElement>("flip-btn");
const flipBtnLabel = byId<HTMLElement>("flip-btn-label");
const obsOverlayBtn = byId<HTMLButtonElement>("obs-overlay-btn");
const obsOverlayBar = byId<HTMLElement>("obs-overlay-bar");
const obsUrlInput = byId<HTMLInputElement>("obs-url-input");
const obsLayoutSelect = byId<HTMLSelectElement>("obs-layout-select");
const obsCopyUrlBtn = byId<HTMLButtonElement>("obs-copy-url-btn");
const obsPushNowBtn = byId<HTMLButtonElement>("obs-push-now-btn");
const obsOpenLink = byId<HTMLAnchorElement>("obs-open-link");
const editorBarEl = byId<HTMLFormElement>("editor-bar");
const editTitleInput = byId<HTMLInputElement>("edit-title");
const editEventInput = byId<HTMLInputElement>("edit-event");
const editP1Input = byId<HTMLInputElement>("edit-p1");
const editP2Input = byId<HTMLInputElement>("edit-p2");
const editLifeScopeLabelEl = byId<HTMLElement>("edit-life-scope-label");
const editP1LifeDecBtn = byId<HTMLButtonElement>("edit-p1-life-dec");
const editP1LifeValEl = byId<HTMLElement>("edit-p1-life-val");
const editP1LifeIncBtn = byId<HTMLButtonElement>("edit-p1-life-inc");
const editP2LifeDecBtn = byId<HTMLButtonElement>("edit-p2-life-dec");
const editP2LifeValEl = byId<HTMLElement>("edit-p2-life-val");
const editP2LifeIncBtn = byId<HTMLButtonElement>("edit-p2-life-inc");
const editLifeCarryCheckbox = byId<HTMLInputElement>("edit-life-carry");
const editorDirtyStatusEl = byId<HTMLElement>("editor-dirty-status");
const editorResetBtn = byId<HTMLButtonElement>("editor-reset-btn");
const editorExportBtn = byId<HTMLButtonElement>("editor-export-btn");
const turnReadoutEl = byId<HTMLElement>("turn-readout");
const prevTurnBtn = byId<HTMLButtonElement>("prev-turn-btn");
const nextTurnBtn = byId<HTMLButtonElement>("next-turn-btn");
const turnStripEl = byId<HTMLOListElement>("turn-strip");
const keyMomentsBarEl = byId<HTMLElement>("key-moments-bar");
const keyMomentsListEl = byId<HTMLElement>("key-moments-list");
const sourceBadge = byId<HTMLElement>("source-badge");
const streamClockEl = byId<HTMLElement>("stream-clock");
const syncBtn = byId<HTMLButtonElement>("sync-btn");
const ytIframe = byId<HTMLIFrameElement>("yt-iframe");
const localVideo = byId<HTMLVideoElement>("local-video");
const videoPlaceholder = byId<HTMLElement>("video-placeholder");
const videoPlaceholderTitle = byId<HTMLElement>("video-placeholder-title");
const videoPlaceholderSub = byId<HTMLElement>("video-placeholder-sub");
const localVideoInput = byId<HTMLInputElement>("local-video-input");
const playCalloutEl = byId<HTMLElement>("play-callout");
const calloutStepBadgeEl = byId<HTMLElement>("callout-step-badge");
const calloutTimeEl = byId<HTMLElement>("callout-time");
const prevStepBtn = byId<HTMLButtonElement>("prev-step-btn");
const nextStepBtn = byId<HTMLButtonElement>("next-step-btn");
const copyPlayLinkBtn = byId<HTMLButtonElement>("copy-play-link-btn");
const copyPlayLinkLabelEl = byId<HTMLElement>("copy-play-link-label");
const calloutBodyEl = byId<HTMLElement>("callout-body");
const forkTurnMetaEl = byId<HTMLElement>("fork-turn-meta");
const forkP1Link = byId<HTMLAnchorElement>("fork-p1-link");
const forkP2Link = byId<HTMLAnchorElement>("fork-p2-link");
const copyForkBtn = byId<HTMLButtonElement>("copy-fork-btn");
const boardTurnPill = byId<HTMLElement>("board-turn-pill");
const boardTimePill = byId<HTMLElement>("board-time-pill");
const mirrorBoardEl = byId<HTMLElement>("mirror-board");
const topSideBoardEl = byId<HTMLElement>("top-side-board");
const bottomSideBoardEl = byId<HTMLElement>("bottom-side-board");
const dividerLabelEl = byId<HTMLElement>("divider-label");
const arrowLegendEl = byId<HTMLElement>("arrow-legend");
const boardArrowLayer = document.getElementById("board-arrow-layer") as SVGSVGElement | null;
const eventsScopeTurnBtn = byId<HTMLButtonElement>("events-scope-turn");
const eventsScopeAllBtn = byId<HTMLButtonElement>("events-scope-all");
const eventCountEl = byId<HTMLElement>("event-count");
const eventLogEl = byId<HTMLUListElement>("event-log");
const spotlightIdEl = byId<HTMLElement>("spotlight-id");
const spotlightBody = byId<HTMLElement>("spotlight-body");
const deckTabP1 = byId<HTMLButtonElement>("deck-tab-p1");
const deckTabP2 = byId<HTMLButtonElement>("deck-tab-p2");
const deckPlayerNameEl = byId<HTMLElement>("deck-player-name");
const deckColorTagsEl = byId<HTMLElement>("deck-color-tags");
const deckSummaryEl = byId<HTMLElement>("deck-summary");
const deckListEl = byId<HTMLUListElement>("deck-list");
const copyDeckBtn = byId<HTMLButtonElement>("copy-deck-btn");
const copyPwcBtn = byId<HTMLButtonElement>("copy-pwc-btn");
const openDeckLink = byId<HTMLAnchorElement>("open-deck-link");
const srAnnouncer = byId<HTMLElement>("sr-announcer");

const params = new URLSearchParams(window.location.search);
const imagesBase = (params.get("images") || "/images/").replace(/\/?$/, "/");
const initialDataUrl = params.get("data");
const initialVideoOverride = params.get("video");
const initialMatchParam = params.get("match")?.trim() || null;
const initialTurnParam = Number.parseInt(params.get("turn") ?? "", 10);
const initialStepParam = Number.parseInt(params.get("step") ?? "", 10);

let currentBoardcast: PalworldBoardcastV1 | null = null;
let originalBoardcast: PalworldBoardcastV1 | null = null;
let libraryMatches: LibraryEntry[] = [];
let activeMatchSlug: string | null = null;
let pendingInitialTurn: number | null =
  Number.isInteger(initialTurnParam) && initialTurnParam >= 1 ? initialTurnParam : null;
let pendingInitialStep: number | null =
  Number.isInteger(initialStepParam) && initialStepParam >= 1 ? initialStepParam : null;
let activeTurnIndex = 0;
let activeStepIndex = -1; // -1 = turn overview; 0..steps.length-1 = specific intra-turn play
let perspectiveFlipped = false; // false => P1 bottom / P2 top; true => P2 bottom / P1 top
let autoFollow = true;
let eventScope: "turn" | "all" = "turn";
let activeDeckSide: PalworldPlayerSide = "p1";
let selectedCardId: string | null = null;
let pinnedCardId: string | null = null;
let editMode = false;
let hasUnsavedEdits = false;
let selectedSlot: SelectedCardSlot | null = null;

// Explicit user Life override markers so "Apply Life to remaining turns" stops cleanly
// at any later turn/step the user explicitly dialed in.
const explicitTurnLifeOverrides = new Map<number, { p1?: number; p2?: number }>();
const explicitStepLifeOverrides = new Map<string, { p1?: number; p2?: number }>();
const OBS_CHANNEL_NAME = "tabletopcv-obs-overlay";
const obsChannel: BroadcastChannel | null =
  typeof BroadcastChannel === "function" ? new BroadcastChannel(OBS_CHANNEL_NAME) : null;
let currentForkCodes: { forkP1Code: string; forkP2Code: string; forkP1Url: string; forkP2Url: string } | null = null;

// Stream sync state
let activeStreamMode: "none" | "youtube" | "video" = "none";
let ytReady = false;
let ytHandshakeTimer: number | null = null;
let pendingYtSeekSec: number | null = null;
let ignoreVideoSyncUntilMs = 0;
let currentStreamSec = 0;
let lastAnnouncement = "";
const copyResetTimers = new WeakMap<HTMLButtonElement, number>();
const copyOriginalLabels = new WeakMap<HTMLButtonElement, string>();
let localObjectUrl: string | null = null;

const SVG_NS = "http://www.w3.org/2000/svg";

function createSvgIcon(kind: "sun" | "moon" | "external"): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "ui-icon");

  const add = (tag: string, attrs: Record<string, string>): void => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  };

  if (kind === "sun") {
    add("circle", { cx: "12", cy: "12", r: "4" });
    add("path", { d: "M12 2v2" });
    add("path", { d: "M12 20v2" });
    add("path", { d: "m4.93 4.93 1.41 1.41" });
    add("path", { d: "m17.66 17.66 1.41 1.41" });
    add("path", { d: "M2 12h2" });
    add("path", { d: "M20 12h2" });
    add("path", { d: "m6.34 17.66-1.41 1.41" });
    add("path", { d: "m19.07 4.93-1.41 1.41" });
  } else if (kind === "moon") {
    add("path", { d: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" });
  } else {
    add("path", { d: "M15 3h6v6" });
    add("path", { d: "M10 14 21 3" });
    add("path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" });
  }

  return svg;
}

function clearEl(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function formatCardKind(kind: string): string {
  if (!kind) return "Card";
  return kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();
}

function setStatus(kind: "idle" | "ready" | "error", text: string): void {
  statusBadge.className = `status-text status-${kind}`;
  statusBadge.textContent = text;
}

function announce(text: string): void {
  let msg = text;
  if (msg === lastAnnouncement) {
    msg += "\u00A0";
  }
  lastAnnouncement = msg;
  srAnnouncer.textContent = "";
  window.requestAnimationFrame(() => {
    srAnnouncer.textContent = msg;
  });
}

function slugifyMatchId(raw: string): string {
  return raw.trim().replace(/[^A-Za-z0-9_-]/g, "-");
}

/**
 * Hydrate a compact step side board against its parent turn side board.
 * Backward-compatible with both full legacy step boards and compact steps where `step.p1` / `step.p2`
 * may be omitted (unchanged from `turn`) or omit `label` / `graveyardSeen`.
 */
function resolveStepSideBoard(
  turnSide: BoardcastSideBoard,
  stepSide?: Partial<BoardcastSideBoard> | null,
): BoardcastSideBoard {
  if (!stepSide) return turnSide;
  return {
    ...turnSide,
    ...stepSide,
    label: stepSide.label ?? turnSide.label,
    graveyardSeen: stepSide.graveyardSeen ?? turnSide.graveyardSeen,
  };
}

function normalizeDeckColorName(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (lower === "colorless" || lower === "neutral" || lower === "none" || lower === "generic") {
    return null;
  }
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function resolveDeckColors(doc: PalworldBoardcastV1, side: PalworldPlayerSide): readonly string[] {
  const explicit = (doc as BoardcastDeckColorsMap).deckColors?.[side];
  if (Array.isArray(explicit) && explicit.length > 0) {
    const out: string[] = [];
    for (const raw of explicit) {
      if (typeof raw !== "string") continue;
      const norm = normalizeDeckColorName(raw);
      if (norm && !out.includes(norm)) {
        out.push(norm);
        if (out.length >= 2) break;
      }
    }
    if (out.length > 0) return out;
  }

  const counts = new Map<string, number>();
  const tallyCard = (cardId: string, weight: number): void => {
    const colorRaw = doc.cards[cardId]?.color;
    if (typeof colorRaw !== "string") return;
    const norm = normalizeDeckColorName(colorRaw);
    if (!norm) return;
    counts.set(norm, (counts.get(norm) ?? 0) + Math.max(1, weight));
  };

  const inferred = doc.inferredDecks[side];
  for (const entry of inferred.main) {
    tallyCard(entry.cardId, entry.count);
  }
  if (counts.size === 0) {
    for (const turn of doc.turns) {
      const board = turn[side];
      for (const pal of board.pals) tallyCard(pal.cardId, 1);
      for (const st of board.structures) tallyCard(st.cardId, 1);
      for (const gear of board.gears) tallyCard(gear.cardId, 1);
    }
  }

  return Array.from(counts.entries())
    .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0])))
    .slice(0, 2)
    .map(([color]) => color);
}

function createDeckColorTagElement(colorName: string): HTMLSpanElement {
  const tag = document.createElement("span");
  tag.className = "deck-color-tag";
  const dot = document.createElement("span");
  const slug = colorName.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  dot.className = `deck-color-dot color-${slug}`;
  dot.setAttribute("aria-hidden", "true");
  const lbl = document.createElement("span");
  lbl.textContent = colorName;
  tag.appendChild(dot);
  tag.appendChild(lbl);
  return tag;
}

function syncUrlParams(): void {
  if (!currentBoardcast || currentBoardcast.turns.length === 0) return;
  try {
    const url = new URL(window.location.href);
    const matchedLib = libraryMatches.find(
      (m) =>
        m.id === activeMatchSlug ||
        m.id === currentBoardcast!.id ||
        m.id === slugifyMatchId(currentBoardcast!.id),
    );
    const matchSlug = activeMatchSlug || matchedLib?.id || slugifyMatchId(currentBoardcast.id);
    if (matchSlug) {
      url.searchParams.set("match", matchSlug);
    }
    const turn = currentBoardcast.turns[activeTurnIndex];
    if (turn) {
      url.searchParams.set("turn", String(turn.turnNumber));
    }
    if (activeStepIndex >= 0) {
      url.searchParams.set("step", String(activeStepIndex + 1));
    } else {
      url.searchParams.delete("step");
    }
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(null, "", nextUrl);
    }
  } catch {
    // Ignore history API errors under restricted or opaque origins.
  }
}

function formatTime(sec: number): string {
  const whole = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function isSafeHttpUrl(raw: string | null | undefined): raw is string {
  return typeof raw === "string" && /^https?:\/\//i.test(raw);
}

function isSafeMediaUrl(raw: string | null | undefined): raw is string {
  if (typeof raw !== "string" || raw.trim().length === 0) return false;
  return /^(?:https?:\/\/|blob:|\/[^/])/i.test(raw.trim());
}

function isSafeYoutubeId(raw: string | null | undefined): raw is string {
  return typeof raw === "string" && /^[A-Za-z0-9_-]{6,20}$/.test(raw.trim());
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function resolveCardMeta(cardId: string, fallbackName?: string | null): PalworldCatalogCardMeta {
  const fromBoardcast = currentBoardcast?.cards[cardId];
  if (fromBoardcast) return fromBoardcast;
  const isSoul = cardId.toUpperCase().includes("SOUL");
  return {
    id: cardId,
    name: fallbackName ?? cardId,
    kind: isSoul ? "soul" : "pal",
  };
}

function createCardArtElement(
  meta: PalworldCatalogCardMeta,
  imgClass: string,
  onAllFailed?: () => void,
): HTMLImageElement {
  const img = document.createElement("img");
  img.className = imgClass;
  img.alt = meta.name;
  img.loading = "lazy";
  img.referrerPolicy = "no-referrer";

  const localSrc = meta.art
    ? `${imagesBase}${meta.art.replace(/^\/+/, "")}`
    : `${imagesBase}${encodeURIComponent(meta.id)}.png`;
  const remoteSrc = isSafeHttpUrl(meta.artUrl) ? meta.artUrl : null;
  let triedRemote = false;

  img.addEventListener("error", () => {
    if (!triedRemote && remoteSrc && img.src !== remoteSrc) {
      triedRemote = true;
      img.src = remoteSrc;
    } else {
      img.hidden = true;
      onAllFailed?.();
    }
  });

  img.src = localSrc;
  return img;
}

function setLinkState(
  link: HTMLAnchorElement,
  href: string | null,
  label: string,
  withExternalIcon = false,
): void {
  clearEl(link);
  const textSpan = document.createElement("span");
  textSpan.textContent = label;
  link.appendChild(textSpan);
  if (withExternalIcon) {
    link.appendChild(createSvgIcon("external"));
  }
  if (isSafeHttpUrl(href)) {
    link.href = href;
    link.removeAttribute("aria-disabled");
    link.classList.remove("is-disabled");
  } else {
    link.removeAttribute("href");
    link.setAttribute("aria-disabled", "true");
    link.classList.add("is-disabled");
  }
}

function findTurnIndexForTime(turns: readonly BoardcastTurn[], tSec: number): number {
  if (turns.length === 0) return 0;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    if (tSec >= turns[i]!.tStartSec - 0.25) {
      return i;
    }
  }
  return 0;
}

/** Synthesize steps if an older `boardcast.json` lacks explicit `turn.steps`. */
function getTurnSteps(turn: BoardcastTurn): readonly EditableBoardcastStep[] {
  if (turn.steps && turn.steps.length > 0) return turn.steps as readonly EditableBoardcastStep[];
  const fallback: EditableBoardcastStep[] = [];
  for (let idx = 0; idx < turn.events.length; idx += 1) {
    const ev = turn.events[idx]! as EditableBoardcastEvent;
    if (ev.kind === "soul_economy_changed" && turn.events.some((e) => e.kind !== "soul_economy_changed")) {
      continue;
    }
    fallback.push({
      stepIndex: fallback.length,
      tSec: ev.tSec,
      side: ev.side,
      headline: ev.summary,
      eventIndex: idx,
      actingCardId: ev.cardId,
      actingSide: ev.side,
      ...(ev.targets ? { targets: ev.targets } : {}),
      ...(ev.subEffects ? { subEffects: ev.subEffects } : ev.effectText ? { subEffects: [ev.effectText] } : {}),
      ...(ev.casterNote ? { casterNote: ev.casterNote } : {}),
      p1: turn.p1,
      p2: turn.p2,
    });
  }
  return fallback;
}

function getDefaultStepIndexForTurn(turn: BoardcastTurn): number {
  const steps = getTurnSteps(turn);
  if (steps.length === 0) return -1;
  // Prefer the first step that has a KO/assign arrow so interesting combat turns light up right away.
  const combatIdx = steps.findIndex((s) => s.targets && s.targets.some((t) => t.kind === "ko"));
  if (combatIdx >= 0) return combatIdx;
  const targetIdx = steps.findIndex((s) => s.targets && s.targets.length > 0);
  if (targetIdx >= 0) return targetIdx;
  return 0;
}

function getTurnFeaturedCards(turn: BoardcastTurn): readonly string[] {
  if (turn.featuredCardIds && turn.featuredCardIds.length > 0) return turn.featuredCardIds;
  const out: string[] = [];
  const add = (cid: string | null | undefined) => {
    if (!cid || cid.toUpperCase().includes("SOUL") || out.includes(cid) || out.length >= 3) return;
    out.push(cid);
  };
  for (const ev of turn.events) {
    if (ev.kind === "pal_deployed" || ev.kind === "structure_built" || ev.kind === "event_cast") add(ev.cardId);
  }
  const activeBoard = turn[turn.activePlayer];
  for (const p of activeBoard.pals) add(p.cardId);
  for (const s of activeBoard.structures) add(s.cardId);
  return out;
}

function updateStreamClockDisplay(tSec: number): void {
  currentStreamSec = Math.max(0, tSec);
  const dur = currentBoardcast?.source.durationSec;
  if (typeof dur === "number" && dur > 0) {
    streamClockEl.textContent = `${formatTime(currentStreamSec)} / ${formatTime(dur)}`;
  } else {
    streamClockEl.textContent = formatTime(currentStreamSec);
  }
}

// --- Synchronized Video / YouTube IFrame Bridge ---

function stopYtHandshake(): void {
  if (ytHandshakeTimer !== null) {
    window.clearInterval(ytHandshakeTimer);
    ytHandshakeTimer = null;
  }
}

function postYtMessage(payload: Record<string, unknown>): void {
  const win = ytIframe.contentWindow;
  if (!win) return;
  try {
    win.postMessage(JSON.stringify(payload), "https://www.youtube.com");
  } catch {
    // Ignore cross-origin postMessage errors if iframe is navigating.
  }
}

function startYtHandshake(): void {
  stopYtHandshake();
  let attempts = 0;
  const sendListening = () => {
    postYtMessage({ event: "listening", id: 1, channel: "widget" });
    postYtMessage({ event: "command", func: "addEventListener", args: ["onStateChange"] });
    attempts += 1;
    if (ytReady || attempts >= 12) {
      stopYtHandshake();
    }
  };
  sendListening();
  ytHandshakeTimer = window.setInterval(sendListening, 600);
}

function seekActiveStream(tSec: number): void {
  const target = Math.max(0, tSec);
  updateStreamClockDisplay(target);

  if (activeStreamMode === "youtube") {
    ignoreVideoSyncUntilMs = performance.now() + 1400;
    if (ytReady) {
      postYtMessage({ event: "command", func: "seekTo", args: [target, true] });
    } else {
      pendingYtSeekSec = target;
    }
    return;
  }

  if (activeStreamMode === "video") {
    ignoreVideoSyncUntilMs = performance.now() + 900;
    const clamped = Number.isFinite(localVideo.duration)
      ? Math.max(0, Math.min(localVideo.duration, target))
      : target;
    try {
      localVideo.currentTime = clamped;
    } catch {
      // Video metadata may not be loaded yet; ignore cleanly.
    }
  }
}

function setupVideoSource(boardcast: PalworldBoardcastV1): void {
  stopYtHandshake();
  ytReady = false;
  pendingYtSeekSec = null;
  activeStreamMode = "none";

  ytIframe.hidden = true;
  localVideo.hidden = true;
  videoPlaceholder.hidden = false;

  const overrideVideo = initialVideoOverride && isSafeMediaUrl(initialVideoOverride) ? initialVideoOverride : null;
  const src = boardcast.source;

  if (!overrideVideo && src.type === "youtube" && isSafeYoutubeId(src.youtubeId)) {
    activeStreamMode = "youtube";
    const activeTurn = boardcast.turns[activeTurnIndex];
    const activeSteps = activeTurn ? getTurnSteps(activeTurn) : [];
    const activeStep =
      activeStepIndex >= 0 && activeStepIndex < activeSteps.length ? activeSteps[activeStepIndex]! : null;
    const startSec = Math.max(0, Math.floor(activeStep?.tSec ?? activeTurn?.tStartSec ?? 0));
    const originOk = /^https?:\/\//i.test(window.location.origin);
    const originParam = originOk ? `&origin=${encodeURIComponent(window.location.origin)}` : "";
    ytIframe.src =
      `https://www.youtube.com/embed/${encodeURIComponent(src.youtubeId.trim())}` +
      `?enablejsapi=1&rel=0&playsinline=1&start=${startSec}${originParam}`;
    ytIframe.hidden = false;
    videoPlaceholder.hidden = true;
    sourceBadge.className = "meta-chip";
    sourceBadge.textContent = `YouTube · ${src.youtubeId}`;
    return;
  }

  const resolvedVideoUrl = overrideVideo ?? (isSafeMediaUrl(src.videoUrl) ? src.videoUrl : null);
  if (resolvedVideoUrl) {
    activeStreamMode = "video";
    ytIframe.removeAttribute("src");
    localVideo.src = resolvedVideoUrl;
    localVideo.hidden = false;
    videoPlaceholder.hidden = true;
    sourceBadge.className = "meta-chip";
    sourceBadge.textContent = "Local video";
    return;
  }

  ytIframe.removeAttribute("src");
  localVideo.removeAttribute("src");
  sourceBadge.className = "meta-chip";
  sourceBadge.textContent = src.type === "frames" ? "Frames replay" : "No stream";
  videoPlaceholderTitle.textContent = "Frames-only Boardcast replay";
  videoPlaceholderSub.textContent =
    "Use the turn scrubber or arrow keys to step through turns, or attach a matching local MP4/WebM recording below.";
}

function handlePlaybackTimeSample(tSec: number): void {
  updateStreamClockDisplay(tSec);
  if (!currentBoardcast || !autoFollow) return;
  if (performance.now() < ignoreVideoSyncUntilMs) return;
  if (editMode && playCalloutEl.contains(document.activeElement)) return;
  const matchedIdx = findTurnIndexForTime(currentBoardcast.turns, tSec);
  if (matchedIdx !== activeTurnIndex) {
    selectTurn(matchedIdx, { seekVideo: false, scrollChip: true, announceTurn: false });
    return;
  }
  const turn = currentBoardcast.turns[activeTurnIndex];
  if (!turn) return;
  const steps = getTurnSteps(turn);
  if (steps.length > 0) {
    let matchedStep = 0;
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      if (tSec >= steps[i]!.tSec - 0.25) {
        matchedStep = i;
        break;
      }
    }
    if (matchedStep !== activeStepIndex) {
      activeStepIndex = matchedStep;
      selectedSlot = null;
      renderActiveTurn();
      renderKeyMoments();
      syncUrlParams();
      if (editMode) {
        renderSpotlightForCurrentSelection();
      }
    }
  }
}

ytIframe.addEventListener("load", () => {
  if (activeStreamMode === "youtube") {
    startYtHandshake();
  }
});

window.addEventListener("message", (ev: MessageEvent) => {
  if (activeStreamMode !== "youtube") return;
  if (ev.origin !== "https://www.youtube.com" && ev.origin !== "https://www.youtube-nocookie.com") {
    return;
  }
  if (typeof ev.data !== "string") return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(ev.data);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null) return;
  const msg = parsed as { event?: string; info?: { currentTime?: unknown } };

  if (msg.event === "onReady" || msg.event === "initialDelivery" || msg.event === "infoDelivery") {
    if (!ytReady) {
      ytReady = true;
      stopYtHandshake();
      if (pendingYtSeekSec !== null) {
        const pending = pendingYtSeekSec;
        pendingYtSeekSec = null;
        seekActiveStream(pending);
      }
    }
  }

  const ct = msg.info?.currentTime;
  if (typeof ct === "number" && Number.isFinite(ct)) {
    handlePlaybackTimeSample(ct);
  }
});

localVideo.addEventListener("timeupdate", () => {
  if (activeStreamMode === "video" && Number.isFinite(localVideo.currentTime)) {
    handlePlaybackTimeSample(localVideo.currentTime);
  }
});

localVideo.addEventListener("seeked", () => {
  if (activeStreamMode === "video" && Number.isFinite(localVideo.currentTime)) {
    handlePlaybackTimeSample(localVideo.currentTime);
  }
});

localVideoInput.addEventListener("change", () => {
  const file = localVideoInput.files?.[0];
  if (!file) return;
  if (localObjectUrl) URL.revokeObjectURL(localObjectUrl);
  localObjectUrl = URL.createObjectURL(file);
  activeStreamMode = "video";
  ytIframe.hidden = true;
  ytIframe.removeAttribute("src");
  videoPlaceholder.hidden = true;
  localVideo.hidden = false;
  localVideo.src = localObjectUrl;
  sourceBadge.className = "meta-chip";
  sourceBadge.textContent = file.name;
  const turn = currentBoardcast?.turns[activeTurnIndex];
  if (turn) {
    localVideo.addEventListener(
      "loadedmetadata",
      () => {
        seekActiveStream(turn.tStartSec);
      },
      { once: true },
    );
  }
});

// --- Replay Editor Helpers & Export ---

function recomputeSideBoardStats(board: BoardcastSideBoard): BoardcastSideBoard {
  let totalPower = 0;
  let standingStrike = 0;
  for (const pal of board.pals) {
    totalPower += pal.power ?? 0;
    if (pal.orientation === "stand") {
      standingStrike += pal.strike ?? 0;
    }
  }
  return {
    ...board,
    totalPower,
    standingStrike,
  };
}

function buildSrcTagForTurn(doc: PalworldBoardcastV1, turn: BoardcastTurn): string | undefined {
  const prefix = doc.source.youtubeId ?? doc.id;
  if (!prefix) return undefined;
  return `${prefix}@${Math.max(0, Math.floor(turn.snapshotSec ?? turn.tStartSec))}`;
}

function rebuildTurnWithForks(doc: PalworldBoardcastV1, turn: BoardcastTurn): BoardcastTurn {
  const p1Label = doc.players.p1.trim() || turn.p1.label || "Player 1";
  const p2Label = doc.players.p2.trim() || turn.p2.label || "Player 2";
  const nextP1 = recomputeSideBoardStats({
    ...turn.p1,
    label: p1Label,
    life: clampReplayLife(turn.p1.life),
  });
  const nextP2 = recomputeSideBoardStats({
    ...turn.p2,
    label: p2Label,
    life: clampReplayLife(turn.p2.life),
  });
  const forks = buildTurnForkCodes(
    {
      turnNumber: turn.turnNumber,
      activePlayer: turn.activePlayer,
      timeOfDay: turn.timeOfDay,
      p1: nextP1,
      p2: nextP2,
    },
    p1Label,
    p2Label,
    doc.inferredDecks.p1,
    doc.inferredDecks.p2,
    buildSrcTagForTurn(doc, turn),
  );
  return {
    ...turn,
    p1: nextP1,
    p2: nextP2,
    ...forks,
  };
}

function syncEditorUiState(): void {
  const hasDoc = currentBoardcast !== null;
  editModeBtn.disabled = !hasDoc;
  editModeBtn.classList.toggle("is-active", editMode && hasDoc);
  editModeBtn.setAttribute("aria-pressed", String(editMode && hasDoc));
  editorBarEl.hidden = !editMode || !hasDoc;
  exportJsonBtn.hidden = !hasDoc || editMode || !hasUnsavedEdits;
  exportJsonBtn.disabled = !hasDoc;
  editorExportBtn.disabled = !hasDoc;
  editorResetBtn.disabled = !hasDoc || !hasUnsavedEdits;
  editorDirtyStatusEl.classList.toggle("is-dirty", hasUnsavedEdits);
  editorDirtyStatusEl.textContent = hasUnsavedEdits ? "Unsaved edits" : "No edits yet";
}

function syncEditorBarInputs(): void {
  if (!currentBoardcast) {
    editTitleInput.value = "";
    editEventInput.value = "";
    editP1Input.value = "";
    editP2Input.value = "";
    return;
  }
  editTitleInput.value = currentBoardcast.title;
  editEventInput.value = currentBoardcast.event ?? "";
  editP1Input.value = currentBoardcast.players.p1;
  editP2Input.value = currentBoardcast.players.p2;
}

function markDirty(): void {
  hasUnsavedEdits = true;
  syncEditorUiState();
}

function getActiveBoardForSide(turn: BoardcastTurn, side: PalworldPlayerSide): BoardcastSideBoard {
  const steps = getTurnSteps(turn);
  const activeStep = activeStepIndex >= 0 && activeStepIndex < steps.length ? steps[activeStepIndex]! : null;
  return resolveStepSideBoard(turn[side], activeStep?.[side]);
}

function getSlotCard(
  board: BoardcastSideBoard,
  slot: SelectedCardSlot,
): BoardcastPalCard | BoardcastStructureCard | BoardcastGearCard | null {
  if (slot.zone === "pal") return board.pals[slot.index] ?? null;
  if (slot.zone === "structure") return board.structures[slot.index] ?? null;
  return board.gears[slot.index] ?? null;
}

function applyMutationToSideBoard(
  board: BoardcastSideBoard,
  zone: EditableCardZone,
  index: number,
  mutation: CardSlotMutation,
): BoardcastSideBoard {
  if (zone === "pal") {
    const existing = board.pals[index];
    if (!existing) return board;
    let nextPals: BoardcastPalCard[];
    if (mutation.kind === "remove") {
      nextPals = board.pals.filter((_, i) => i !== index);
    } else {
      let updated: BoardcastPalCard;
      if (mutation.kind === "replace") {
        const meta = resolveCardMeta(mutation.cardId);
        updated = {
          ...existing,
          cardId: meta.id,
          name: meta.name,
          power: meta.power ?? null,
          strike: meta.strike ?? null,
        };
      } else if (mutation.kind === "orientation") {
        updated = { ...existing, orientation: mutation.orientation };
      } else {
        const clamped = Math.max(0, Math.min(3000, Math.round(mutation.damageTaken / 100) * 100));
        const { damageTaken: _prevDamage, ...rest } = existing;
        updated = clamped > 0 ? { ...rest, damageTaken: clamped } : rest;
      }
      nextPals = board.pals.map((c, i) => (i === index ? updated : c));
    }
    return recomputeSideBoardStats({ ...board, pals: nextPals });
  }

  if (zone === "structure") {
    const existing = board.structures[index];
    if (!existing) return board;
    let nextStructs: BoardcastStructureCard[];
    if (mutation.kind === "remove") {
      nextStructs = board.structures.filter((_, i) => i !== index);
    } else {
      let updated: BoardcastStructureCard;
      if (mutation.kind === "replace") {
        const meta = resolveCardMeta(mutation.cardId);
        updated = {
          ...existing,
          cardId: meta.id,
          name: meta.name,
          durability: meta.durability ?? null,
        };
      } else if (mutation.kind === "orientation") {
        updated = { ...existing, orientation: mutation.orientation };
      } else {
        const clamped = Math.max(0, Math.min(3000, Math.round(mutation.damageTaken / 100) * 100));
        const { damageTaken: _prevDamage, ...rest } = existing;
        updated = clamped > 0 ? { ...rest, damageTaken: clamped } : rest;
      }
      nextStructs = board.structures.map((c, i) => (i === index ? updated : c));
    }
    return recomputeSideBoardStats({ ...board, structures: nextStructs });
  }

  const existing = board.gears[index];
  if (!existing) return board;
  let nextGears: BoardcastGearCard[];
  if (mutation.kind === "remove") {
    nextGears = board.gears.filter((_, i) => i !== index);
  } else if (mutation.kind === "replace") {
    const meta = resolveCardMeta(mutation.cardId);
    const updated: BoardcastGearCard = {
      ...existing,
      cardId: meta.id,
      name: meta.name,
    };
    nextGears = board.gears.map((c, i) => (i === index ? updated : c));
  } else if (mutation.kind === "orientation") {
    const updated: BoardcastGearCard = { ...existing, orientation: mutation.orientation };
    nextGears = board.gears.map((c, i) => (i === index ? updated : c));
  } else {
    return board;
  }
  return recomputeSideBoardStats({ ...board, gears: nextGears });
}

function findMatchingZoneIndex(
  board: BoardcastSideBoard,
  zone: EditableCardZone,
  preferredIndex: number,
  targetCardId: string,
  targetOrientation: PalworldOrientation,
): number {
  const list = zone === "pal" ? board.pals : zone === "structure" ? board.structures : board.gears;
  const preferred = list[preferredIndex];
  if (preferred && preferred.cardId === targetCardId && preferred.orientation === targetOrientation) {
    return preferredIndex;
  }
  if (preferred && preferred.cardId === targetCardId) {
    return preferredIndex;
  }
  return list.findIndex((c) => c.cardId === targetCardId);
}

function applyCardSlotEdit(slot: SelectedCardSlot, mutation: CardSlotMutation, restoreFocusId?: string): void {
  if (!currentBoardcast) return;
  const turn = currentBoardcast.turns[activeTurnIndex];
  if (!turn) return;

  const hasExplicitSteps = Boolean(turn.steps && turn.steps.length > 0);
  const editingExplicitStep = hasExplicitSteps && activeStepIndex >= 0 && activeStepIndex < (turn.steps?.length ?? 0);
  const sourceBoard =
    editingExplicitStep && turn.steps
      ? resolveStepSideBoard(turn[slot.side], turn.steps[activeStepIndex]![slot.side])
      : turn[slot.side];
  const oldCard = getSlotCard(sourceBoard, slot);
  if (!oldCard) return;

  let updatedTurn: BoardcastTurn;
  if (editingExplicitStep && turn.steps) {
    const step = turn.steps[activeStepIndex]!;
    const resolvedStepSide = resolveStepSideBoard(turn[slot.side], step[slot.side]);
    const nextStepSide = applyMutationToSideBoard(resolvedStepSide, slot.zone, slot.index, mutation);
    const nextSteps = turn.steps.map((s, i) => (i === activeStepIndex ? { ...s, [slot.side]: nextStepSide } : s));

    const matchIdx = findMatchingZoneIndex(turn[slot.side], slot.zone, slot.index, oldCard.cardId, oldCard.orientation);
    const nextTurnSide =
      matchIdx >= 0 ? applyMutationToSideBoard(turn[slot.side], slot.zone, matchIdx, mutation) : turn[slot.side];

    updatedTurn = rebuildTurnWithForks(currentBoardcast, {
      ...turn,
      [slot.side]: nextTurnSide,
      steps: nextSteps,
    });
  } else {
    const nextTurnSide = applyMutationToSideBoard(turn[slot.side], slot.zone, slot.index, mutation);
    updatedTurn = rebuildTurnWithForks(currentBoardcast, {
      ...turn,
      [slot.side]: nextTurnSide,
    });
  }

  if (updatedTurn.featuredCardIds && (mutation.kind === "replace" || mutation.kind === "remove")) {
    const stillPresent = [updatedTurn.p1, updatedTurn.p2].some(
      (sideBoard) =>
        sideBoard.pals.some((c) => c.cardId === oldCard.cardId) ||
        sideBoard.structures.some((c) => c.cardId === oldCard.cardId) ||
        sideBoard.gears.some((c) => c.cardId === oldCard.cardId),
    );
    if (!stillPresent && updatedTurn.featuredCardIds.includes(oldCard.cardId)) {
      const nextFeatured: string[] = [];
      for (const cid of updatedTurn.featuredCardIds) {
        const mapped = cid === oldCard.cardId ? (mutation.kind === "replace" ? mutation.cardId : null) : cid;
        if (mapped && !nextFeatured.includes(mapped)) {
          nextFeatured.push(mapped);
        }
      }
      updatedTurn = { ...updatedTurn, featuredCardIds: nextFeatured };
    }
  }

  const nextTurns = currentBoardcast.turns.map((t, i) => (i === activeTurnIndex ? updatedTurn : t));
  currentBoardcast = { ...currentBoardcast, turns: nextTurns };
  markDirty();

  if (mutation.kind === "remove") {
    selectedSlot = null;
    pinnedCardId = null;
    selectedCardId = null;
    renderTurnStrip();
    renderKeyMoments();
    renderActiveTurn();
    if (!selectedCardId) {
      resetSpotlightEmpty();
    }
    announce("Removed card from active turn");
    return;
  }

  if (mutation.kind === "replace") {
    pinnedCardId = mutation.cardId;
    selectedCardId = mutation.cardId;
  }

  renderTurnStrip();
  renderKeyMoments();
  renderActiveTurn();
  renderSpotlightForCurrentSelection(restoreFocusId);
}

function findGlobalEventIndex(
  doc: PalworldBoardcastV1,
  turnIdx: number,
  turnEventIdx: number,
  prevEvent: BoardcastEvent,
  turnNumber: number,
): number {
  let offset = 0;
  for (let i = 0; i < turnIdx; i += 1) {
    offset += doc.turns[i]!.events.length;
  }
  const candidateIdx = offset + turnEventIdx;
  const candidate = doc.events[candidateIdx];
  if (
    candidate &&
    candidate.tSec === prevEvent.tSec &&
    candidate.side === prevEvent.side &&
    candidate.kind === prevEvent.kind &&
    candidate.cardId === prevEvent.cardId
  ) {
    return candidateIdx;
  }
  return doc.events.findIndex(
    (e) =>
      (e.turnNumber === undefined || e.turnNumber === turnNumber) &&
      e.tSec === prevEvent.tSec &&
      e.side === prevEvent.side &&
      e.kind === prevEvent.kind &&
      e.summary === prevEvent.summary,
  );
}

function updateActiveStepAnnotation(field: "headline" | "casterNote", value: string): void {
  if (!currentBoardcast) return;
  const turn = currentBoardcast.turns[activeTurnIndex];
  if (!turn) return;
  const steps = getTurnSteps(turn);
  const step = activeStepIndex >= 0 && activeStepIndex < steps.length ? steps[activeStepIndex]! : null;
  if (!step) return;

  const hasExplicitSteps = Boolean(turn.steps && turn.steps.length > 0);
  const nextSteps =
    hasExplicitSteps && turn.steps
      ? turn.steps.map((s, idx): EditableBoardcastStep => {
          if (idx !== activeStepIndex) return s as EditableBoardcastStep;
          const prev = s as EditableBoardcastStep;
          if (field === "headline") {
            return { ...prev, headline: value };
          }
          const { casterNote: _prevNote, ...rest } = prev;
          return value.trim().length > 0 ? { ...rest, casterNote: value } : rest;
        })
      : turn.steps;

  const evIdx = step.eventIndex;
  const prevEv = evIdx >= 0 && evIdx < turn.events.length ? (turn.events[evIdx]! as EditableBoardcastEvent) : null;
  let nextTurnEvents: readonly BoardcastEvent[] = turn.events;
  let nextDocEvents: readonly BoardcastEvent[] = currentBoardcast.events;

  if (prevEv) {
    let updatedEv: EditableBoardcastEvent;
    if (field === "headline") {
      updatedEv = { ...prevEv, summary: value };
    } else {
      const { casterNote: _prevNote, ...rest } = prevEv;
      updatedEv = value.trim().length > 0 ? { ...rest, casterNote: value } : rest;
    }
    nextTurnEvents = turn.events.map((e, i) => (i === evIdx ? updatedEv : e));
    const globalIdx = findGlobalEventIndex(currentBoardcast, activeTurnIndex, evIdx, prevEv, turn.turnNumber);
    if (globalIdx >= 0) {
      nextDocEvents = currentBoardcast.events.map((e, i) => (i === globalIdx ? updatedEv : e));
    }
  }

  const updatedTurn: BoardcastTurn = {
    ...turn,
    events: nextTurnEvents,
    ...(nextSteps ? { steps: nextSteps } : {}),
  };
  const nextTurns = currentBoardcast.turns.map((t, i) => (i === activeTurnIndex ? updatedTurn : t));
  currentBoardcast = {
    ...currentBoardcast,
    turns: nextTurns,
    events: nextDocEvents,
  };
  markDirty();
  renderEventLog();
  publishObsState();
}

function updateMatchMetadata(field: "title" | "event" | "p1" | "p2", value: string): void {
  if (!currentBoardcast) return;

  if (field === "title") {
    currentBoardcast = { ...currentBoardcast, title: value };
    const displayTitle = value.trim() || currentBoardcast.id || "Palworld TCG Replay";
    matchTitleEl.textContent = displayTitle;
    document.title = `${displayTitle} · Palworld Boardcast`;
    const activeOpt = librarySelectEl.selectedOptions[0];
    if (activeOpt && libraryMatches.length > 1) {
      activeOpt.textContent =
        currentBoardcast.turns.length > 0 ? `${displayTitle} (${currentBoardcast.turns.length}T)` : displayTitle;
    }
    markDirty();
    return;
  }

  if (field === "event") {
    const trimmed = value.trim();
    const { event: _prevEvent, ...rest } = currentBoardcast;
    currentBoardcast = trimmed.length > 0 ? { ...rest, event: value } : rest;
    matchEventEl.textContent = trimmed;
    matchEventEl.hidden = trimmed.length === 0;
    markDirty();
    return;
  }

  const nextPlayers = {
    p1: field === "p1" ? value : currentBoardcast.players.p1,
    p2: field === "p2" ? value : currentBoardcast.players.p2,
  };
  const resolvedP1 = nextPlayers.p1.trim() || "Player 1";
  const resolvedP2 = nextPlayers.p2.trim() || "Player 2";

  const nextTurns = currentBoardcast.turns.map((turn): BoardcastTurn => {
    const nextSteps = turn.steps?.map((s) => ({
      ...s,
      p1: { ...resolveStepSideBoard(turn.p1, s.p1), label: resolvedP1 },
      p2: { ...resolveStepSideBoard(turn.p2, s.p2), label: resolvedP2 },
    }));
    return {
      ...turn,
      p1: { ...turn.p1, label: resolvedP1 },
      p2: { ...turn.p2, label: resolvedP2 },
      ...(nextSteps ? { steps: nextSteps } : {}),
    };
  });

  currentBoardcast = {
    ...currentBoardcast,
    players: nextPlayers,
    turns: nextTurns,
  };
  markDirty();
  renderTurnStrip();
  renderActiveTurn();
  renderInferredDeckPanel();
}

function buildExportableBoardcast(): PalworldBoardcastV1 | null {
  if (!currentBoardcast) return null;
  const p1Label = currentBoardcast.players.p1.trim() || "Player 1";
  const p2Label = currentBoardcast.players.p2.trim() || "Player 2";
  const trimmedEvent = currentBoardcast.event?.trim() ?? "";

  const cleanEvent = (ev: BoardcastEvent): EditableBoardcastEvent => {
    const note = (ev as EditableBoardcastEvent).casterNote?.trim();
    const { casterNote: _drop, ...rest } = ev as EditableBoardcastEvent;
    return note ? { ...rest, casterNote: note } : rest;
  };

  const exportedTurns: BoardcastTurn[] = currentBoardcast.turns.map((turn) => {
    const nextP1 = recomputeSideBoardStats({
      ...turn.p1,
      label: p1Label,
      life: clampReplayLife(turn.p1.life),
    });
    const nextP2 = recomputeSideBoardStats({
      ...turn.p2,
      label: p2Label,
      life: clampReplayLife(turn.p2.life),
    });
    const nextSteps = turn.steps?.map((s): EditableBoardcastStep => {
      const stepNote = (s as EditableBoardcastStep).casterNote?.trim();
      const { casterNote: _drop, ...rest } = s as EditableBoardcastStep;
      const resolvedP1 = resolveStepSideBoard(turn.p1, s.p1);
      const resolvedP2 = resolveStepSideBoard(turn.p2, s.p2);
      return {
        ...rest,
        p1: recomputeSideBoardStats({
          ...resolvedP1,
          label: p1Label,
          life: clampReplayLife(resolvedP1.life),
        }),
        p2: recomputeSideBoardStats({
          ...resolvedP2,
          label: p2Label,
          life: clampReplayLife(resolvedP2.life),
        }),
        ...(stepNote ? { casterNote: stepNote } : {}),
      };
    });
    const forks = buildTurnForkCodes(
      {
        turnNumber: turn.turnNumber,
        activePlayer: turn.activePlayer,
        timeOfDay: turn.timeOfDay,
        p1: nextP1,
        p2: nextP2,
      },
      p1Label,
      p2Label,
      currentBoardcast!.inferredDecks.p1,
      currentBoardcast!.inferredDecks.p2,
      buildSrcTagForTurn(currentBoardcast!, turn),
    );
    return {
      ...turn,
      p1: nextP1,
      p2: nextP2,
      events: turn.events.map(cleanEvent),
      ...(nextSteps ? { steps: nextSteps } : {}),
      ...forks,
    };
  });

  const { event: _prevEvent, ...baseDoc } = currentBoardcast;
  return {
    ...baseDoc,
    title: currentBoardcast.title.trim() || currentBoardcast.id || "Palworld TCG Replay",
    ...(trimmedEvent ? { event: trimmedEvent } : {}),
    players: { p1: p1Label, p2: p2Label },
    turns: exportedTurns,
    events: currentBoardcast.events.map(cleanEvent),
  };
}

function exportEditedBoardcast(): void {
  const exported = buildExportableBoardcast();
  if (!exported) return;

  const rawSlug = (exported.id || exported.title || "boardcast").trim();
  const slug = rawSlug.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "boardcast";
  const filename = `${slug}-edited.json`;

  const json = JSON.stringify(exported);
  const blob = new Blob([json], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);

  setStatus("ready", `Exported ${filename}`);
  announce(`Downloaded ${filename}`);
}

function resetAllEdits(): void {
  if (!originalBoardcast) return;
  currentBoardcast = structuredClone(originalBoardcast);
  explicitTurnLifeOverrides.clear();
  explicitStepLifeOverrides.clear();
  hasUnsavedEdits = false;
  selectedSlot = null;
  pinnedCardId = null;
  selectedCardId = null;

  matchTitleEl.textContent = currentBoardcast.title || currentBoardcast.id || "Palworld TCG Replay";
  document.title = `${matchTitleEl.textContent} · Palworld Boardcast`;
  if (currentBoardcast.event) {
    matchEventEl.textContent = currentBoardcast.event;
    matchEventEl.hidden = false;
  } else {
    matchEventEl.textContent = "";
    matchEventEl.hidden = true;
  }

  syncEditorBarInputs();
  syncEditorUiState();
  renderLibrarySelector();
  renderTurnStrip();
  renderKeyMoments();
  renderActiveTurn();
  renderInferredDeckPanel();
  if (!selectedCardId) {
    resetSpotlightEmpty();
  }
  setStatus("ready", `${currentBoardcast.turns.length} turns · Reset edits`);
  announce("Reset all replay edits to original JSON");
}

function toggleEditMode(): void {
  if (!currentBoardcast) return;
  editMode = !editMode;
  syncEditorBarInputs();
  syncEditorUiState();
  renderActiveTurn();
  renderSpotlightForCurrentSelection();
  announce(editMode ? "Replay edit mode enabled" : "Replay edit mode disabled");
}

// --- Spotlight Inspector ---

function resetSpotlightEmpty(): void {
  spotlightIdEl.textContent = "—";
  clearEl(spotlightBody);
  const empty = document.createElement("p");
  empty.className = "empty-note";
  empty.textContent =
    "Click or hover any card on the mirror board or event log to inspect art, stats, and rules.";
  spotlightBody.appendChild(empty);
  if (editMode) {
    const hint = document.createElement("p");
    hint.className = "slot-edit-hint";
    hint.textContent = "Click any card on the digital mirror board to edit its card ID, orientation, damage, or remove it.";
    spotlightBody.appendChild(hint);
  }
}

function buildSortedCatalogCards(currentCardId: string, currentName: string): readonly PalworldCatalogCardMeta[] {
  const entries = new Map<string, PalworldCatalogCardMeta>();
  if (currentBoardcast) {
    for (const meta of Object.values(currentBoardcast.cards)) {
      entries.set(meta.id, meta);
    }
  }
  if (!entries.has(currentCardId)) {
    entries.set(currentCardId, resolveCardMeta(currentCardId, currentName));
  }
  return Array.from(entries.values()).sort((a, b) => {
    const cmp = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
  });
}

function appendSlotEditorToSpotlight(slot: SelectedCardSlot): void {
  if (!editMode || !currentBoardcast) return;
  const turn = currentBoardcast.turns[activeTurnIndex];
  if (!turn) return;
  const board = getActiveBoardForSide(turn, slot.side);
  const card = getSlotCard(board, slot);
  if (!card) return;

  const editor = document.createElement("div");
  editor.id = "slot-editor";
  editor.className = "slot-editor";
  editor.setAttribute("role", "group");
  editor.setAttribute("aria-labelledby", "slot-editor-heading");

  const head = document.createElement("div");
  head.className = "slot-editor-head";
  const heading = document.createElement("span");
  heading.id = "slot-editor-heading";
  heading.className = "slot-editor-title";
  heading.textContent = "Edit card slot";
  const metaTag = document.createElement("span");
  metaTag.className = "slot-editor-meta";
  const zoneLabel = slot.zone === "pal" ? "Pal" : slot.zone === "structure" ? "Structure" : "Gear";
  metaTag.textContent = `${slot.side.toUpperCase()} · ${zoneLabel} #${slot.index + 1}`;
  head.appendChild(heading);
  head.appendChild(metaTag);
  editor.appendChild(head);

  // Replace card ID <select>
  const cardField = document.createElement("div");
  cardField.className = "slot-field";
  const cardLabel = document.createElement("label");
  cardLabel.htmlFor = "slot-card-select";
  cardLabel.className = "slot-field-label";
  cardLabel.textContent = "Replace card ID";
  const cardSelect = document.createElement("select");
  cardSelect.id = "slot-card-select";
  cardSelect.name = "slotCardId";
  cardSelect.className = "slot-select";
  for (const optionMeta of buildSortedCatalogCards(card.cardId, card.name)) {
    const opt = document.createElement("option");
    opt.value = optionMeta.id;
    opt.textContent = `${optionMeta.name} (${optionMeta.id})`;
    if (optionMeta.id === card.cardId) {
      opt.selected = true;
    }
    cardSelect.appendChild(opt);
  }
  cardSelect.addEventListener("change", () => {
    const nextId = cardSelect.value;
    if (nextId && nextId !== card.cardId) {
      applyCardSlotEdit(slot, { kind: "replace", cardId: nextId }, "slot-card-select");
    }
  });
  cardField.appendChild(cardLabel);
  cardField.appendChild(cardSelect);
  editor.appendChild(cardField);

  // Orientation toggle pair: Standing / Rested
  const orientRow = document.createElement("div");
  orientRow.className = "slot-field-row";
  const orientLabel = document.createElement("span");
  orientLabel.className = "slot-field-label";
  orientLabel.textContent = "Orientation";
  const orientGroup = document.createElement("div");
  orientGroup.className = "slot-orient-group";
  orientGroup.setAttribute("role", "group");
  orientGroup.setAttribute("aria-label", "Card orientation");

  const standBtn = document.createElement("button");
  standBtn.id = "slot-orient-stand";
  standBtn.type = "button";
  standBtn.className = `mini-btn tab-btn${card.orientation === "stand" ? " is-active" : ""}`;
  standBtn.setAttribute("aria-pressed", String(card.orientation === "stand"));
  standBtn.textContent = "Standing";
  standBtn.addEventListener("click", () => {
    if (card.orientation !== "stand") {
      applyCardSlotEdit(slot, { kind: "orientation", orientation: "stand" }, "slot-orient-stand");
    }
  });

  const restBtn = document.createElement("button");
  restBtn.id = "slot-orient-rest";
  restBtn.type = "button";
  restBtn.className = `mini-btn tab-btn${card.orientation === "rest" ? " is-active" : ""}`;
  restBtn.setAttribute("aria-pressed", String(card.orientation === "rest"));
  restBtn.textContent = "Rested";
  restBtn.addEventListener("click", () => {
    if (card.orientation !== "rest") {
      applyCardSlotEdit(slot, { kind: "orientation", orientation: "rest" }, "slot-orient-rest");
    }
  });

  orientGroup.appendChild(standBtn);
  orientGroup.appendChild(restBtn);
  orientRow.appendChild(orientLabel);
  orientRow.appendChild(orientGroup);
  editor.appendChild(orientRow);

  // Damage taken stepper (0..3000 in 100 increments) for Pals & Structures
  if (slot.zone === "pal" || slot.zone === "structure") {
    const currentDamage = Math.max(
      0,
      Math.min(3000, Math.trunc((card as BoardcastPalCard | BoardcastStructureCard).damageTaken ?? 0)),
    );
    const dmgRow = document.createElement("div");
    dmgRow.className = "slot-field-row";
    const dmgLabel = document.createElement("span");
    dmgLabel.className = "slot-field-label";
    dmgLabel.textContent = "Damage taken";

    const stepper = document.createElement("div");
    stepper.className = "slot-dmg-stepper";

    const decBtn = document.createElement("button");
    decBtn.id = "slot-dmg-dec";
    decBtn.type = "button";
    decBtn.className = "slot-dmg-btn";
    decBtn.textContent = "−";
    decBtn.disabled = currentDamage <= 0;
    decBtn.setAttribute("aria-label", "Decrease damage taken by 100");
    decBtn.addEventListener("click", () => {
      applyCardSlotEdit(slot, { kind: "damage", damageTaken: currentDamage - 100 }, "slot-dmg-dec");
    });

    const dmgVal = document.createElement("span");
    dmgVal.id = "slot-dmg-val";
    dmgVal.className = `slot-dmg-value${currentDamage > 0 ? " has-damage" : ""}`;
    dmgVal.textContent = String(currentDamage);

    const incBtn = document.createElement("button");
    incBtn.id = "slot-dmg-inc";
    incBtn.type = "button";
    incBtn.className = "slot-dmg-btn";
    incBtn.textContent = "+";
    incBtn.disabled = currentDamage >= 3000;
    incBtn.setAttribute("aria-label", "Increase damage taken by 100");
    incBtn.addEventListener("click", () => {
      applyCardSlotEdit(slot, { kind: "damage", damageTaken: currentDamage + 100 }, "slot-dmg-inc");
    });

    stepper.appendChild(decBtn);
    stepper.appendChild(dmgVal);
    stepper.appendChild(incBtn);
    dmgRow.appendChild(dmgLabel);
    dmgRow.appendChild(stepper);
    editor.appendChild(dmgRow);
  }

  // Quiet destructive action: Remove phantom card
  const footer = document.createElement("div");
  footer.className = "slot-editor-footer";
  const removeBtn = document.createElement("button");
  removeBtn.id = "slot-remove-btn";
  removeBtn.type = "button";
  removeBtn.className = "btn btn-sm btn-danger-quiet";
  removeBtn.textContent = "Remove from turn";
  removeBtn.addEventListener("click", () => {
    applyCardSlotEdit(slot, { kind: "remove" });
  });
  footer.appendChild(removeBtn);
  editor.appendChild(footer);

  spotlightBody.appendChild(editor);
}

function renderSpotlight(
  cardId: string | null,
  fallbackName?: string | null,
  slotForEditor: SelectedCardSlot | null = null,
): void {
  if (!cardId) return;
  selectedCardId = cardId;
  const meta = resolveCardMeta(cardId, fallbackName);
  spotlightIdEl.textContent = meta.rarity ? `${meta.id} · ${meta.rarity}` : meta.id;
  clearEl(spotlightBody);

  const img = createCardArtElement(meta, "spot-card-art");
  spotlightBody.appendChild(img);

  const title = document.createElement("div");
  title.className = "spot-title";
  title.textContent = meta.name;
  spotlightBody.appendChild(title);

  if (meta.nameJp && meta.nameJp !== meta.name) {
    const jp = document.createElement("div");
    jp.className = "spot-jp";
    jp.textContent = meta.nameJp;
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
  addPill(formatCardKind(meta.kind));
  if (meta.color) addPill(meta.color);
  if (meta.cost !== null && meta.cost !== undefined) addPill(`Cost ${meta.cost}`);
  if (meta.power !== null && meta.power !== undefined) addPill(`Power ${meta.power}`);
  if (meta.durability !== null && meta.durability !== undefined) addPill(`Durability ${meta.durability}`);
  if (meta.strike !== null && meta.strike !== undefined) addPill(`Strike ${meta.strike}`);
  if (meta.lucky) addPill("Lucky");
  if (meta.quick) addPill("Quick");
  for (const el of meta.elements ?? []) addPill(el);
  for (const wk of meta.workSuitability ?? []) addPill(wk);
  spotlightBody.appendChild(pills);

  if (meta.rulesText) {
    const rules = document.createElement("p");
    rules.className = "spot-rules";
    rules.textContent = meta.rulesText;
    spotlightBody.appendChild(rules);
  }

  if (isSafeHttpUrl(meta.palworldCenterUrl)) {
    const link = document.createElement("a");
    link.className = "spot-link";
    link.href = meta.palworldCenterUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const span = document.createElement("span");
    span.textContent = "Open on PalworldCenter.com";
    link.appendChild(span);
    link.appendChild(createSvgIcon("external"));
    spotlightBody.appendChild(link);
  }

  if (editMode) {
    if (slotForEditor) {
      appendSlotEditorToSpotlight(slotForEditor);
    } else {
      const hint = document.createElement("p");
      hint.className = "slot-edit-hint";
      hint.textContent =
        "Click any card on the digital mirror board to edit its card ID, orientation, damage, or remove it.";
      spotlightBody.appendChild(hint);
    }
  }
  publishObsState(meta);
}

function renderSpotlightForCurrentSelection(restoreFocusId?: string): void {
  if (selectedSlot && currentBoardcast) {
    const turn = currentBoardcast.turns[activeTurnIndex];
    if (turn) {
      const board = getActiveBoardForSide(turn, selectedSlot.side);
      const card = getSlotCard(board, selectedSlot);
      if (card) {
        renderSpotlight(card.cardId, card.name, selectedSlot);
        if (restoreFocusId) {
          const target = document.getElementById(restoreFocusId);
          if (target instanceof HTMLElement && !target.hasAttribute("disabled")) {
            target.focus();
          }
        }
        return;
      }
    }
    selectedSlot = null;
  }
  if (pinnedCardId || selectedCardId) {
    renderSpotlight(pinnedCardId ?? selectedCardId, null, null);
  } else {
    resetSpotlightEmpty();
  }
}

function previewCard(cardId: string, fallbackName?: string | null): void {
  if (pinnedCardId) return;
  renderSpotlight(cardId, fallbackName, null);
}

function inspectCard(
  cardId: string,
  fallbackName?: string | null,
  slot: SelectedCardSlot | null = null,
): void {
  pinnedCardId = cardId;
  selectedSlot = slot;
  renderSpotlight(cardId, fallbackName, slot);
  updateSelectedCardHighlights();
}

function updateSelectedCardHighlights(): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>(".board-card[data-card-id]");
  for (const btn of buttons) {
    const matched = selectedSlot
      ? btn.dataset.side === selectedSlot.side &&
        btn.dataset.zone === selectedSlot.zone &&
        btn.dataset.slotIndex === String(selectedSlot.index)
      : btn.dataset.cardId === pinnedCardId;
    btn.classList.toggle("is-selected", matched);
  }
}

// --- SVG Targeting / Combat / Assignment Arrow Overlay ---

function drawBoardArrows(step: BoardcastStep | null): void {
  if (!boardArrowLayer) return;
  clearEl(boardArrowLayer);
  arrowLegendEl.hidden = true;

  if (!step || !step.actingCardId || !step.targets || step.targets.length === 0) {
    return;
  }

  const boardRect = mirrorBoardEl.getBoundingClientRect();
  if (boardRect.width <= 0 || boardRect.height <= 0) return;

  boardArrowLayer.setAttribute("viewBox", `0 0 ${boardRect.width} ${boardRect.height}`);
  boardArrowLayer.setAttribute("width", String(boardRect.width));
  boardArrowLayer.setAttribute("height", String(boardRect.height));

  const defs = document.createElementNS(SVG_NS, "defs");
  const addMarker = (id: string, color: string): void => {
    const marker = document.createElementNS(SVG_NS, "marker");
    marker.setAttribute("id", id);
    marker.setAttribute("viewBox", "0 0 10 10");
    marker.setAttribute("refX", "7");
    marker.setAttribute("refY", "5");
    marker.setAttribute("markerWidth", "6");
    marker.setAttribute("markerHeight", "6");
    marker.setAttribute("orient", "auto-start-reverse");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M 1 1.5 L 8.5 5 L 1 8.5 z");
    path.setAttribute("fill", color);
    marker.appendChild(path);
    defs.appendChild(marker);
  };
  addMarker("arrow-ko", "#e2b857");
  addMarker("arrow-assign", "#60a5fa");
  boardArrowLayer.appendChild(defs);

  const actingSide = step.actingSide ?? step.side;
  const srcEl = mirrorBoardEl.querySelector<HTMLElement>(
    `.board-card[data-side="${actingSide}"][data-card-id="${CSS.escape(step.actingCardId)}"]`,
  );
  if (!srcEl) return;

  const srcRect = srcEl.getBoundingClientRect();
  const sx = srcRect.left + srcRect.width * 0.5 - boardRect.left;
  const sy = srcRect.top + srcRect.height * 0.5 - boardRect.top;

  let drawn = 0;
  let hasKo = false;
  let hasAssign = false;

  for (let i = 0; i < step.targets.length; i += 1) {
    const target = step.targets[i]!;
    const selector = target.zone
      ? `.board-card[data-side="${target.side}"][data-zone="${target.zone}"][data-card-id="${CSS.escape(target.cardId)}"]`
      : `.board-card[data-side="${target.side}"][data-card-id="${CSS.escape(target.cardId)}"]`;
    const dstEl =
      mirrorBoardEl.querySelector<HTMLElement>(selector) ??
      mirrorBoardEl.querySelector<HTMLElement>(
        `.board-card[data-side="${target.side}"][data-card-id="${CSS.escape(target.cardId)}"]`,
      );
    if (!dstEl) continue;

    const dstRect = dstEl.getBoundingClientRect();
    const dx = dstRect.left + dstRect.width * 0.5 - boardRect.left;
    const dy = dstRect.top + dstRect.height * 0.5 - boardRect.top;

    // Slight smooth perpendicular bow so arrows read clearly over the board.
    const mx = (sx + dx) * 0.5;
    const my = (sy + dy) * 0.5;
    const vx = dx - sx;
    const vy = dy - sy;
    const len = Math.max(1, Math.hypot(vx, vy));
    const bow = Math.min(44, Math.max(18, len * 0.16)) * (i % 2 === 0 ? 1 : -1);
    const cx = mx - (vy / len) * bow;
    const cy = my + (vx / len) * bow;

    const d = `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${dx.toFixed(1)} ${dy.toFixed(1)}`;
    const isAssign = target.kind === "assign";
    const stroke = isAssign ? "#60a5fa" : "#e2b857";
    if (isAssign) hasAssign = true;
    else hasKo = true;

    // Dark backing halo for crisp contrast over colorful card art
    const halo = document.createElementNS(SVG_NS, "path");
    halo.setAttribute("d", d);
    halo.setAttribute("fill", "none");
    halo.setAttribute("stroke", "rgba(12, 13, 15, 0.78)");
    halo.setAttribute("stroke-width", "5");
    halo.setAttribute("stroke-linecap", "round");
    boardArrowLayer.appendChild(halo);

    const arrow = document.createElementNS(SVG_NS, "path");
    arrow.setAttribute("d", d);
    arrow.setAttribute("fill", "none");
    arrow.setAttribute("stroke", stroke);
    arrow.setAttribute("stroke-width", "2.25");
    arrow.setAttribute("stroke-linecap", "round");
    if (isAssign) arrow.setAttribute("stroke-dasharray", "5 4");
    arrow.setAttribute("marker-end", isAssign ? "url(#arrow-assign)" : "url(#arrow-ko)");
    boardArrowLayer.appendChild(arrow);

    const srcDot = document.createElementNS(SVG_NS, "circle");
    srcDot.setAttribute("cx", sx.toFixed(1));
    srcDot.setAttribute("cy", sy.toFixed(1));
    srcDot.setAttribute("r", "4");
    srcDot.setAttribute("fill", stroke);
    srcDot.setAttribute("stroke", "#0c0d0f");
    srcDot.setAttribute("stroke-width", "1.5");
    boardArrowLayer.appendChild(srcDot);

    drawn += 1;
  }

  if (drawn > 0) {
    arrowLegendEl.hidden = false;
    arrowLegendEl.textContent = hasKo
      ? `${drawn} target${drawn === 1 ? "" : "s"} · Combat / KO`
      : hasAssign
        ? "Structure assignment"
        : `${drawn} target${drawn === 1 ? "" : "s"}`;
  }
}

// --- Active Play / Effect Callout Rendering ---

function renderPlayCallout(
  turn: BoardcastTurn,
  steps: readonly EditableBoardcastStep[],
  step: EditableBoardcastStep | null,
): void {
  const hasSteps = steps.length > 0;
  prevStepBtn.disabled = !hasSteps || activeStepIndex <= 0;
  nextStepBtn.disabled = !hasSteps || activeStepIndex >= steps.length - 1;
  copyPlayLinkBtn.disabled = !currentBoardcast || currentBoardcast.turns.length === 0;

  const hasKo = Boolean(step?.targets?.some((t) => t.kind === "ko"));
  playCalloutEl.className = `play-callout${step ? ` is-side-${step.side}` : ""}${hasKo ? " has-ko" : ""}`;

  clearEl(calloutBodyEl);
  if (!step) {
    calloutStepBadgeEl.textContent = hasSteps ? `Turn ${turn.turnNumber} overview` : `Turn ${turn.turnNumber}`;
    calloutTimeEl.textContent = formatTime(turn.tStartSec);
    const p = document.createElement("p");
    p.className = "empty-note";
    p.textContent = `Showing Turn ${turn.turnNumber} board state. Select a play from the log or use Play controls to step action-by-action.`;
    calloutBodyEl.appendChild(p);
    return;
  }

  calloutStepBadgeEl.textContent = `Play ${activeStepIndex + 1} of ${steps.length}`;
  calloutTimeEl.textContent = formatTime(step.tSec);

  if (editMode) {
    const editor = document.createElement("div");
    editor.className = "callout-editor";

    const headlineField = document.createElement("div");
    headlineField.className = "callout-field";
    const headlineLabel = document.createElement("label");
    headlineLabel.htmlFor = "callout-headline-input";
    headlineLabel.className = "callout-field-label";
    headlineLabel.textContent = "Play headline";
    const headlineRow = document.createElement("div");
    headlineRow.className = "callout-headline-row";
    if (step.actingCardId) {
      const meta = resolveCardMeta(step.actingCardId);
      headlineRow.appendChild(createCardArtElement(meta, "callout-avatar"));
    }
    const headlineInput = document.createElement("input");
    headlineInput.id = "callout-headline-input";
    headlineInput.name = "stepHeadline";
    headlineInput.type = "text";
    headlineInput.className = "callout-input";
    headlineInput.autocomplete = "off";
    headlineInput.value = step.headline;
    headlineInput.addEventListener("input", () => {
      updateActiveStepAnnotation("headline", headlineInput.value);
    });
    headlineRow.appendChild(headlineInput);
    headlineField.appendChild(headlineLabel);
    headlineField.appendChild(headlineRow);
    editor.appendChild(headlineField);

    const noteField = document.createElement("div");
    noteField.className = "callout-field";
    const noteLabel = document.createElement("label");
    noteLabel.htmlFor = "callout-note-input";
    noteLabel.className = "callout-field-label";
    noteLabel.textContent = "Caster note (optional)";
    const noteArea = document.createElement("textarea");
    noteArea.id = "callout-note-input";
    noteArea.name = "casterNote";
    noteArea.rows = 2;
    noteArea.className = "callout-textarea";
    noteArea.placeholder = "Add optional broadcast commentary for this play...";
    noteArea.value = step.casterNote ?? "";
    noteArea.addEventListener("input", () => {
      updateActiveStepAnnotation("casterNote", noteArea.value);
    });
    noteField.appendChild(noteLabel);
    noteField.appendChild(noteArea);
    editor.appendChild(noteField);

    calloutBodyEl.appendChild(editor);
  } else {
    const headRow = document.createElement("div");
    headRow.className = "callout-headline-row";

    if (step.actingCardId) {
      const meta = resolveCardMeta(step.actingCardId);
      const avatar = createCardArtElement(meta, "callout-avatar");
      headRow.appendChild(avatar);
    }

    const headline = document.createElement("div");
    headline.className = "callout-headline";
    headline.textContent = step.headline;
    headRow.appendChild(headline);
    calloutBodyEl.appendChild(headRow);
  }

  const bullets = step.subEffects ?? [];
  if (bullets.length > 0) {
    const ul = document.createElement("ul");
    ul.className = "callout-bullets";
    for (const line of bullets.slice(0, 4)) {
      const li = document.createElement("li");
      li.className = `callout-bullet${/knocked out|left Base/i.test(line) ? " is-ko" : ""}`;
      li.textContent = line;
      ul.appendChild(li);
    }
    calloutBodyEl.appendChild(ul);
  }

  if (!editMode) {
    const casterNote = step.casterNote?.trim();
    if (casterNote) {
      const quote = document.createElement("blockquote");
      quote.className = "callout-caster-note";
      const lbl = document.createElement("span");
      lbl.className = "callout-caster-label";
      lbl.textContent = "Caster note";
      const txt = document.createElement("p");
      txt.className = "callout-caster-text";
      txt.textContent = casterNote;
      quote.appendChild(lbl);
      quote.appendChild(txt);
      calloutBodyEl.appendChild(quote);
    }
  }
}

// --- Digital Mirror Board Rendering & Life Controls ---

function clampReplayLife(raw: number | undefined): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 10;
  return Math.max(0, Math.min(10, Math.trunc(raw)));
}

function stepLifeOverrideKey(turnNumber: number, stepIndex: number): string {
  return `${turnNumber}:${stepIndex}`;
}

function getEffectiveLife(_turn: BoardcastTurn, _side: PalworldPlayerSide, board: BoardcastSideBoard): number {
  return clampReplayLife(board.life);
}

function syncEditorLifeControls(
  turn: BoardcastTurn | null,
  p1Board: BoardcastSideBoard | null,
  p2Board: BoardcastSideBoard | null,
): void {
  const hasTurn = Boolean(turn && p1Board && p2Board);
  const p1Life = p1Board ? clampReplayLife(p1Board.life) : 10;
  const p2Life = p2Board ? clampReplayLife(p2Board.life) : 10;
  editP1LifeValEl.textContent = hasTurn ? String(p1Life) : "—";
  editP2LifeValEl.textContent = hasTurn ? String(p2Life) : "—";
  editP1LifeDecBtn.disabled = !hasTurn || p1Life <= 0;
  editP1LifeIncBtn.disabled = !hasTurn || p1Life >= 10;
  editP2LifeDecBtn.disabled = !hasTurn || p2Life <= 0;
  editP2LifeIncBtn.disabled = !hasTurn || p2Life >= 10;
  if (turn) {
    const steps = getTurnSteps(turn);
    const hasStep = activeStepIndex >= 0 && activeStepIndex < steps.length;
    editLifeScopeLabelEl.textContent = hasStep
      ? `T${turn.turnNumber} · Play ${activeStepIndex + 1} Life (0–10)`
      : `Turn ${turn.turnNumber} Life (0–10)`;
  } else {
    editLifeScopeLabelEl.textContent = "Turn Life (0–10)";
  }
}

function adjustTurnLife(turn: BoardcastTurn, side: PalworldPlayerSide, delta: number): void {
  if (!currentBoardcast) return;
  const turnIdx = currentBoardcast.turns.findIndex((t) => t.turnNumber === turn.turnNumber);
  if (turnIdx < 0) return;

  const hasExplicitSteps = Boolean(turn.steps && turn.steps.length > 0);
  const editingStep =
    turnIdx === activeTurnIndex && hasExplicitSteps && activeStepIndex >= 0 && activeStepIndex < (turn.steps?.length ?? 0);
  const activeStep = editingStep && turn.steps ? turn.steps[activeStepIndex]! : null;
  const baseBoard = activeStep ? resolveStepSideBoard(turn[side], activeStep[side]) : turn[side];
  const currVal = clampReplayLife(baseBoard.life);
  const nextVal = clampReplayLife(currVal + delta);
  if (nextVal === currVal) return;

  const carryForward = editLifeCarryCheckbox.checked;

  // Record explicit user override on this turn (and step if stepping inside a turn).
  const prevTurnOv = explicitTurnLifeOverrides.get(turn.turnNumber) ?? {};
  explicitTurnLifeOverrides.set(turn.turnNumber, { ...prevTurnOv, [side]: nextVal });
  if (editingStep) {
    const sk = stepLifeOverrideKey(turn.turnNumber, activeStepIndex);
    const prevStepOv = explicitStepLifeOverrides.get(sk) ?? {};
    explicitStepLifeOverrides.set(sk, { ...prevStepOv, [side]: nextVal });
  }

  const updateStepsLife = (
    targetTurn: BoardcastTurn,
    fromStepIdx: number,
    value: number,
  ): readonly BoardcastStep[] | undefined => {
    if (!targetTurn.steps || targetTurn.steps.length === 0) return targetTurn.steps;
    let stopped = false;
    return targetTurn.steps.map((s, idx) => {
      if (idx < fromStepIdx || stopped) return s;
      if (idx > fromStepIdx) {
        const laterStepOv = explicitStepLifeOverrides.get(stepLifeOverrideKey(targetTurn.turnNumber, idx));
        if (laterStepOv && laterStepOv[side] !== undefined) {
          stopped = true;
          return s;
        }
      }
      const resolved = resolveStepSideBoard(targetTurn[side], s[side]);
      return {
        ...s,
        [side]: { ...resolved, life: value },
      };
    });
  };

  let stoppedCarry = false;
  const nextTurns = currentBoardcast.turns.map((t, idx) => {
    if (idx < turnIdx) return t;
    if (idx === turnIdx) {
      if (editingStep) {
        const nextSteps = updateStepsLife(t, activeStepIndex, nextVal);
        const hasLaterStepOv = Boolean(
          t.steps?.some((_, sIdx) => {
            if (sIdx <= activeStepIndex) return false;
            const ov = explicitStepLifeOverrides.get(stepLifeOverrideKey(t.turnNumber, sIdx));
            return ov !== undefined && ov[side] !== undefined;
          }),
        );
        const updatedTurn: BoardcastTurn = {
          ...t,
          [side]: hasLaterStepOv ? t[side] : { ...t[side], life: nextVal },
          ...(nextSteps ? { steps: nextSteps } : {}),
        };
        if (hasLaterStepOv) {
          stoppedCarry = true;
        }
        return rebuildTurnWithForks(currentBoardcast!, updatedTurn);
      }
      const nextSteps = updateStepsLife(t, 0, nextVal);
      const updatedTurn: BoardcastTurn = {
        ...t,
        [side]: { ...t[side], life: nextVal },
        ...(nextSteps ? { steps: nextSteps } : {}),
      };
      return rebuildTurnWithForks(currentBoardcast!, updatedTurn);
    }

    if (!carryForward || stoppedCarry) return t;
    const laterTurnOv = explicitTurnLifeOverrides.get(t.turnNumber);
    if (laterTurnOv && laterTurnOv[side] !== undefined) {
      stoppedCarry = true;
      return t;
    }
    const nextSteps = updateStepsLife(t, 0, nextVal);
    const updatedTurn: BoardcastTurn = {
      ...t,
      [side]: { ...t[side], life: nextVal },
      ...(nextSteps ? { steps: nextSteps } : {}),
    };
    return rebuildTurnWithForks(currentBoardcast!, updatedTurn);
  });

  currentBoardcast = {
    ...currentBoardcast,
    turns: nextTurns,
  };
  markDirty();
  renderActiveTurn();
  announce(`${side.toUpperCase()} Life set to ${nextVal}${carryForward ? " (carried forward)" : ""}`);
}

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

function publishObsState(spotlightCard?: PalworldCatalogCardMeta | null): void {
  if (!currentBoardcast || currentBoardcast.turns.length === 0) return;
  const turn = currentBoardcast.turns[activeTurnIndex];
  if (!turn) return;
  const steps = getTurnSteps(turn);
  const activeStep = activeStepIndex >= 0 && activeStepIndex < steps.length ? steps[activeStepIndex]! : null;
  const p1Board = resolveStepSideBoard(turn.p1, activeStep?.p1);
  const p2Board = resolveStepSideBoard(turn.p2, activeStep?.p2);
  const p1Name = currentBoardcast.players.p1.trim() || p1Board.label || "Player 1";
  const p2Name = currentBoardcast.players.p2.trim() || p2Board.label || "Player 2";
  const spotId = spotlightCard?.id ?? pinnedCardId ?? selectedCardId ?? activeStep?.actingCardId ?? null;
  const spotMeta = spotlightCard ?? (spotId ? resolveCardMeta(spotId) : null);

  const payload = {
    source: "boardcast",
    updatedAt: Date.now(),
    title: currentBoardcast.title || currentBoardcast.id,
    turnNumber: turn.turnNumber,
    activePlayer: turn.activePlayer,
    timeOfDay: turn.timeOfDay,
    headline: activeStep?.headline ?? `Turn ${turn.turnNumber} · ${turn.activePlayer === "p1" ? p1Name : p2Name}`,
    spotlight: spotMeta
      ? {
          id: spotMeta.id,
          name: spotMeta.name,
          nameJp: spotMeta.nameJp ?? null,
          kind: spotMeta.kind,
          color: spotMeta.color ?? null,
          cost: spotMeta.cost ?? null,
          power: spotMeta.power ?? null,
          durability: spotMeta.durability ?? null,
          strike: spotMeta.strike ?? null,
          elements: spotMeta.elements ?? [],
          keywords: spotMeta.keywords ?? [],
          lucky: Boolean(spotMeta.lucky),
          quick: Boolean(spotMeta.quick),
          rulesText: spotMeta.rulesText ?? null,
          rarity: spotMeta.rarity ?? null,
          art: spotMeta.art ?? null,
          artUrl: spotMeta.artUrl ?? null,
        }
      : null,
    board: {
      p1: {
        label: p1Name,
        life: clampReplayLife(p1Board.life),
        soulsStanding: p1Board.souls.standing,
        soulsRested: p1Board.souls.rested,
        soulsTotal: p1Board.souls.total,
        pals: p1Board.pals.length,
        structures: p1Board.structures.length,
        grave: p1Board.graveyardSeen.length,
        graveTop: p1Board.graveyardTop,
      },
      p2: {
        label: p2Name,
        life: clampReplayLife(p2Board.life),
        soulsStanding: p2Board.souls.standing,
        soulsRested: p2Board.souls.rested,
        soulsTotal: p2Board.souls.total,
        pals: p2Board.pals.length,
        structures: p2Board.structures.length,
        grave: p2Board.graveyardSeen.length,
        graveTop: p2Board.graveyardTop,
      },
    },
  };

  try {
    obsChannel?.postMessage(payload);
  } catch {
    // Ignore closed or restricted BroadcastChannel.
  }

  if (window.location.protocol === "http:" || window.location.protocol === "https:") {
    void fetch("/api/obs-state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => {
      // Ignore when served from static hosting without /api/obs-state.
    });
  }
}

function renderSideBoard(
  container: HTMLElement,
  turn: BoardcastTurn,
  sideKey: PalworldPlayerSide,
  board: BoardcastSideBoard,
  isActiveTurn: boolean,
  roleLabel: string,
  activeStep: BoardcastStep | null,
): void {
  clearEl(container);
  container.className = `side-board is-${sideKey}${isActiveTurn ? " is-active-turn" : ""}`;

  const actingSide = activeStep?.actingSide ?? activeStep?.side;
  const actingCardId = actingSide === sideKey ? activeStep?.actingCardId ?? null : null;
  const sideTargets: readonly BoardcastActionTarget[] = (activeStep?.targets ?? []).filter((t) => t.side === sideKey);
  const targetByCardId = new Map<string, BoardcastActionTarget>();
  for (const tg of sideTargets) targetByCardId.set(tg.cardId, tg);

  // Side header bar
  const header = document.createElement("div");
  header.className = "side-header";

  const idWrap = document.createElement("div");
  idWrap.className = "side-id";

  const sideDot = document.createElement("span");
  sideDot.className = `side-dot side-${sideKey}`;
  sideDot.setAttribute("aria-hidden", "true");
  idWrap.appendChild(sideDot);

  const nameEl = document.createElement("span");
  nameEl.className = "side-name";
  nameEl.textContent = board.label;
  idWrap.appendChild(nameEl);

  const roleEl = document.createElement("span");
  roleEl.className = "side-role";
  roleEl.textContent = `${sideKey.toUpperCase()} · ${roleLabel}`;
  idWrap.appendChild(roleEl);

  if (currentBoardcast) {
    const deckColors = resolveDeckColors(currentBoardcast, sideKey);
    if (deckColors.length > 0) {
      const colorWrap = document.createElement("span");
      colorWrap.className = "deck-color-tags";
      for (const colorName of deckColors) {
        colorWrap.appendChild(createDeckColorTagElement(colorName));
      }
      idWrap.appendChild(colorWrap);
    }
  }

  if (isActiveTurn) {
    const activeTag = document.createElement("span");
    activeTag.className = "active-tag";
    activeTag.textContent = "Active";
    idWrap.appendChild(activeTag);
  }
  header.appendChild(idWrap);

  const stats = document.createElement("div");
  stats.className = "side-stats";

  // Interactive pre-fork Life stepper so viewers can dial in exact mid-game Life before Forking
  const lifeWrap = document.createElement("span");
  lifeWrap.className = "life-stepper";
  lifeWrap.appendChild(document.createTextNode("Life "));
  const decBtn = document.createElement("button");
  decBtn.type = "button";
  decBtn.className = "life-btn";
  decBtn.textContent = "−";
  decBtn.setAttribute("aria-label", `Decrease ${sideKey.toUpperCase()} Life before forking`);
  decBtn.addEventListener("click", () => adjustTurnLife(turn, sideKey, -1));
  const lifeVal = document.createElement("strong");
  lifeVal.textContent = String(getEffectiveLife(turn, sideKey, board));
  const incBtn = document.createElement("button");
  incBtn.type = "button";
  incBtn.className = "life-btn";
  incBtn.textContent = "+";
  incBtn.setAttribute("aria-label", `Increase ${sideKey.toUpperCase()} Life before forking`);
  incBtn.addEventListener("click", () => adjustTurnLife(turn, sideKey, 1));
  lifeWrap.appendChild(decBtn);
  lifeWrap.appendChild(lifeVal);
  lifeWrap.appendChild(incBtn);
  stats.appendChild(lifeWrap);

  const addStat = (label: string, val: string): void => {
    const span = document.createElement("span");
    span.appendChild(document.createTextNode(`${label} `));
    const strong = document.createElement("strong");
    strong.textContent = val;
    span.appendChild(strong);
    stats.appendChild(span);
  };
  addStat("Power", String(board.totalPower));
  addStat("Strike", String(board.standingStrike));
  addStat("Deck", String(board.deckRemaining));
  header.appendChild(stats);
  container.appendChild(header);

  // Collect KO ghost targets that already left `board.pals` on this step so arrows still land on them!
  const presentPalIds = new Set(board.pals.map((p) => p.cardId));
  const koGhosts = sideTargets.filter((t) => t.kind === "ko" && !presentPalIds.has(t.cardId));

  // Base Pals (5 aligned slots)
  const palsHead = document.createElement("div");
  palsHead.className = "zone-row-head";
  const palsLabel = document.createElement("span");
  palsLabel.className = "zone-label";
  palsLabel.textContent = `Base Pals (${board.pals.length} / 5)`;
  palsHead.appendChild(palsLabel);
  container.appendChild(palsHead);

  const palsGrid = document.createElement("div");
  palsGrid.className = "pals-grid";

  const combinedSlots: Array<{ kind: "live"; pal: BoardcastSideBoard["pals"][number] } | { kind: "ko"; target: BoardcastActionTarget }> = [
    ...board.pals.slice(0, 5).map((pal) => ({ kind: "live" as const, pal })),
  ];
  for (const ghost of koGhosts) {
    if (combinedSlots.length < 5) {
      combinedSlots.push({ kind: "ko", target: ghost });
    }
  }

  for (let slot = 0; slot < 5; slot += 1) {
    const entry = combinedSlots[slot];
    if (!entry) {
      const emptySlot = document.createElement("div");
      emptySlot.className = "pal-slot-empty";
      emptySlot.textContent = String(slot + 1);
      emptySlot.setAttribute("aria-label", `Empty Base Pal slot ${slot + 1}`);
      palsGrid.appendChild(emptySlot);
      continue;
    }

    if (entry.kind === "ko") {
      const tg = entry.target;
      const meta = resolveCardMeta(tg.cardId, tg.cardName);
      const cardBtn = document.createElement("button");
      cardBtn.type = "button";
      cardBtn.className = `board-card pal-card is-ko-ghost is-target-card${pinnedCardId === tg.cardId ? " is-selected" : ""}`;
      cardBtn.dataset.cardId = tg.cardId;
      cardBtn.dataset.side = sideKey;
      cardBtn.dataset.zone = "pal";
      cardBtn.setAttribute("aria-label", `${meta.name}, Knocked out`);

      const frame = document.createElement("div");
      frame.className = "card-art-frame";
      const fallback = document.createElement("span");
      fallback.className = "card-art-fallback";
      fallback.textContent = meta.name;
      fallback.hidden = true;
      frame.appendChild(createCardArtElement(meta, "card-art-img", () => { fallback.hidden = false; }));
      frame.appendChild(fallback);

      const badge = document.createElement("span");
      badge.className = "combat-badge is-ko";
      badge.textContent = tg.badge || "KO";
      frame.appendChild(badge);
      cardBtn.appendChild(frame);

      const metaBar = document.createElement("div");
      metaBar.className = "card-meta-bar";
      const nameTxt = document.createElement("span");
      nameTxt.className = "card-name";
      nameTxt.textContent = meta.name;
      metaBar.appendChild(nameTxt);
      const statLine = document.createElement("div");
      statLine.className = "card-stats-line";
      statLine.textContent = "Knocked out";
      metaBar.appendChild(statLine);
      cardBtn.appendChild(metaBar);

      cardBtn.addEventListener("mouseenter", () => previewCard(tg.cardId, meta.name));
      cardBtn.addEventListener("focus", () => previewCard(tg.cardId, meta.name));
      cardBtn.addEventListener("click", () => inspectCard(tg.cardId, meta.name, null));
      palsGrid.appendChild(cardBtn);
      continue;
    }

    const pal = entry.pal;
    const meta = resolveCardMeta(pal.cardId, pal.name);
    const targetHit = targetByCardId.get(pal.cardId);
    const isActing = actingCardId === pal.cardId;
    const isSelected = selectedSlot
      ? selectedSlot.side === sideKey && selectedSlot.zone === "pal" && selectedSlot.index === slot
      : pinnedCardId === pal.cardId;
    const damageTaken = pal.damageTaken && pal.damageTaken > 0 ? pal.damageTaken : 0;

    const cardBtn = document.createElement("button");
    cardBtn.type = "button";
    cardBtn.className =
      `board-card pal-card${pal.orientation === "rest" ? " is-rested" : ""}` +
      `${isActing ? " is-acting-card" : ""}` +
      `${targetHit ? (targetHit.kind === "assign" ? " is-target-assign" : " is-target-card") : ""}` +
      `${isSelected ? " is-selected" : ""}`;
    cardBtn.dataset.cardId = pal.cardId;
    cardBtn.dataset.side = sideKey;
    cardBtn.dataset.zone = "pal";
    cardBtn.dataset.slotIndex = String(slot);
    cardBtn.setAttribute(
      "aria-label",
      `${pal.name}, ${pal.orientation === "rest" ? "Rested" : "Standing"}${
        pal.power !== null ? `, Power ${pal.power}` : ""
      }${pal.strike !== null ? `, Strike ${pal.strike}` : ""}${
        damageTaken > 0 ? `, ${damageTaken} damage taken` : ""
      }`,
    );

    const frame = document.createElement("div");
    frame.className = "card-art-frame";
    const fallback = document.createElement("span");
    fallback.className = "card-art-fallback";
    fallback.textContent = pal.name;
    fallback.hidden = true;
    const img = createCardArtElement(meta, "card-art-img", () => {
      fallback.hidden = false;
    });
    frame.appendChild(img);
    frame.appendChild(fallback);

    if (damageTaken > 0) {
      const dmgChip = document.createElement("span");
      dmgChip.className = "damage-chip";
      dmgChip.textContent = `−${damageTaken}`;
      frame.appendChild(dmgChip);
    }

    if (pal.orientation === "rest") {
      const restTag = document.createElement("span");
      restTag.className = "orient-tag";
      restTag.textContent = "Rest";
      frame.appendChild(restTag);
    }

    if (targetHit) {
      const badge = document.createElement("span");
      badge.className = `combat-badge ${targetHit.kind === "ko" ? "is-ko" : "is-assign"}`;
      badge.textContent = targetHit.badge || (targetHit.kind === "ko" ? "KO" : "Target");
      frame.appendChild(badge);
    } else if (isActing && activeStep?.targets && activeStep.targets.length > 0) {
      const badge = document.createElement("span");
      badge.className = "combat-badge is-acting";
      badge.textContent = activeStep.targets.some((t) => t.kind === "ko") ? "Attack" : "Action";
      frame.appendChild(badge);
    }

    cardBtn.appendChild(frame);

    const metaBar = document.createElement("div");
    metaBar.className = "card-meta-bar";
    const nameTxt = document.createElement("span");
    nameTxt.className = "card-name";
    nameTxt.textContent = pal.name;
    metaBar.appendChild(nameTxt);

    const statLine = document.createElement("div");
    statLine.className = "card-stats-line";
    if (pal.power !== null) {
      const pwr = document.createElement("span");
      pwr.className = "stat-pwr";
      pwr.textContent = `P ${pal.power}`;
      statLine.appendChild(pwr);
    }
    if (pal.strike !== null) {
      const str = document.createElement("span");
      str.className = "stat-str";
      str.textContent = `S ${pal.strike}`;
      statLine.appendChild(str);
    }
    if (pal.assignedTo) {
      const asgn = document.createElement("span");
      asgn.className = "stat-assign";
      asgn.textContent = "Assigned";
      statLine.appendChild(asgn);
    }
    metaBar.appendChild(statLine);
    cardBtn.appendChild(metaBar);

    cardBtn.addEventListener("mouseenter", () => previewCard(pal.cardId, pal.name));
    cardBtn.addEventListener("focus", () => previewCard(pal.cardId, pal.name));
    cardBtn.addEventListener("click", () =>
      inspectCard(pal.cardId, pal.name, { side: sideKey, zone: "pal", index: slot }),
    );
    palsGrid.appendChild(cardBtn);
  }
  container.appendChild(palsGrid);

  // Structures & Gears compact horizontal strip
  if (board.structures.length > 0 || board.gears.length > 0) {
    const supportLabel = document.createElement("div");
    supportLabel.className = "zone-label";
    supportLabel.textContent = `Structures (${board.structures.length}) · Gears (${board.gears.length})`;
    container.appendChild(supportLabel);

    const supportRow = document.createElement("div");
    supportRow.className = "support-row";

    if (board.structures.length > 0) {
      const structList = document.createElement("div");
      structList.className = "struct-list";
      for (let stIdx = 0; stIdx < board.structures.length; stIdx += 1) {
        const st = board.structures[stIdx]!;
        const meta = resolveCardMeta(st.cardId, st.name);
        const targetHit = targetByCardId.get(st.cardId);
        const isActing = actingCardId === st.cardId;
        const isSelected = selectedSlot
          ? selectedSlot.side === sideKey && selectedSlot.zone === "structure" && selectedSlot.index === stIdx
          : pinnedCardId === st.cardId;
        const damageTaken = st.damageTaken && st.damageTaken > 0 ? st.damageTaken : 0;

        const btn = document.createElement("button");
        btn.type = "button";
        btn.className =
          `board-card struct-card${st.orientation === "rest" ? " is-rested" : ""}` +
          `${isActing ? " is-acting-card" : ""}` +
          `${targetHit ? " is-target-assign" : ""}` +
          `${isSelected ? " is-selected" : ""}`;
        btn.dataset.cardId = st.cardId;
        btn.dataset.side = sideKey;
        btn.dataset.zone = "structure";
        btn.dataset.slotIndex = String(stIdx);
        btn.setAttribute(
          "aria-label",
          `${st.name}, ${st.orientation === "rest" ? "Rested" : "Standing"}${
            st.durability !== null ? `, Durability ${st.durability}` : ""
          }${damageTaken > 0 ? `, ${damageTaken} damage taken` : ""}`,
        );

        const frame = document.createElement("div");
        frame.className = "card-art-frame";
        const fallback = document.createElement("span");
        fallback.className = "card-art-fallback";
        fallback.textContent = st.name;
        fallback.hidden = true;
        const img = createCardArtElement(meta, "card-art-img", () => {
          fallback.hidden = false;
        });
        frame.appendChild(img);
        frame.appendChild(fallback);
        if (st.orientation === "rest") {
          const restTag = document.createElement("span");
          restTag.className = "orient-tag";
          restTag.textContent = "Rest";
          frame.appendChild(restTag);
        }
        btn.appendChild(frame);

        const metaBar = document.createElement("div");
        metaBar.className = "card-meta-bar";
        const nm = document.createElement("span");
        nm.className = "card-name";
        nm.textContent = st.name;
        metaBar.appendChild(nm);

        if (st.durability !== null || targetHit || damageTaken > 0) {
          const statLine = document.createElement("div");
          statLine.className = "card-stats-line";
          if (st.durability !== null) {
            const dur = document.createElement("span");
            dur.className = "stat-dur";
            dur.textContent = `Dur ${st.durability}`;
            statLine.appendChild(dur);
          }
          if (damageTaken > 0) {
            const dmg = document.createElement("span");
            dmg.className = "stat-dmg";
            dmg.textContent = `−${damageTaken} dmg`;
            statLine.appendChild(dmg);
          }
          if (targetHit) {
            const tgLbl = document.createElement("span");
            tgLbl.className = "stat-assign";
            tgLbl.textContent = targetHit.badge || "Assigned";
            statLine.appendChild(tgLbl);
          }
          metaBar.appendChild(statLine);
        }
        btn.appendChild(metaBar);

        btn.addEventListener("mouseenter", () => previewCard(st.cardId, st.name));
        btn.addEventListener("focus", () => previewCard(st.cardId, st.name));
        btn.addEventListener("click", () =>
          inspectCard(st.cardId, st.name, { side: sideKey, zone: "structure", index: stIdx }),
        );
        structList.appendChild(btn);
      }
      supportRow.appendChild(structList);
    }

    if (board.gears.length > 0) {
      const gearList = document.createElement("div");
      gearList.className = "gear-list";
      for (let gIdx = 0; gIdx < board.gears.length; gIdx += 1) {
        const gear = board.gears[gIdx]!;
        const isSelected = selectedSlot
          ? selectedSlot.side === sideKey && selectedSlot.zone === "gear" && selectedSlot.index === gIdx
          : pinnedCardId === gear.cardId;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `board-card gear-card${gear.orientation === "rest" ? " is-rested" : ""}${
          isSelected ? " is-selected" : ""
        }`;
        btn.dataset.cardId = gear.cardId;
        btn.dataset.side = sideKey;
        btn.dataset.zone = "gear";
        btn.dataset.slotIndex = String(gIdx);
        const nm = document.createElement("span");
        nm.className = "card-name";
        nm.textContent = `${gear.name}${gear.orientation === "rest" ? " · Rested" : ""}`;
        btn.appendChild(nm);
        btn.addEventListener("mouseenter", () => previewCard(gear.cardId, gear.name));
        btn.addEventListener("focus", () => previewCard(gear.cardId, gear.name));
        btn.addEventListener("click", () =>
          inspectCard(gear.cardId, gear.name, { side: sideKey, zone: "gear", index: gIdx }),
        );
        gearList.appendChild(btn);
      }
      supportRow.appendChild(gearList);
    }

    container.appendChild(supportRow);
  }

  // Economy & Piles row: Soul Area + Graveyard + Deck
  const economy = document.createElement("div");
  economy.className = "economy-row";

  const soulZone = document.createElement("div");
  soulZone.className = "soul-zone";
  const soulLbl = document.createElement("span");
  soulLbl.className = "zone-label";
  soulLbl.textContent = "Souls";
  soulZone.appendChild(soulLbl);

  const pips = document.createElement("div");
  pips.className = "soul-pips";
  pips.setAttribute("aria-hidden", "true");
  const standingVisual = Math.min(10, Math.max(0, board.souls.standing));
  const restedVisual = Math.min(10, Math.max(0, board.souls.rested));
  for (let i = 0; i < standingVisual; i += 1) {
    const pip = document.createElement("span");
    pip.className = "soul-pip is-ready";
    pips.appendChild(pip);
  }
  for (let i = 0; i < restedVisual; i += 1) {
    const pip = document.createElement("span");
    pip.className = "soul-pip is-rested";
    pips.appendChild(pip);
  }
  soulZone.appendChild(pips);

  const soulCount = document.createElement("span");
  soulCount.className = "soul-count-text";
  soulCount.textContent = `${board.souls.standing} ready · ${board.souls.rested} rest (${board.souls.total})`;
  soulZone.appendChild(soulCount);
  economy.appendChild(soulZone);

  const pilesZone = document.createElement("div");
  pilesZone.className = "piles-zone";

  if (board.graveyardTop) {
    const gyMeta = resolveCardMeta(board.graveyardTop);
    const gyBtn = document.createElement("button");
    gyBtn.type = "button";
    gyBtn.className = "mini-btn";
    gyBtn.textContent = `GY (${board.graveyardSeen.length || 1}): ${gyMeta.name}`;
    gyBtn.addEventListener("mouseenter", () => previewCard(gyMeta.id, gyMeta.name));
    gyBtn.addEventListener("focus", () => previewCard(gyMeta.id, gyMeta.name));
    gyBtn.addEventListener("click", () => inspectCard(gyMeta.id, gyMeta.name));
    pilesZone.appendChild(gyBtn);
  } else {
    const gyEmpty = document.createElement("span");
    gyEmpty.className = "pile-chip";
    gyEmpty.textContent = "GY 0";
    pilesZone.appendChild(gyEmpty);
  }

  const deckChip = document.createElement("span");
  deckChip.className = "pile-chip";
  deckChip.textContent = `Deck ${board.deckRemaining}`;
  pilesZone.appendChild(deckChip);
  economy.appendChild(pilesZone);

  container.appendChild(economy);
}

// --- Key Moments Quick-Jump Identification & Rendering ---

function compactCardLabel(name: string): string {
  const base = name.split(/\s+[–—-]\s+/)[0]?.trim() || name.trim();
  if (base.length <= 16) return base;
  return `${base.slice(0, 15).trimEnd()}…`;
}

function parseDamageFromBadge(badge?: string): number | null {
  if (!badge) return null;
  const match = /[−-](\d{2,4})/.exec(badge);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function identifyKeyMoments(doc: PalworldBoardcastV1): readonly KeyMoment[] {
  const candidates: KeyMoment[] = [];

  for (let turnIndex = 0; turnIndex < doc.turns.length; turnIndex += 1) {
    const turn = doc.turns[turnIndex]!;
    const steps = getTurnSteps(turn);

    let totalKoTargets = 0;
    let maxStepKoCount = 0;
    let bestKoStepIdx = -1;
    let bestKoDamage = 0;
    let bestKoHeadline = "";
    let bestKoSide: PalworldPlayerSide = turn.activePlayer;
    let bestKoTime = turn.tStartSec;

    let bestDamageStepIdx = -1;
    let bestDamageBadge = "";
    let bestDamageHeadline = "";
    let bestDamageSide: PalworldPlayerSide = turn.activePlayer;
    let bestDamageTime = turn.tStartSec;

    let bestMajorPalScore = 0;
    let bestMajorPalName = "";
    let bestMajorPalStepIdx = -1;
    let bestMajorPalSide: PalworldPlayerSide = turn.activePlayer;
    let bestMajorPalTime = turn.tStartSec;
    let palDeployCount = 0;
    let eventCastCount = 0;
    let koEventFallbackCount = 0;

    for (let sIdx = 0; sIdx < steps.length; sIdx += 1) {
      const step = steps[sIdx]!;
      const targets = step.targets ?? [];
      const koTargets = targets.filter((t) => t.kind === "ko");
      if (koTargets.length > 0) {
        totalKoTargets += koTargets.length;
        let stepMaxDmg = 0;
        for (const kt of koTargets) {
          const dmg = parseDamageFromBadge(kt.badge);
          if (dmg !== null && dmg > stepMaxDmg) stepMaxDmg = dmg;
        }
        if (
          koTargets.length > maxStepKoCount ||
          (koTargets.length === maxStepKoCount && stepMaxDmg > bestKoDamage) ||
          bestKoStepIdx < 0
        ) {
          maxStepKoCount = Math.max(maxStepKoCount, koTargets.length);
          bestKoDamage = Math.max(bestKoDamage, stepMaxDmg);
          bestKoStepIdx = sIdx;
          bestKoHeadline = step.headline;
          bestKoSide = step.side;
          bestKoTime = step.tSec;
        }
      } else {
        const combatTarget = targets.find((t) => t.kind === "damage" || t.kind === "effect");
        if (combatTarget && bestDamageStepIdx < 0) {
          bestDamageStepIdx = sIdx;
          bestDamageBadge = combatTarget.badge?.trim() || "Combat";
          bestDamageHeadline = step.headline;
          bestDamageSide = step.side;
          bestDamageTime = step.tSec;
        }
      }
    }

    for (let evIdx = 0; evIdx < turn.events.length; evIdx += 1) {
      const ev = turn.events[evIdx]!;
      if (ev.note === "ko_or_left") {
        koEventFallbackCount += 1;
      }
      if (ev.kind === "event_cast") {
        eventCastCount += 1;
      }
      if (ev.kind === "pal_deployed" && ev.cardId) {
        palDeployCount += 1;
        const meta = resolveCardMeta(ev.cardId, ev.cardName);
        const power = meta.power ?? 0;
        const cost = meta.cost ?? 0;
        const strike = meta.strike ?? 0;
        const isMajor = power >= 600 || cost >= 4 || strike >= 2;
        if (isMajor) {
          const palScore = 35 + Math.min(20, Math.floor(power / 50)) + (strike >= 2 ? 8 : 0);
          if (palScore > bestMajorPalScore) {
            bestMajorPalScore = palScore;
            bestMajorPalName = compactCardLabel(meta.name);
            const matchedStep = steps.findIndex((s) => s.eventIndex === evIdx);
            bestMajorPalStepIdx = matchedStep >= 0 ? matchedStep : 0;
            bestMajorPalSide = ev.side;
            bestMajorPalTime = ev.tSec;
          }
        }
      }
    }

    let score = 0;
    if (maxStepKoCount >= 2) {
      score += 120 + 25 * (maxStepKoCount - 1);
    }
    if (totalKoTargets > 0) {
      score += 80 * Math.min(totalKoTargets, 3) + Math.min(30, Math.floor(bestKoDamage / 40));
    } else if (koEventFallbackCount > 0) {
      score += 55 * Math.min(koEventFallbackCount, 2);
    }
    if (bestDamageStepIdx >= 0) {
      score += 32;
    }
    if (bestMajorPalScore > 0) {
      score += bestMajorPalScore;
    } else if (palDeployCount >= 2) {
      score += 24;
    }
    if (eventCastCount > 0) {
      score += 10;
    }

    if (score < 32) continue;

    // Slight tie-breaker toward later, higher-stakes turns.
    score += turnIndex * 0.1;

    const hasKo = totalKoTargets > 0 || koEventFallbackCount > 0;
    let tag: string;
    let stepIndex = 0;
    let side: PalworldPlayerSide = turn.activePlayer;
    let tSec = turn.tStartSec;
    let headline = `Turn ${turn.turnNumber}`;

    if (totalKoTargets > 0) {
      const koTotal = Math.max(maxStepKoCount, totalKoTargets);
      if (koTotal >= 2) {
        tag = `${koTotal}× KO`;
      } else if (bestKoDamage > 0) {
        tag = `−${bestKoDamage} KO`;
      } else {
        tag = "KO";
      }
      stepIndex = bestKoStepIdx >= 0 ? bestKoStepIdx : 0;
      side = bestKoSide;
      tSec = bestKoTime;
      headline = bestKoHeadline || tag;
    } else if (koEventFallbackCount > 0) {
      tag = koEventFallbackCount >= 2 ? `${koEventFallbackCount}× KO` : "KO";
      const koEvIdx = turn.events.findIndex((e) => e.note === "ko_or_left");
      const matchedStep = koEvIdx >= 0 ? steps.findIndex((s) => s.eventIndex === koEvIdx) : -1;
      stepIndex = matchedStep >= 0 ? matchedStep : 0;
      const koEv = koEvIdx >= 0 ? turn.events[koEvIdx]! : null;
      side = turn.activePlayer;
      tSec = koEv?.tSec ?? turn.tStartSec;
      headline = koEv?.summary ?? tag;
    } else if (bestMajorPalScore > 0) {
      tag = bestMajorPalName;
      stepIndex = bestMajorPalStepIdx >= 0 ? bestMajorPalStepIdx : 0;
      side = bestMajorPalSide;
      tSec = bestMajorPalTime;
      headline = `${bestMajorPalName} deployed`;
    } else {
      tag = bestDamageBadge || "Combat";
      stepIndex = bestDamageStepIdx >= 0 ? bestDamageStepIdx : 0;
      side = bestDamageSide;
      tSec = bestDamageTime;
      headline = bestDamageHeadline || tag;
    }

    candidates.push({
      turnIndex,
      turnNumber: turn.turnNumber,
      stepIndex: steps.length > 0 ? Math.max(0, Math.min(steps.length - 1, stepIndex)) : -1,
      side,
      isKo: hasKo,
      tag,
      tSec,
      tooltip: `Turn ${turn.turnNumber} · ${formatTime(tSec)} · ${headline}`,
      score,
    });
  }

  return candidates
    .sort((a, b) => b.score - a.score)
    .slice(0, 4)
    .sort((a, b) => a.turnIndex - b.turnIndex);
}

function renderKeyMoments(): void {
  clearEl(keyMomentsListEl);
  if (!currentBoardcast || currentBoardcast.turns.length === 0) {
    keyMomentsBarEl.hidden = true;
    return;
  }

  const moments = identifyKeyMoments(currentBoardcast);
  if (moments.length === 0) {
    keyMomentsBarEl.hidden = true;
    return;
  }

  keyMomentsBarEl.hidden = false;
  for (const moment of moments) {
    const btn = document.createElement("button");
    btn.type = "button";
    const isActive = moment.turnIndex === activeTurnIndex;
    btn.className = `key-moment-btn${moment.isKo ? " is-ko" : ""}${isActive ? " is-active" : ""}`;
    btn.title = moment.tooltip;
    if (isActive) {
      btn.setAttribute("aria-current", "step");
    }

    const dot = document.createElement("span");
    dot.className = `key-moment-dot ${moment.isKo ? "is-ko" : `side-${moment.side}`}`;
    dot.setAttribute("aria-hidden", "true");
    btn.appendChild(dot);

    const turnSpan = document.createElement("span");
    turnSpan.className = "key-moment-turn";
    turnSpan.textContent = `T${moment.turnNumber}`;
    btn.appendChild(turnSpan);

    const sep = document.createElement("span");
    sep.className = "key-moment-sep";
    sep.setAttribute("aria-hidden", "true");
    sep.textContent = "·";
    btn.appendChild(sep);

    const tagSpan = document.createElement("span");
    tagSpan.className = "key-moment-tag";
    tagSpan.textContent = moment.tag;
    btn.appendChild(tagSpan);

    btn.addEventListener("click", () => {
      selectTurn(moment.turnIndex, {
        seekVideo: true,
        scrollChip: true,
        announceTurn: true,
        ...(moment.stepIndex >= 0 ? { stepIndex: moment.stepIndex } : {}),
      });
    });

    keyMomentsListEl.appendChild(btn);
  }
}

// --- Turn Scrubber (with visual card-art thumbnails), Fork Bar, Event Log, and Decklists ---

function renderTurnStrip(): void {
  clearEl(turnStripEl);
  if (!currentBoardcast || currentBoardcast.turns.length === 0) {
    prevTurnBtn.disabled = true;
    nextTurnBtn.disabled = true;
    turnReadoutEl.textContent = "No turns available";
    return;
  }

  const turns = currentBoardcast.turns;
  prevTurnBtn.disabled = activeTurnIndex <= 0;
  nextTurnBtn.disabled = activeTurnIndex >= turns.length - 1;

  for (let idx = 0; idx < turns.length; idx += 1) {
    const turn = turns[idx]!;
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    const isActive = idx === activeTurnIndex;
    const activeName = currentBoardcast.players[turn.activePlayer] || turn.activePlayer.toUpperCase();
    const featuredIds = getTurnFeaturedCards(turn);
    const featuredNames = featuredIds.map((id) => resolveCardMeta(id).name).join(", ");
    btn.className = `turn-chip side-${turn.activePlayer}${isActive ? " is-active" : ""}`;
    btn.title =
      `Turn ${turn.turnNumber} · ${activeName} · ${formatTime(turn.tStartSec)} (${turn.events.length} events)` +
      (featuredNames ? ` · ${featuredNames}` : "");
    if (isActive) {
      btn.setAttribute("aria-current", "step");
    }

    const dot = document.createElement("span");
    dot.className = `turn-dot side-${turn.activePlayer}`;
    dot.setAttribute("aria-hidden", "true");
    btn.appendChild(dot);

    const num = document.createElement("span");
    num.className = "turn-chip-num";
    num.textContent = `T${turn.turnNumber}`;
    btn.appendChild(num);

    const time = document.createElement("span");
    time.className = "turn-chip-time";
    time.textContent = formatTime(turn.tStartSec);
    btn.appendChild(time);

    if (featuredIds.length > 0) {
      const thumbs = document.createElement("span");
      thumbs.className = "turn-thumbs";
      thumbs.setAttribute("aria-hidden", "true");
      for (const cid of featuredIds.slice(0, 3)) {
        const meta = resolveCardMeta(cid);
        const img = createCardArtElement(meta, "turn-thumb");
        img.alt = "";
        thumbs.appendChild(img);
      }
      btn.appendChild(thumbs);
    }

    btn.addEventListener("click", () => {
      selectTurn(idx, { seekVideo: true, scrollChip: true, announceTurn: true });
    });

    li.appendChild(btn);
    turnStripEl.appendChild(li);
  }
}

function renderTimePill(timeOfDay: "day" | "night"): void {
  clearEl(boardTimePill);
  boardTimePill.className = `meta-chip ${timeOfDay === "night" ? "meta-night" : "meta-day"}`;
  boardTimePill.appendChild(createSvgIcon(timeOfDay === "night" ? "moon" : "sun"));
  const txt = document.createElement("span");
  txt.textContent = timeOfDay === "night" ? "Night" : "Day";
  boardTimePill.appendChild(txt);
}

function computeActiveForkCodes(turn: BoardcastTurn, p1Board: BoardcastSideBoard, p2Board: BoardcastSideBoard) {
  if (!currentBoardcast) return null;
  const p1Life = getEffectiveLife(turn, "p1", p1Board);
  const p2Life = getEffectiveLife(turn, "p2", p2Board);
  const hasOverride = hasUnsavedEdits || explicitTurnLifeOverrides.has(turn.turnNumber) || activeStepIndex >= 0;
  if (!hasOverride) {
    return {
      forkP1Code: turn.forkP1Code,
      forkP2Code: turn.forkP2Code,
      forkP1Url: turn.forkP1Url,
      forkP2Url: turn.forkP2Url,
    };
  }
  const srcTag = buildSrcTagForTurn(currentBoardcast, turn);
  return buildTurnForkCodes(
    {
      turnNumber: turn.turnNumber,
      activePlayer: turn.activePlayer,
      timeOfDay: turn.timeOfDay,
      p1: { ...p1Board, life: p1Life },
      p2: { ...p2Board, life: p2Life },
    },
    currentBoardcast.players.p1.trim() || p1Board.label,
    currentBoardcast.players.p2.trim() || p2Board.label,
    currentBoardcast.inferredDecks.p1,
    currentBoardcast.inferredDecks.p2,
    srcTag,
  );
}

function renderActiveTurn(): void {
  if (!currentBoardcast || currentBoardcast.turns.length === 0) {
    currentForkCodes = null;
    forkTurnMetaEl.textContent = "—";
    setLinkState(forkP1Link, null, "Fork turn as P1", true);
    setLinkState(forkP2Link, null, "Fork as P2", true);
    copyForkBtn.disabled = true;
    copyPlayLinkBtn.disabled = true;
    boardTurnPill.className = "meta-chip";
    boardTurnPill.textContent = "Turn —";
    renderTimePill("day");
    clearEl(topSideBoardEl);
    clearEl(bottomSideBoardEl);
    if (boardArrowLayer) clearEl(boardArrowLayer);
    syncEditorLifeControls(null, null, null);
    dividerLabelEl.textContent = "No turns in this Boardcast replay";
    return;
  }

  const turns = currentBoardcast.turns;
  const turn = turns[activeTurnIndex]!;
  const steps = getTurnSteps(turn);
  const activeStep =
    activeStepIndex >= 0 && activeStepIndex < steps.length ? steps[activeStepIndex]! : null;

  const p1Board = resolveStepSideBoard(turn.p1, activeStep?.p1);
  const p2Board = resolveStepSideBoard(turn.p2, activeStep?.p2);
  const p1Name = currentBoardcast.players.p1.trim() || turn.p1.label;
  const p2Name = currentBoardcast.players.p2.trim() || turn.p2.label;
  const activeName = turn.activePlayer === "p1" ? p1Name : p2Name;

  turnReadoutEl.textContent =
    `Turn ${turn.turnNumber} of ${turns.length} · ${activeName} · ${formatTime(turn.tStartSec)}–${formatTime(turn.tEndSec)}`;

  boardTurnPill.className = `meta-chip meta-${turn.activePlayer}`;
  boardTurnPill.textContent = `Turn ${turn.turnNumber} · ${activeName}`;
  renderTimePill(turn.timeOfDay);

  // Active play callout card
  renderPlayCallout(turn, steps, activeStep);

  // Dynamic fork codes (reflect live step + any Life adjustments!)
  currentForkCodes = computeActiveForkCodes(turn, p1Board, p2Board);
  forkTurnMetaEl.textContent =
    `Turn ${turn.turnNumber} · ${formatTime(activeStep?.tSec ?? turn.snapshotSec ?? turn.tStartSec)}`;
  setLinkState(forkP1Link, currentForkCodes?.forkP1Url ?? turn.forkP1Url, `Fork T${turn.turnNumber} as ${p1Name}`, true);
  setLinkState(forkP2Link, currentForkCodes?.forkP2Url ?? turn.forkP2Url, `As ${p2Name}`, true);
  copyForkBtn.disabled = false;
  copyForkBtn.textContent = perspectiveFlipped ? "Copy P2 code" : "Copy P1 code";

  // Digital Mirror Board (respect perspective flip + active step state)
  const topKey: PalworldPlayerSide = perspectiveFlipped ? "p1" : "p2";
  const bottomKey: PalworldPlayerSide = perspectiveFlipped ? "p2" : "p1";
  const topBoard = topKey === "p1" ? p1Board : p2Board;
  const bottomBoard = bottomKey === "p1" ? p1Board : p2Board;
  renderSideBoard(topSideBoardEl, turn, topKey, topBoard, turn.activePlayer === topKey, "Opponent", activeStep);
  renderSideBoard(bottomSideBoardEl, turn, bottomKey, bottomBoard, turn.activePlayer === bottomKey, "You", activeStep);
  syncEditorLifeControls(turn, p1Board, p2Board);

  dividerLabelEl.textContent = activeStep
    ? `Turn ${turn.turnNumber} · Play ${activeStepIndex + 1}/${steps.length} · ${formatTime(activeStep.tSec)}`
    : `Turn ${turn.turnNumber} · ${activeName} to act · ${turn.events.length} action${turn.events.length === 1 ? "" : "s"}`;

  // Draw SVG targeting / assignment / KO arrows after DOM layout settles
  window.requestAnimationFrame(() => drawBoardArrows(activeStep));

  // Auto-populate Spotlight with acting card or first visible card if nothing pinned yet
  if (!pinnedCardId) {
    const focusCard =
      activeStep?.actingCardId ??
      bottomBoard.pals[0]?.cardId ??
      topBoard.pals[0]?.cardId ??
      bottomBoard.structures[0]?.cardId ??
      turn.events.find((e) => e.cardId)?.cardId ??
      null;
    if (focusCard && focusCard !== selectedCardId) renderSpotlight(focusCard);
  }

  renderEventLog();
  publishObsState();
}

function selectStep(nextStepIdx: number, opts: { seekVideo: boolean; announceStep: boolean }): void {
  if (!currentBoardcast) return;
  const turn = currentBoardcast.turns[activeTurnIndex];
  if (!turn) return;
  const steps = getTurnSteps(turn);
  if (steps.length === 0) return;
  const clamped = Math.max(0, Math.min(steps.length - 1, nextStepIdx));
  activeStepIndex = clamped;
  selectedSlot = null;
  renderActiveTurn();
  renderKeyMoments();
  syncUrlParams();
  renderSpotlightForCurrentSelection();
  const step = steps[clamped]!;
  if (opts.seekVideo) {
    seekActiveStream(step.tSec);
  }
  if (opts.announceStep) {
    announce(`Turn ${turn.turnNumber}, play ${clamped + 1} of ${steps.length}: ${step.headline}`);
  }
}

function renderEventLog(): void {
  eventsScopeTurnBtn.classList.toggle("is-active", eventScope === "turn");
  eventsScopeTurnBtn.setAttribute("aria-pressed", String(eventScope === "turn"));
  eventsScopeAllBtn.classList.toggle("is-active", eventScope === "all");
  eventsScopeAllBtn.setAttribute("aria-pressed", String(eventScope === "all"));

  clearEl(eventLogEl);
  if (!currentBoardcast) {
    eventCountEl.textContent = "0 events";
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = "Load a Boardcast replay to inspect play-by-play actions and card effects.";
    eventLogEl.appendChild(li);
    return;
  }

  const activeTurn = currentBoardcast.turns[activeTurnIndex];
  const activeSteps = activeTurn ? getTurnSteps(activeTurn) : [];
  const activeEventIdx =
    activeStepIndex >= 0 && activeStepIndex < activeSteps.length
      ? activeSteps[activeStepIndex]!.eventIndex
      : -1;

  const list: readonly BoardcastEvent[] =
    eventScope === "turn" ? (activeTurn?.events ?? []) : currentBoardcast.events;

  eventCountEl.textContent = `${list.length} event${list.length === 1 ? "" : "s"}`;

  if (list.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent =
      eventScope === "turn"
        ? "No tracked events during this turn window."
        : "No tracked events in this replay.";
    eventLogEl.appendChild(li);
    return;
  }

  for (let i = 0; i < list.length; i += 1) {
    const ev = list[i]!;
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    const isCurrentStep = eventScope === "turn" && i === activeEventIdx;
    btn.className = `event-card${isCurrentStep ? " is-active-step" : ""}`;

    const topRow = document.createElement("div");
    topRow.className = "event-card-top";

    const ts = document.createElement("span");
    ts.className = "event-time";
    ts.textContent =
      eventScope === "all" && ev.turnNumber !== undefined
        ? `T${ev.turnNumber} · ${formatTime(ev.tSec)}`
        : formatTime(ev.tSec);
    topRow.appendChild(ts);

    const sideBadge = document.createElement("span");
    sideBadge.className = `event-side-badge side-${ev.side}`;
    sideBadge.textContent = ev.side.toUpperCase();
    topRow.appendChild(sideBadge);

    if (ev.note) {
      const noteBadge = document.createElement("span");
      noteBadge.className = "event-note-badge";
      noteBadge.textContent =
        ev.note === "attack_or_rest"
          ? "Attack / Rest"
          : ev.note === "ko_or_left"
            ? "KO / Left"
            : ev.note;
      topRow.appendChild(noteBadge);
    }

    const summary = document.createElement("span");
    summary.className = "event-summary";
    summary.textContent = ev.summary;
    topRow.appendChild(summary);
    btn.appendChild(topRow);

    if (ev.subEffects && ev.subEffects.length > 0) {
      const effect = document.createElement("p");
      effect.className = "event-effect";
      effect.textContent = ev.subEffects.join("\n");
      btn.appendChild(effect);
    } else if (ev.effectText) {
      const effect = document.createElement("p");
      effect.className = "event-effect";
      effect.textContent = ev.effectText;
      btn.appendChild(effect);
    }

    btn.addEventListener("click", () => {
      if (eventScope === "all" && ev.turnNumber !== undefined && currentBoardcast) {
        const matchedIdx = currentBoardcast.turns.findIndex((t) => t.turnNumber === ev.turnNumber);
        if (matchedIdx >= 0 && matchedIdx !== activeTurnIndex) {
          selectTurn(matchedIdx, { seekVideo: false, scrollChip: true, announceTurn: false });
        }
      }
      const currTurn = currentBoardcast?.turns[activeTurnIndex];
      if (currTurn) {
        const currSteps = getTurnSteps(currTurn);
        const targetEvIdx =
          eventScope === "turn"
            ? i
            : currTurn.events.findIndex((e) => e.tSec === ev.tSec && e.summary === ev.summary);
        const stepIdx = currSteps.findIndex((s) => s.eventIndex === targetEvIdx);
        if (stepIdx >= 0) {
          activeStepIndex = stepIdx;
          selectedSlot = null;
          renderActiveTurn();
          renderKeyMoments();
          syncUrlParams();
        }
      }
      seekActiveStream(ev.tSec);
      if (ev.cardId) {
        inspectCard(ev.cardId, ev.cardName, null);
      } else if (editMode) {
        renderSpotlightForCurrentSelection();
      }
    });

    li.appendChild(btn);
    eventLogEl.appendChild(li);
  }
}

function renderInferredDeckPanel(): void {
  deckTabP1.classList.toggle("is-active", activeDeckSide === "p1");
  deckTabP1.setAttribute("aria-pressed", String(activeDeckSide === "p1"));
  deckTabP2.classList.toggle("is-active", activeDeckSide === "p2");
  deckTabP2.setAttribute("aria-pressed", String(activeDeckSide === "p2"));

  clearEl(deckListEl);
  clearEl(deckColorTagsEl);
  deckColorTagsEl.hidden = true;
  if (!currentBoardcast) {
    deckPlayerNameEl.textContent = activeDeckSide === "p1" ? "Player 1" : "Player 2";
    deckSummaryEl.textContent = "0 main · 0 soul";
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = "Inferred decklists appear here once a Boardcast replay is loaded.";
    deckListEl.appendChild(li);
    copyDeckBtn.disabled = true;
    copyPwcBtn.disabled = true;
    setLinkState(openDeckLink, null, "Open deck builder", true);
    return;
  }

  const playerName =
    currentBoardcast.players[activeDeckSide].trim() || (activeDeckSide === "p1" ? "Player 1" : "Player 2");
  const deck = currentBoardcast.inferredDecks[activeDeckSide];
  deckPlayerNameEl.textContent = playerName;
  const deckColors = resolveDeckColors(currentBoardcast, activeDeckSide);
  if (deckColors.length > 0) {
    for (const colorName of deckColors) {
      deckColorTagsEl.appendChild(createDeckColorTagElement(colorName));
    }
    deckColorTagsEl.hidden = false;
  }
  deckSummaryEl.textContent = `${deck.totalMainCopies} main · ${deck.totalSoulCopies} soul`;

  const entries = [...deck.main, ...deck.soul];
  if (entries.length === 0) {
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = `No cards inferred for ${playerName}.`;
    deckListEl.appendChild(li);
  } else {
    for (const entry of entries) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "deck-item-btn";

      const mainWrap = document.createElement("span");
      mainWrap.className = "deck-item-main";
      const idSpan = document.createElement("span");
      idSpan.className = "deck-item-id";
      idSpan.textContent = entry.cardId;
      const nameSpan = document.createElement("span");
      nameSpan.className = "deck-item-name";
      nameSpan.textContent = entry.name;
      mainWrap.appendChild(idSpan);
      mainWrap.appendChild(nameSpan);

      const qtySpan = document.createElement("span");
      qtySpan.className = "deck-item-qty";
      qtySpan.textContent = `${entry.count}×`;

      btn.appendChild(mainWrap);
      btn.appendChild(qtySpan);

      btn.addEventListener("mouseenter", () => previewCard(entry.cardId, entry.name));
      btn.addEventListener("focus", () => previewCard(entry.cardId, entry.name));
      btn.addEventListener("click", () => inspectCard(entry.cardId, entry.name));
      li.appendChild(btn);
      deckListEl.appendChild(li);
    }
  }

  copyDeckBtn.disabled = !deck.textList;
  copyPwcBtn.disabled = !deck.pwcCode;
  setLinkState(openDeckLink, deck.palworldCenterImportUrl, "Open deck builder", true);
}

function selectTurn(
  index: number,
  opts: { seekVideo: boolean; scrollChip: boolean; announceTurn: boolean; stepIndex?: number },
): void {
  if (!currentBoardcast || currentBoardcast.turns.length === 0) return;
  const clamped = Math.max(0, Math.min(currentBoardcast.turns.length - 1, index));
  activeTurnIndex = clamped;
  const turn = currentBoardcast.turns[activeTurnIndex]!;
  const steps = getTurnSteps(turn);
  if (opts.stepIndex !== undefined && steps.length > 0) {
    activeStepIndex = Math.max(0, Math.min(steps.length - 1, opts.stepIndex));
  } else {
    activeStepIndex = getDefaultStepIndexForTurn(turn);
  }
  selectedSlot = null;

  renderTurnStrip();
  renderKeyMoments();
  renderActiveTurn();
  syncUrlParams();
  if (editMode) {
    renderSpotlightForCurrentSelection();
  }

  if (opts.scrollChip) {
    const activeChip = turnStripEl.querySelector<HTMLButtonElement>(".turn-chip.is-active");
    activeChip?.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      inline: "center",
      block: "nearest",
    });
  }
  if (opts.seekVideo) {
    const seekT = activeStepIndex >= 0 && steps[activeStepIndex] ? steps[activeStepIndex]!.tSec : turn.tStartSec;
    seekActiveStream(seekT);
  }
  if (opts.announceTurn) {
    const who = currentBoardcast.players[turn.activePlayer] || turn.activePlayer.toUpperCase();
    announce(`Turn ${turn.turnNumber}, ${who} active at ${formatTime(turn.tStartSec)}`);
  }
}

// --- Multi-Match Library Selector ---

function findLibraryMatchBySlug(slug: string | null): LibraryEntry | null {
  if (!slug) return null;
  const trimmed = slug.trim();
  if (!trimmed) return null;
  const exact = libraryMatches.find((m) => m.id === trimmed);
  if (exact) return exact;
  const lower = trimmed.toLowerCase();
  const ci = libraryMatches.find((m) => m.id.toLowerCase() === lower);
  if (ci) return ci;
  const normalized = slugifyMatchId(trimmed).toLowerCase();
  return libraryMatches.find((m) => slugifyMatchId(m.id).toLowerCase() === normalized) ?? null;
}

function renderLibrarySelector(): void {
  clearEl(librarySelectEl);
  if (libraryMatches.length <= 1) {
    libraryWrapEl.hidden = true;
    matchTitleEl.hidden = false;
    return;
  }
  const currentSlug = currentBoardcast ? slugifyMatchId(currentBoardcast.id) : null;
  for (const m of libraryMatches) {
    const opt = document.createElement("option");
    opt.value = m.dataUrl;
    opt.textContent = m.turns ? `${m.title} (${m.turns}T)` : m.title;
    if (
      currentBoardcast &&
      (m.id === activeMatchSlug || m.id === currentBoardcast.id || m.id === currentSlug)
    ) {
      opt.selected = true;
    }
    librarySelectEl.appendChild(opt);
  }
  libraryWrapEl.hidden = false;
  matchTitleEl.hidden = true;
}

async function fetchLibraryManifest(): Promise<void> {
  try {
    const resp = await fetch("/boardcast-library.json");
    if (!resp.ok) return;
    const raw = (await resp.json()) as { matches?: unknown };
    if (!Array.isArray(raw.matches)) return;
    libraryMatches = raw.matches.filter(
      (m): m is LibraryEntry =>
        typeof m === "object" &&
        m !== null &&
        typeof (m as Record<string, unknown>).id === "string" &&
        typeof (m as Record<string, unknown>).title === "string" &&
        typeof (m as Record<string, unknown>).dataUrl === "string",
    );
    renderLibrarySelector();
  } catch {
    // Library manifest is optional; fail silently.
  }
}

// --- Boardcast Document Validation & Loading ---

function isValidBoardcastDoc(raw: unknown): raw is PalworldBoardcastV1 {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return false;
  const doc = raw as Record<string, unknown>;
  if (doc.schemaVersion !== 1 || doc.kind !== "palworld-boardcast") return false;
  if (!Array.isArray(doc.turns) || !Array.isArray(doc.events)) return false;
  if (typeof doc.players !== "object" || doc.players === null) return false;
  if (typeof doc.source !== "object" || doc.source === null) return false;
  return true;
}

function loadBoardcastDocument(
  doc: PalworldBoardcastV1,
  originLabel: string,
  explicitMatchSlug?: string | null,
): void {
  originalBoardcast = structuredClone(doc);
  currentBoardcast = structuredClone(doc);
  pinnedCardId = null;
  selectedCardId = null;
  selectedSlot = null;
  hasUnsavedEdits = false;
  explicitTurnLifeOverrides.clear();
  explicitStepLifeOverrides.clear();

  const matchedLib =
    (explicitMatchSlug ? findLibraryMatchBySlug(explicitMatchSlug) : null) ??
    findLibraryMatchBySlug(doc.id);
  activeMatchSlug = explicitMatchSlug ?? matchedLib?.id ?? (slugifyMatchId(doc.id) || null);

  matchTitleEl.textContent = doc.title || doc.id || "Palworld TCG Replay";
  document.title = `${matchTitleEl.textContent} · Palworld Boardcast`;

  if (doc.event) {
    matchEventEl.textContent = doc.event;
    matchEventEl.hidden = false;
  } else {
    matchEventEl.textContent = "";
    matchEventEl.hidden = true;
  }

  deckTabP1.textContent = "P1";
  deckTabP2.textContent = "P2";

  const targetTurn = pendingInitialTurn;
  const targetStep = pendingInitialStep;
  pendingInitialTurn = null;
  pendingInitialStep = null;

  const matchedTurnIdx =
    targetTurn !== null
      ? doc.turns.findIndex((t) => t.turnNumber === targetTurn)
      : -1;
  const initialIdx = matchedTurnIdx >= 0 ? matchedTurnIdx : 0;
  activeTurnIndex = Math.min(Math.max(0, initialIdx), Math.max(0, doc.turns.length - 1));
  const initialTurn = doc.turns[activeTurnIndex];
  const initialSteps = initialTurn ? getTurnSteps(initialTurn) : [];
  if (targetStep !== null && initialSteps.length > 0) {
    activeStepIndex = Math.max(0, Math.min(initialSteps.length - 1, targetStep - 1));
  } else {
    activeStepIndex = initialTurn ? getDefaultStepIndexForTurn(initialTurn) : -1;
  }

  const initialStepObj =
    activeStepIndex >= 0 && activeStepIndex < initialSteps.length ? initialSteps[activeStepIndex]! : null;
  const initialClockSec = initialStepObj?.tSec ?? initialTurn?.tStartSec ?? 0;
  if (targetTurn !== null || targetStep !== null) {
    ignoreVideoSyncUntilMs = performance.now() + 2200;
  }

  syncEditorBarInputs();
  syncEditorUiState();
  setupVideoSource(doc);
  renderTurnStrip();
  renderKeyMoments();
  renderActiveTurn();
  renderInferredDeckPanel();
  renderLibrarySelector();
  updateStreamClockDisplay(initialClockSec);
  syncUrlParams();

  if (activeTurnIndex > 0) {
    const activeChip = turnStripEl.querySelector<HTMLButtonElement>(".turn-chip.is-active");
    activeChip?.scrollIntoView({
      behavior: "auto",
      inline: "center",
      block: "nearest",
    });
  }
  if (activeStreamMode === "video" && initialClockSec > 0) {
    localVideo.addEventListener(
      "loadedmetadata",
      () => {
        seekActiveStream(initialClockSec);
      },
      { once: true },
    );
  }

  statusBadge.title = originLabel;
  setStatus("ready", `${doc.turns.length} turns`);
  announce(`Loaded ${matchTitleEl.textContent} with ${doc.turns.length} turns.`);
}

async function copyWithFeedback(
  button: HTMLButtonElement,
  text: string,
  doneLabel: string,
  labelEl?: HTMLElement,
): Promise<void> {
  const targetEl = labelEl ?? button;
  const prevTimer = copyResetTimers.get(button);
  if (prevTimer !== undefined) {
    window.clearTimeout(prevTimer);
    copyResetTimers.delete(button);
  }
  const original = copyOriginalLabels.get(button) ?? targetEl.textContent ?? "";
  copyOriginalLabels.set(button, original);

  try {
    await navigator.clipboard.writeText(text);
    button.setAttribute("data-copied", "");
    targetEl.textContent = doneLabel;
    announce(doneLabel);
    const timer = window.setTimeout(() => {
      button.removeAttribute("data-copied");
      targetEl.textContent = copyOriginalLabels.get(button) ?? original;
      copyOriginalLabels.delete(button);
      copyResetTimers.delete(button);
    }, 1600);
    copyResetTimers.set(button, timer);
  } catch (err) {
    button.removeAttribute("data-copied");
    copyOriginalLabels.delete(button);
    setStatus("error", `Clipboard error: ${String(err)}`);
  }
}

async function loadFromFile(file: File): Promise<void> {
  try {
    const text = await file.text();
    const parsed: unknown = JSON.parse(text);
    if (!isValidBoardcastDoc(parsed)) {
      setStatus("error", "Invalid PalworldBoardcastV1 JSON");
      return;
    }
    pendingInitialTurn = null;
    pendingInitialStep = null;
    loadBoardcastDocument(parsed, file.name, null);
  } catch (err) {
    setStatus("error", `Failed to parse JSON: ${String(err)}`);
  }
}

async function fetchInitialBoardcast(
  url: string,
  label: string,
  silent404: boolean,
  explicitMatchSlug?: string | null,
): Promise<boolean> {
  try {
    const resp = await fetch(url);
    if (!resp.ok) {
      if (silent404 && resp.status === 404) {
        setStatus("idle", "Load boardcast.json");
        return false;
      }
      setStatus("error", `HTTP ${resp.status} loading ${label}`);
      return false;
    }
    const parsed: unknown = await resp.json();
    if (!isValidBoardcastDoc(parsed)) {
      setStatus("error", `Invalid Boardcast schema from ${label}`);
      return false;
    }
    loadBoardcastDocument(parsed, label, explicitMatchSlug);
    return true;
  } catch (err) {
    if (!silent404) {
      setStatus("error", `Load failed: ${String(err)}`);
    }
    return false;
  }
}

// --- Event Listeners ---

librarySelectEl.addEventListener("change", () => {
  const url = librarySelectEl.value;
  if (url && isSafeMediaUrl(url)) {
    const match = libraryMatches.find((m) => m.dataUrl === url);
    pendingInitialTurn = null;
    pendingInitialStep = null;
    void fetchInitialBoardcast(url, match?.id ?? "match.json", false, match?.id ?? null);
  }
});

boardcastFileInput.addEventListener("change", () => {
  const file = boardcastFileInput.files?.[0];
  if (file) void loadFromFile(file);
});

window.addEventListener("dragover", (ev) => {
  ev.preventDefault();
});

window.addEventListener("drop", (ev) => {
  ev.preventDefault();
  const file = ev.dataTransfer?.files?.[0];
  if (file && (file.name.endsWith(".json") || file.type === "application/json")) {
    void loadFromFile(file);
  }
});

editModeBtn.addEventListener("click", () => {
  toggleEditMode();
});

exportJsonBtn.addEventListener("click", () => {
  exportEditedBoardcast();
});

editorBarEl.addEventListener("submit", (ev) => {
  ev.preventDefault();
});

editTitleInput.addEventListener("input", () => {
  updateMatchMetadata("title", editTitleInput.value);
});

editEventInput.addEventListener("input", () => {
  updateMatchMetadata("event", editEventInput.value);
});

editP1Input.addEventListener("input", () => {
  updateMatchMetadata("p1", editP1Input.value);
});

editP2Input.addEventListener("input", () => {
  updateMatchMetadata("p2", editP2Input.value);
});

editorResetBtn.addEventListener("click", () => {
  resetAllEdits();
});

editorExportBtn.addEventListener("click", () => {
  exportEditedBoardcast();
});

editP1LifeDecBtn.addEventListener("click", () => {
  const turn = currentBoardcast?.turns[activeTurnIndex];
  if (turn) adjustTurnLife(turn, "p1", -1);
});

editP1LifeIncBtn.addEventListener("click", () => {
  const turn = currentBoardcast?.turns[activeTurnIndex];
  if (turn) adjustTurnLife(turn, "p1", 1);
});

editP2LifeDecBtn.addEventListener("click", () => {
  const turn = currentBoardcast?.turns[activeTurnIndex];
  if (turn) adjustTurnLife(turn, "p2", -1);
});

editP2LifeIncBtn.addEventListener("click", () => {
  const turn = currentBoardcast?.turns[activeTurnIndex];
  if (turn) adjustTurnLife(turn, "p2", 1);
});

obsOverlayBtn.addEventListener("click", () => {
  const nextVisible = obsOverlayBar.hidden;
  obsOverlayBar.hidden = !nextVisible;
  obsOverlayBtn.classList.toggle("is-active", nextVisible);
  obsOverlayBtn.setAttribute("aria-expanded", String(nextVisible));
  syncObsOverlayUrls();
  publishObsState();
});

obsLayoutSelect.addEventListener("change", () => {
  syncObsOverlayUrls();
});

obsCopyUrlBtn.addEventListener("click", () => {
  syncObsOverlayUrls();
  publishObsState();
  void copyWithFeedback(obsCopyUrlBtn, obsUrlInput.value, "Copied URL");
});

obsPushNowBtn.addEventListener("click", () => {
  publishObsState();
  setStatus("ready", "Pushed live state to OBS Overlay");
});

syncObsOverlayUrls();

flipBtn.addEventListener("click", () => {
  perspectiveFlipped = !perspectiveFlipped;
  flipBtn.setAttribute("aria-pressed", String(perspectiveFlipped));
  flipBtnLabel.textContent = perspectiveFlipped ? "View: P2 bottom" : "View: P1 bottom";
  renderActiveTurn();
  announce(perspectiveFlipped ? "Flipped board to Player 2 perspective" : "Flipped board to Player 1 perspective");
});

syncBtn.addEventListener("click", () => {
  autoFollow = !autoFollow;
  syncBtn.setAttribute("aria-pressed", String(autoFollow));
  syncBtn.classList.toggle("is-active", autoFollow);
  syncBtn.textContent = autoFollow ? "Auto-follow on" : "Auto-follow off";
});

prevTurnBtn.addEventListener("click", () => {
  selectTurn(activeTurnIndex - 1, { seekVideo: true, scrollChip: true, announceTurn: true });
});

nextTurnBtn.addEventListener("click", () => {
  selectTurn(activeTurnIndex + 1, { seekVideo: true, scrollChip: true, announceTurn: true });
});

prevStepBtn.addEventListener("click", () => {
  selectStep(activeStepIndex - 1, { seekVideo: true, announceStep: true });
});

nextStepBtn.addEventListener("click", () => {
  selectStep(activeStepIndex + 1, { seekVideo: true, announceStep: true });
});

copyPlayLinkBtn.addEventListener("click", () => {
  if (!currentBoardcast || currentBoardcast.turns.length === 0) return;
  syncUrlParams();
  void copyWithFeedback(copyPlayLinkBtn, window.location.href, "Copied link", copyPlayLinkLabelEl);
});

eventsScopeTurnBtn.addEventListener("click", () => {
  eventScope = "turn";
  renderEventLog();
  publishObsState();
});

eventsScopeAllBtn.addEventListener("click", () => {
  eventScope = "all";
  renderEventLog();
  publishObsState();
});

deckTabP1.addEventListener("click", () => {
  activeDeckSide = "p1";
  renderInferredDeckPanel();
});

deckTabP2.addEventListener("click", () => {
  activeDeckSide = "p2";
  renderInferredDeckPanel();
});

copyForkBtn.addEventListener("click", () => {
  const turn = currentBoardcast?.turns[activeTurnIndex];
  if (!turn) return;
  const code = perspectiveFlipped
    ? (currentForkCodes?.forkP2Code ?? turn.forkP2Code)
    : (currentForkCodes?.forkP1Code ?? turn.forkP1Code);
  void copyWithFeedback(copyForkBtn, code, "Copied code");
});

copyDeckBtn.addEventListener("click", () => {
  const text = currentBoardcast?.inferredDecks[activeDeckSide].textList;
  if (!text) return;
  void copyWithFeedback(copyDeckBtn, text, "Copied list");
});

copyPwcBtn.addEventListener("click", () => {
  const code = currentBoardcast?.inferredDecks[activeDeckSide].pwcCode;
  if (!code) return;
  void copyWithFeedback(copyPwcBtn, code, "Copied PWC code");
});

for (const link of [forkP1Link, forkP2Link, openDeckLink]) {
  link.addEventListener("click", (ev) => {
    if (link.getAttribute("aria-disabled") === "true" || !link.getAttribute("href")) {
      ev.preventDefault();
    }
  });
}

window.addEventListener("keydown", (ev) => {
  if (!currentBoardcast || currentBoardcast.turns.length === 0) return;
  if (ev.isComposing || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  const target = ev.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable)
  ) {
    return;
  }
  if (ev.key === "ArrowLeft") {
    ev.preventDefault();
    selectTurn(activeTurnIndex - 1, { seekVideo: true, scrollChip: true, announceTurn: true });
  } else if (ev.key === "ArrowRight") {
    ev.preventDefault();
    selectTurn(activeTurnIndex + 1, { seekVideo: true, scrollChip: true, announceTurn: true });
  } else if (ev.key === "ArrowUp" || ev.key === "[") {
    ev.preventDefault();
    selectStep(activeStepIndex - 1, { seekVideo: true, announceStep: true });
  } else if (ev.key === "ArrowDown" || ev.key === "]") {
    ev.preventDefault();
    selectStep(activeStepIndex + 1, { seekVideo: true, announceStep: true });
  }
});

// Redraw targeting arrows on container resize so curves stay locked onto card centers.
if (typeof ResizeObserver === "function") {
  const ro = new ResizeObserver(() => {
    if (!currentBoardcast) return;
    const turn = currentBoardcast.turns[activeTurnIndex];
    if (!turn) return;
    const steps = getTurnSteps(turn);
    const activeStep = activeStepIndex >= 0 && activeStepIndex < steps.length ? steps[activeStepIndex]! : null;
    drawBoardArrows(activeStep);
  });
  ro.observe(mirrorBoardEl);
}

// Initialize default time pill icon on boot
renderTimePill("day");

// Boot: load `?data=` if given, else resolve `/boardcast-library.json` (honoring `?match=<slug>`),
// falling back to `/boardcast-data.json` from `serve.mjs --boardcast`.
async function bootBoardcast(): Promise<void> {
  if (initialDataUrl && isSafeMediaUrl(initialDataUrl)) {
    void fetchLibraryManifest();
    await fetchInitialBoardcast(initialDataUrl, initialDataUrl, false);
    return;
  }

  await fetchLibraryManifest();

  if (initialMatchParam) {
    const matched = findLibraryMatchBySlug(initialMatchParam);
    if (matched && isSafeMediaUrl(matched.dataUrl)) {
      await fetchInitialBoardcast(matched.dataUrl, matched.id, false, matched.id);
      return;
    }
  }

  const loadedDefault = await fetchInitialBoardcast("/boardcast-data.json", "boardcast-data.json", true);
  if (!loadedDefault && libraryMatches.length > 0) {
    const first = libraryMatches[0]!;
    if (isSafeMediaUrl(first.dataUrl)) {
      await fetchInitialBoardcast(first.dataUrl, first.id, false, first.id);
    }
  }
}

void bootBoardcast();
