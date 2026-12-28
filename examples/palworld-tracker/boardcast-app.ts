// SPDX-License-Identifier: Apache-2.0
// Standalone Interactive Palworld Boardcast Replay Dashboard (`boardcast.html`).
// Synchronizes YouTube IFrame / local `<video>` playback with automatic turn chips,
// a Digital Mirror Board, effect-annotated play-by-play, Card Inspector Spotlight,
// inferred decklists, and per-turn `PWCF.` Fork-Turn-to-Play links.
// Uses pure `document.createElement` + `textContent` (zero `innerHTML`).

import type {
  BoardcastEvent,
  BoardcastSideBoard,
  BoardcastTurn,
  PalworldBoardcastV1,
} from "./boardcast.js";
import type { PalworldCatalogCardMeta, PalworldPlayerSide } from "./zones.js";

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}

const matchTitleEl = byId<HTMLElement>("match-title");
const matchEventEl = byId<HTMLElement>("match-event");
const statusBadge = byId<HTMLElement>("status-badge");
const boardcastFileInput = byId<HTMLInputElement>("boardcast-file");
const flipBtn = byId<HTMLButtonElement>("flip-btn");
const turnReadoutEl = byId<HTMLElement>("turn-readout");
const prevTurnBtn = byId<HTMLButtonElement>("prev-turn-btn");
const nextTurnBtn = byId<HTMLButtonElement>("next-turn-btn");
const turnStripEl = byId<HTMLOListElement>("turn-strip");
const sourceBadge = byId<HTMLElement>("source-badge");
const streamClockEl = byId<HTMLElement>("stream-clock");
const syncBtn = byId<HTMLButtonElement>("sync-btn");
const ytIframe = byId<HTMLIFrameElement>("yt-iframe");
const localVideo = byId<HTMLVideoElement>("local-video");
const videoPlaceholder = byId<HTMLElement>("video-placeholder");
const videoPlaceholderTitle = byId<HTMLElement>("video-placeholder-title");
const videoPlaceholderSub = byId<HTMLElement>("video-placeholder-sub");
const localVideoInput = byId<HTMLInputElement>("local-video-input");
const forkTurnMetaEl = byId<HTMLElement>("fork-turn-meta");
const forkP1Link = byId<HTMLAnchorElement>("fork-p1-link");
const forkP2Link = byId<HTMLAnchorElement>("fork-p2-link");
const copyForkBtn = byId<HTMLButtonElement>("copy-fork-btn");
const boardTurnPill = byId<HTMLElement>("board-turn-pill");
const boardTimePill = byId<HTMLElement>("board-time-pill");
const topSideBoardEl = byId<HTMLElement>("top-side-board");
const bottomSideBoardEl = byId<HTMLElement>("bottom-side-board");
const dividerLabelEl = byId<HTMLElement>("divider-label");
const eventsScopeTurnBtn = byId<HTMLButtonElement>("events-scope-turn");
const eventsScopeAllBtn = byId<HTMLButtonElement>("events-scope-all");
const eventCountEl = byId<HTMLElement>("event-count");
const eventLogEl = byId<HTMLUListElement>("event-log");
const spotlightIdEl = byId<HTMLElement>("spotlight-id");
const spotlightBody = byId<HTMLElement>("spotlight-body");
const deckTabP1 = byId<HTMLButtonElement>("deck-tab-p1");
const deckTabP2 = byId<HTMLButtonElement>("deck-tab-p2");
const deckPlayerNameEl = byId<HTMLElement>("deck-player-name");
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
const initialTurnParam = Number.parseInt(params.get("turn") ?? "", 10);

let currentBoardcast: PalworldBoardcastV1 | null = null;
let activeTurnIndex = 0;
let perspectiveFlipped = false; // false => P1 bottom / P2 top; true => P2 bottom / P1 top
let autoFollow = true;
let eventScope: "turn" | "all" = "turn";
let activeDeckSide: PalworldPlayerSide = "p1";
let selectedCardId: string | null = null;
let pinnedCardId: string | null = null;

// Stream sync state
let activeStreamMode: "none" | "youtube" | "video" = "none";
let ytReady = false;
let ytHandshakeTimer: number | null = null;
let pendingYtSeekSec: number | null = null;
let ignoreVideoSyncUntilMs = 0;
let currentStreamSec = 0;
let copyResetTimer: number | null = null;
let localObjectUrl: string | null = null;

function clearEl(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function setStatus(kind: "idle" | "ready" | "error", text: string): void {
  statusBadge.className = `pill pill-${kind}`;
  statusBadge.textContent = text;
}

function announce(text: string): void {
  srAnnouncer.textContent = "";
  window.requestAnimationFrame(() => {
    srAnnouncer.textContent = text;
  });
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

function setLinkState(link: HTMLAnchorElement, href: string | null, label: string): void {
  link.textContent = label;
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
    const startSec = Math.max(0, Math.floor(boardcast.turns[activeTurnIndex]?.tStartSec ?? 0));
    const originOk = /^https?:\/\//i.test(window.location.origin);
    const originParam = originOk ? `&origin=${encodeURIComponent(window.location.origin)}` : "";
    ytIframe.src =
      `https://www.youtube.com/embed/${encodeURIComponent(src.youtubeId.trim())}` +
      `?enablejsapi=1&rel=0&playsinline=1&start=${startSec}${originParam}`;
    ytIframe.hidden = false;
    videoPlaceholder.hidden = true;
    sourceBadge.className = "pill pill-ready";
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
    sourceBadge.className = "pill pill-ready";
    sourceBadge.textContent = "Local Video";
    return;
  }

  ytIframe.removeAttribute("src");
  localVideo.removeAttribute("src");
  sourceBadge.className = "pill pill-idle";
  sourceBadge.textContent = src.type === "frames" ? "Frames Replay" : "No Stream";
  videoPlaceholderTitle.textContent = "Frames-only Boardcast replay";
  videoPlaceholderSub.textContent =
    "Use the Turn Scrubber or ← / → keys to step through turns, or attach a matching local MP4/WebM recording below.";
}

function handlePlaybackTimeSample(tSec: number): void {
  updateStreamClockDisplay(tSec);
  if (!currentBoardcast || !autoFollow) return;
  if (performance.now() < ignoreVideoSyncUntilMs) return;
  const matchedIdx = findTurnIndexForTime(currentBoardcast.turns, tSec);
  if (matchedIdx !== activeTurnIndex) {
    selectTurn(matchedIdx, { seekVideo: false, scrollChip: true, announceTurn: false });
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
  sourceBadge.className = "pill pill-ready";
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

// --- Spotlight Inspector ---

function renderSpotlight(cardId: string | null, fallbackName?: string | null): void {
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
  addPill(meta.kind.toUpperCase());
  if (meta.color) addPill(meta.color);
  if (meta.cost !== null && meta.cost !== undefined) addPill(`◇ ${meta.cost}`);
  if (meta.power !== null && meta.power !== undefined) addPill(`PWR ${meta.power}`);
  if (meta.durability !== null && meta.durability !== undefined) addPill(`DUR ${meta.durability}`);
  if (meta.strike !== null && meta.strike !== undefined) addPill(`STR ${meta.strike}`);
  if (meta.lucky) addPill("☆ Lucky");
  if (meta.quick) addPill("⚡ Quick");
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
    link.textContent = "Open on PalworldCenter.com ↗";
    spotlightBody.appendChild(link);
  }
}

function previewCard(cardId: string, fallbackName?: string | null): void {
  if (pinnedCardId) return;
  renderSpotlight(cardId, fallbackName);
}

function inspectCard(cardId: string, fallbackName?: string | null): void {
  pinnedCardId = cardId;
  renderSpotlight(cardId, fallbackName);
  updateSelectedCardHighlights();
}

function updateSelectedCardHighlights(): void {
  const buttons = document.querySelectorAll<HTMLButtonElement>(".board-card[data-card-id]");
  for (const btn of buttons) {
    btn.classList.toggle("is-selected", btn.dataset.cardId === pinnedCardId);
  }
}

// --- Digital Mirror Board Rendering ---

function renderSideBoard(
  container: HTMLElement,
  sideKey: PalworldPlayerSide,
  board: BoardcastSideBoard,
  isActiveTurn: boolean,
  roleLabel: string,
): void {
  clearEl(container);
  container.className = `side-board is-${sideKey}${isActiveTurn ? " is-active-turn" : ""}`;

  // Side header bar
  const header = document.createElement("div");
  header.className = "side-header";

  const idWrap = document.createElement("div");
  idWrap.className = "side-id";

  const sideTag = document.createElement("span");
  sideTag.className = `pill pill-${sideKey}`;
  sideTag.textContent = sideKey.toUpperCase();
  idWrap.appendChild(sideTag);

  const nameEl = document.createElement("span");
  nameEl.className = "side-name";
  nameEl.textContent = `${board.label} (${roleLabel})`;
  idWrap.appendChild(nameEl);

  if (isActiveTurn) {
    const activePill = document.createElement("span");
    activePill.className = "pill pill-ready";
    activePill.textContent = "ACTIVE";
    idWrap.appendChild(activePill);
  }
  header.appendChild(idWrap);

  const stats = document.createElement("div");
  stats.className = "side-stats";
  const addStat = (label: string, val: string): void => {
    const span = document.createElement("span");
    span.appendChild(document.createTextNode(`${label} `));
    const strong = document.createElement("strong");
    strong.textContent = val;
    span.appendChild(strong);
    stats.appendChild(span);
  };
  addStat("Life", String(board.life));
  addStat("PWR", String(board.totalPower));
  addStat("Ready STR", String(board.standingStrike));
  addStat("Deck", String(board.deckRemaining));
  header.appendChild(stats);
  container.appendChild(header);

  // Base Pals (5 slots)
  const palsLabel = document.createElement("div");
  palsLabel.className = "zone-label";
  palsLabel.textContent = `Base Pals (${board.pals.length} / 5)`;
  container.appendChild(palsLabel);

  const palsGrid = document.createElement("div");
  palsGrid.className = "pals-grid";

  for (let slot = 0; slot < 5; slot += 1) {
    const pal = board.pals[slot];
    if (!pal) {
      const emptySlot = document.createElement("div");
      emptySlot.className = "pal-slot-empty";
      emptySlot.textContent = `Slot ${slot + 1}`;
      palsGrid.appendChild(emptySlot);
      continue;
    }

    const meta = resolveCardMeta(pal.cardId, pal.name);
    const cardBtn = document.createElement("button");
    cardBtn.type = "button";
    cardBtn.className = `board-card pal-card${pal.orientation === "rest" ? " is-rested" : ""}${
      pinnedCardId === pal.cardId ? " is-selected" : ""
    }`;
    cardBtn.dataset.cardId = pal.cardId;
    cardBtn.setAttribute(
      "aria-label",
      `${pal.name}, ${pal.orientation === "rest" ? "Rested" : "Standing"}${
        pal.power !== null ? `, Power ${pal.power}` : ""
      }${pal.strike !== null ? `, Strike ${pal.strike}` : ""}`,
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

    if (pal.orientation === "rest") {
      const restTag = document.createElement("span");
      restTag.className = "orient-tag";
      restTag.textContent = "REST";
      frame.appendChild(restTag);
    }
    cardBtn.appendChild(frame);

    const metaBar = document.createElement("div");
    metaBar.className = "card-meta-bar";
    const nameTxt = document.createElement("span");
    nameTxt.className = "card-name";
    nameTxt.textContent = pal.name;
    metaBar.appendChild(nameTxt);

    const badges = document.createElement("div");
    badges.className = "card-badges";
    if (pal.power !== null) {
      const pwr = document.createElement("span");
      pwr.className = "stat-chip stat-pwr";
      pwr.textContent = `P ${pal.power}`;
      badges.appendChild(pwr);
    }
    if (pal.strike !== null) {
      const str = document.createElement("span");
      str.className = "stat-chip stat-str";
      str.textContent = `S ${pal.strike}`;
      badges.appendChild(str);
    }
    if (pal.assignedTo) {
      const asgn = document.createElement("span");
      asgn.className = "stat-chip stat-assign";
      asgn.textContent = "⚒ Assigned";
      badges.appendChild(asgn);
    }
    metaBar.appendChild(badges);
    cardBtn.appendChild(metaBar);

    cardBtn.addEventListener("mouseenter", () => previewCard(pal.cardId, pal.name));
    cardBtn.addEventListener("focus", () => previewCard(pal.cardId, pal.name));
    cardBtn.addEventListener("click", () => inspectCard(pal.cardId, pal.name));
    palsGrid.appendChild(cardBtn);
  }
  container.appendChild(palsGrid);

  // Structures & Gears row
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
      for (const st of board.structures) {
        const meta = resolveCardMeta(st.cardId, st.name);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `board-card struct-card${st.orientation === "rest" ? " is-rested" : ""}${
          pinnedCardId === st.cardId ? " is-selected" : ""
        }`;
        btn.dataset.cardId = st.cardId;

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
          restTag.textContent = "REST";
          frame.appendChild(restTag);
        }
        btn.appendChild(frame);

        const metaBar = document.createElement("div");
        metaBar.className = "card-meta-bar";
        const nm = document.createElement("span");
        nm.className = "card-name";
        nm.textContent = st.name;
        metaBar.appendChild(nm);

        if (st.durability !== null) {
          const badges = document.createElement("div");
          badges.className = "card-badges";
          const dur = document.createElement("span");
          dur.className = "stat-chip stat-dur";
          dur.textContent = `DUR ${st.durability}`;
          badges.appendChild(dur);
          metaBar.appendChild(badges);
        }
        btn.appendChild(metaBar);

        btn.addEventListener("mouseenter", () => previewCard(st.cardId, st.name));
        btn.addEventListener("focus", () => previewCard(st.cardId, st.name));
        btn.addEventListener("click", () => inspectCard(st.cardId, st.name));
        structList.appendChild(btn);
      }
      supportRow.appendChild(structList);
    }

    if (board.gears.length > 0) {
      const gearList = document.createElement("div");
      gearList.className = "gear-list";
      for (const gear of board.gears) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `board-card gear-card${gear.orientation === "rest" ? " is-rested" : ""}${
          pinnedCardId === gear.cardId ? " is-selected" : ""
        }`;
        btn.dataset.cardId = gear.cardId;
        const nm = document.createElement("span");
        nm.className = "card-name";
        nm.textContent = `${gear.name}${gear.orientation === "rest" ? " (Rest)" : ""}`;
        btn.appendChild(nm);
        btn.addEventListener("mouseenter", () => previewCard(gear.cardId, gear.name));
        btn.addEventListener("focus", () => previewCard(gear.cardId, gear.name));
        btn.addEventListener("click", () => inspectCard(gear.cardId, gear.name));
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
  soulCount.textContent = `${board.souls.standing} ready / ${board.souls.rested} rest (${board.souls.total})`;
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
    gyEmpty.textContent = "GY: 0";
    pilesZone.appendChild(gyEmpty);
  }

  const deckChip = document.createElement("span");
  deckChip.className = "pile-chip";
  deckChip.textContent = `Deck: ${board.deckRemaining}`;
  pilesZone.appendChild(deckChip);
  economy.appendChild(pilesZone);

  container.appendChild(economy);
}

// --- Turn Scrubber, Fork Bar, Event Log, and Decklists ---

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
    btn.className = `turn-chip side-${turn.activePlayer}${isActive ? " is-active" : ""}`;
    if (isActive) {
      btn.setAttribute("aria-current", "step");
    }

    const top = document.createElement("span");
    top.className = "turn-chip-top";
    const activeName = currentBoardcast.players[turn.activePlayer] || turn.activePlayer.toUpperCase();
    top.textContent = `T${turn.turnNumber} · ${activeName}`;
    btn.appendChild(top);

    const sub = document.createElement("span");
    sub.className = "turn-chip-sub";
    sub.textContent = `${formatTime(turn.tStartSec)} · ${turn.events.length} ev`;
    btn.appendChild(sub);

    btn.addEventListener("click", () => {
      selectTurn(idx, { seekVideo: true, scrollChip: true, announceTurn: true });
    });

    li.appendChild(btn);
    turnStripEl.appendChild(li);
  }
}

function renderActiveTurn(): void {
  if (!currentBoardcast || currentBoardcast.turns.length === 0) {
    forkTurnMetaEl.textContent = "—";
    setLinkState(forkP1Link, null, "Fork Turn as P1 → Play vs Bot ↗");
    setLinkState(forkP2Link, null, "Fork Turn as P2 → Play vs Bot ↗");
    copyForkBtn.disabled = true;
    boardTurnPill.textContent = "Turn —";
    clearEl(topSideBoardEl);
    clearEl(bottomSideBoardEl);
    dividerLabelEl.textContent = "No turns in this Boardcast replay";
    return;
  }

  const turns = currentBoardcast.turns;
  const turn = turns[activeTurnIndex]!;
  const p1Name = currentBoardcast.players.p1 || turn.p1.label;
  const p2Name = currentBoardcast.players.p2 || turn.p2.label;

  turnReadoutEl.textContent = `Turn ${turn.turnNumber} of ${turns.length} · ${formatTime(turn.tStartSec)}–${formatTime(turn.tEndSec)}`;
  boardTurnPill.className = `pill pill-${turn.activePlayer}`;
  boardTurnPill.textContent = `Turn ${turn.turnNumber} · ${
    turn.activePlayer === "p1" ? p1Name : p2Name
  } active`;

  boardTimePill.className = `pill ${turn.timeOfDay === "night" ? "pill-night" : "pill-day"}`;
  boardTimePill.textContent = turn.timeOfDay === "night" ? "☾ Night" : "☀ Day";

  // Fork bar
  forkTurnMetaEl.textContent = `Turn ${turn.turnNumber} · ${formatTime(turn.snapshotSec ?? turn.tStartSec)}`;
  setLinkState(forkP1Link, turn.forkP1Url, `Fork Turn ${turn.turnNumber} as ${p1Name} → Play vs Bot ↗`);
  setLinkState(forkP2Link, turn.forkP2Url, `Fork Turn ${turn.turnNumber} as ${p2Name} → Play vs Bot ↗`);
  copyForkBtn.disabled = false;
  copyForkBtn.textContent = perspectiveFlipped ? "Copy P2 Fork Code" : "Copy P1 Fork Code";

  // Digital Mirror Board (respect perspective flip)
  const topKey: PalworldPlayerSide = perspectiveFlipped ? "p1" : "p2";
  const bottomKey: PalworldPlayerSide = perspectiveFlipped ? "p2" : "p1";
  renderSideBoard(topSideBoardEl, topKey, turn[topKey], turn.activePlayer === topKey, "Opponent");
  renderSideBoard(bottomSideBoardEl, bottomKey, turn[bottomKey], turn.activePlayer === bottomKey, "You");

  dividerLabelEl.textContent = `Turn ${turn.turnNumber} · ${
    turn.activePlayer === "p1" ? p1Name : p2Name
  } to act · ${turn.events.length} action${turn.events.length === 1 ? "" : "s"}`;

  // Auto-populate Spotlight with first visible card if nothing pinned yet
  if (!pinnedCardId && !selectedCardId) {
    const firstCard =
      turn[bottomKey].pals[0]?.cardId ??
      turn[topKey].pals[0]?.cardId ??
      turn[bottomKey].structures[0]?.cardId ??
      turn.events.find((e) => e.cardId)?.cardId ??
      null;
    if (firstCard) renderSpotlight(firstCard);
  }

  renderEventLog();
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

  for (const ev of list) {
    const li = document.createElement("li");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "event-card";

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

    if (ev.effectText) {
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
      seekActiveStream(ev.tSec);
      if (ev.cardId) {
        inspectCard(ev.cardId, ev.cardName);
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
  if (!currentBoardcast) {
    deckPlayerNameEl.textContent = activeDeckSide === "p1" ? "Player 1" : "Player 2";
    deckSummaryEl.textContent = "0 main · 0 soul";
    const li = document.createElement("li");
    li.className = "empty-note";
    li.textContent = "Inferred decklists will appear here once a Boardcast replay is loaded.";
    deckListEl.appendChild(li);
    copyDeckBtn.disabled = true;
    copyPwcBtn.disabled = true;
    setLinkState(openDeckLink, null, "Open Deck Builder ↗");
    return;
  }

  const playerName = currentBoardcast.players[activeDeckSide] || activeDeckSide.toUpperCase();
  const deck = currentBoardcast.inferredDecks[activeDeckSide];
  deckPlayerNameEl.textContent = playerName;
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
      btn.textContent = `${entry.count}x ${entry.name} (${entry.cardId})`;
      btn.addEventListener("mouseenter", () => previewCard(entry.cardId, entry.name));
      btn.addEventListener("focus", () => previewCard(entry.cardId, entry.name));
      btn.addEventListener("click", () => inspectCard(entry.cardId, entry.name));
      li.appendChild(btn);
      deckListEl.appendChild(li);
    }
  }

  copyDeckBtn.disabled = !deck.textList;
  copyPwcBtn.disabled = !deck.pwcCode;
  setLinkState(openDeckLink, deck.palworldCenterImportUrl, "Open Deck Builder ↗");
}

function selectTurn(
  index: number,
  opts: { seekVideo: boolean; scrollChip: boolean; announceTurn: boolean },
): void {
  if (!currentBoardcast || currentBoardcast.turns.length === 0) return;
  const clamped = Math.max(0, Math.min(currentBoardcast.turns.length - 1, index));
  activeTurnIndex = clamped;
  renderTurnStrip();
  renderActiveTurn();

  const turn = currentBoardcast.turns[activeTurnIndex]!;
  if (opts.scrollChip) {
    const activeChip = turnStripEl.querySelector<HTMLButtonElement>(".turn-chip.is-active");
    activeChip?.scrollIntoView({
      behavior: prefersReducedMotion() ? "auto" : "smooth",
      inline: "center",
      block: "nearest",
    });
  }
  if (opts.seekVideo) {
    seekActiveStream(turn.tStartSec);
  }
  if (opts.announceTurn) {
    const who = currentBoardcast.players[turn.activePlayer] || turn.activePlayer.toUpperCase();
    announce(`Turn ${turn.turnNumber}, ${who} active at ${formatTime(turn.tStartSec)}`);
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

function loadBoardcastDocument(doc: PalworldBoardcastV1, originLabel: string): void {
  currentBoardcast = doc;
  pinnedCardId = null;
  selectedCardId = null;

  matchTitleEl.textContent = doc.title || doc.id || "Palworld TCG Replay";
  document.title = `${matchTitleEl.textContent} · Palworld Boardcast`;

  if (doc.event) {
    matchEventEl.textContent = doc.event;
    matchEventEl.hidden = false;
  } else {
    matchEventEl.hidden = true;
  }

  deckTabP1.textContent = doc.players.p1 || "P1";
  deckTabP2.textContent = doc.players.p2 || "P2";

  const initialIdx =
    Number.isInteger(initialTurnParam) && initialTurnParam >= 1
      ? Math.max(
          0,
          doc.turns.findIndex((t) => t.turnNumber === initialTurnParam),
        )
      : 0;
  activeTurnIndex = Math.min(Math.max(0, initialIdx), Math.max(0, doc.turns.length - 1));

  setupVideoSource(doc);
  renderTurnStrip();
  renderActiveTurn();
  renderInferredDeckPanel();
  updateStreamClockDisplay(doc.turns[activeTurnIndex]?.tStartSec ?? 0);

  setStatus("ready", `${doc.turns.length} turns · ${originLabel}`);
  announce(`Loaded ${matchTitleEl.textContent} with ${doc.turns.length} turns.`);
}

async function copyWithFeedback(button: HTMLButtonElement, text: string, doneLabel: string): Promise<void> {
  const original = button.textContent ?? "";
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = doneLabel;
    announce(doneLabel);
    if (copyResetTimer !== null) window.clearTimeout(copyResetTimer);
    copyResetTimer = window.setTimeout(() => {
      button.textContent = original;
      copyResetTimer = null;
    }, 1600);
  } catch (err) {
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
    loadBoardcastDocument(parsed, file.name);
  } catch (err) {
    setStatus("error", `Failed to parse JSON: ${String(err)}`);
  }
}

async function fetchInitialBoardcast(url: string, label: string, silent404: boolean): Promise<void> {
  try {
    const resp = await fetch(url);
    if (!resp.ok) {
      if (silent404 && resp.status === 404) {
        setStatus("idle", "Load boardcast.json");
        return;
      }
      setStatus("error", `HTTP ${resp.status} loading ${label}`);
      return;
    }
    const parsed: unknown = await resp.json();
    if (!isValidBoardcastDoc(parsed)) {
      setStatus("error", `Invalid Boardcast schema from ${label}`);
      return;
    }
    loadBoardcastDocument(parsed, label);
  } catch (err) {
    if (!silent404) {
      setStatus("error", `Load failed: ${String(err)}`);
    }
  }
}

// --- Event Listeners ---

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

flipBtn.addEventListener("click", () => {
  perspectiveFlipped = !perspectiveFlipped;
  flipBtn.setAttribute("aria-pressed", String(perspectiveFlipped));
  flipBtn.textContent = perspectiveFlipped ? "Perspective: P2 Bottom" : "Perspective: P1 Bottom";
  renderActiveTurn();
  announce(perspectiveFlipped ? "Flipped board to Player 2 perspective" : "Flipped board to Player 1 perspective");
});

syncBtn.addEventListener("click", () => {
  autoFollow = !autoFollow;
  syncBtn.setAttribute("aria-pressed", String(autoFollow));
  syncBtn.classList.toggle("is-active", autoFollow);
  syncBtn.textContent = autoFollow ? "Auto-Follow: ON" : "Auto-Follow: OFF";
});

prevTurnBtn.addEventListener("click", () => {
  selectTurn(activeTurnIndex - 1, { seekVideo: true, scrollChip: true, announceTurn: true });
});

nextTurnBtn.addEventListener("click", () => {
  selectTurn(activeTurnIndex + 1, { seekVideo: true, scrollChip: true, announceTurn: true });
});

eventsScopeTurnBtn.addEventListener("click", () => {
  eventScope = "turn";
  renderEventLog();
});

eventsScopeAllBtn.addEventListener("click", () => {
  eventScope = "all";
  renderEventLog();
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
  const code = perspectiveFlipped ? turn.forkP2Code : turn.forkP1Code;
  void copyWithFeedback(copyForkBtn, code, "Copied PWCF. Code!");
});

copyDeckBtn.addEventListener("click", () => {
  const text = currentBoardcast?.inferredDecks[activeDeckSide].textList;
  if (!text) return;
  void copyWithFeedback(copyDeckBtn, text, "Copied Decklist!");
});

copyPwcBtn.addEventListener("click", () => {
  const code = currentBoardcast?.inferredDecks[activeDeckSide].pwcCode;
  if (!code) return;
  void copyWithFeedback(copyPwcBtn, code, "Copied PWC. Code!");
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
  if (ev.metaKey || ev.ctrlKey || ev.altKey) return;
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
  }
});

// Boot: load `?data=` if given, else probe `/boardcast-data.json` from `serve.mjs --boardcast`.
if (initialDataUrl && isSafeMediaUrl(initialDataUrl)) {
  void fetchInitialBoardcast(initialDataUrl, initialDataUrl, false);
} else {
  void fetchInitialBoardcast("/boardcast-data.json", "boardcast-data.json", true);
}
