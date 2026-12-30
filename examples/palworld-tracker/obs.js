// SPDX-License-Identifier: Apache-2.0
// Standalone OBS Browser Source Overlay runtime (`obs.html`).
// Receives real-time Card Spotlight & Live Board State updates via BOTH:
//   1. `BroadcastChannel("tabletopcv-obs-overlay")` (instant same-browser sync)
//   2. `/api/obs-state` SSE stream with automatic polling fallback (cross-process OBS CEF sync)
// Optional `?match=<id>` loads a Boardcast replay for standalone demo playback.
// Uses pure `document.createElement` + `textContent` (zero `innerHTML`).

const CHANNEL_NAME = "tabletopcv-obs-overlay";
const ALLOWED_LAYOUTS = new Set(["corner", "lower-third", "sidebar"]);
const ALLOWED_POSITIONS = new Set(["left", "right"]);
const ALLOWED_BGS = new Set(["transparent", "chroma", "dark"]);

const params = new URLSearchParams(window.location.search);
const rawLayout = (params.get("layout") || "corner").trim().toLowerCase();
const rawPos = (params.get("position") || "right").trim().toLowerCase();
const rawBg = (params.get("bg") || "transparent").trim().toLowerCase();
const layout = ALLOWED_LAYOUTS.has(rawLayout) ? rawLayout : "corner";
const position = ALLOWED_POSITIONS.has(rawPos) ? rawPos : "right";
const bg = ALLOWED_BGS.has(rawBg) ? rawBg : "transparent";

const rawCalloutSec = params.get("calloutSec");
const parsedCalloutSec = rawCalloutSec !== null ? Number.parseFloat(rawCalloutSec) : 7;
const calloutSec = Number.isFinite(parsedCalloutSec) && parsedCalloutSec >= 0 ? parsedCalloutSec : 7;
const showBoard = params.get("showBoard") !== "0";
const matchParam = (params.get("match") || "").trim();
const imagesBase = (params.get("images") || "/images/").replace(/\/?$/, "/");

document.body.className = `obs-body layout-${layout} pos-${position} bg-${bg}`;

const spotlightEl = document.getElementById("card-spotlight");
const boardStripEl = document.getElementById("board-strip");

let lastSeq = -1;
let lastUpdatedAt = 0;
let lastSpotlightKey = "";
let hideTimer = null;
let pollTimer = null;
let demoTimer = null;

function clearEl(el) {
  while (el && el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

function formatKind(kind) {
  if (!kind || typeof kind !== "string") return "Card";
  return kind.charAt(0).toUpperCase() + kind.slice(1).toLowerCase();
}

function colorBadgeClass(color) {
  const norm = typeof color === "string" ? color.trim().toLowerCase() : "";
  if (norm === "red") return "obs-color-red";
  if (norm === "blue") return "obs-color-blue";
  if (norm === "green") return "obs-color-green";
  if (norm === "purple") return "obs-color-purple";
  return "obs-color-neutral";
}

function hideSpotlight() {
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
  lastSpotlightKey = "";
  if (spotlightEl) {
    spotlightEl.classList.add("is-hidden");
    clearEl(spotlightEl);
  }
}

function scheduleSpotlightAutoHide() {
  if (hideTimer !== null) {
    window.clearTimeout(hideTimer);
    hideTimer = null;
  }
  if (calloutSec > 0 && spotlightEl) {
    hideTimer = window.setTimeout(() => {
      spotlightEl.classList.add("is-hidden");
      hideTimer = null;
    }, Math.round(calloutSec * 1000));
  }
}

function renderSpotlight(card, headline) {
  if (!spotlightEl) return;
  if (!card || typeof card !== "object" || !card.id) {
    return;
  }

  const key = `${card.id}::${headline || ""}`;
  clearEl(spotlightEl);

  const localSrc = typeof card.art === "string" && card.art.trim()
    ? `${imagesBase}${card.art.replace(/^\/+/, "")}`
    : null;
  const fallbackSrc = typeof card.artUrl === "string" && card.artUrl.startsWith("https://")
    ? card.artUrl
    : null;
  const imgSrc = localSrc || fallbackSrc || `${imagesBase}${encodeURIComponent(String(card.id))}.png`;

  const artWrap = document.createElement("div");
  artWrap.className = "obs-card-art-wrap";
  const img = document.createElement("img");
  img.className = "obs-card-art";
  img.alt = String(card.name || card.id);
  img.referrerPolicy = "no-referrer";
  let triedFallback = false;
  img.addEventListener("error", () => {
    if (!triedFallback && fallbackSrc && img.src !== fallbackSrc) {
      triedFallback = true;
      img.src = fallbackSrc;
    } else {
      artWrap.hidden = true;
    }
  });
  img.src = imgSrc;
  artWrap.appendChild(img);
  spotlightEl.appendChild(artWrap);

  const info = document.createElement("div");
  info.className = "obs-card-info";

  const kicker = document.createElement("div");
  kicker.className = "obs-card-kicker";
  const idEl = document.createElement("span");
  idEl.className = "obs-card-id";
  idEl.textContent = card.rarity ? `${card.id} · ${card.rarity}` : String(card.id);
  kicker.appendChild(idEl);
  if (typeof headline === "string" && headline.trim()) {
    const hlEl = document.createElement("span");
    hlEl.className = "obs-headline";
    hlEl.textContent = headline.trim();
    kicker.appendChild(hlEl);
  }
  info.appendChild(kicker);

  const nameEl = document.createElement("div");
  nameEl.className = "obs-card-name";
  nameEl.textContent = String(card.name || card.id);
  info.appendChild(nameEl);

  if (typeof card.nameJp === "string" && card.nameJp.trim() && card.nameJp !== card.name) {
    const jpEl = document.createElement("div");
    jpEl.className = "obs-card-jp";
    jpEl.textContent = card.nameJp;
    info.appendChild(jpEl);
  }

  const badges = document.createElement("div");
  badges.className = "obs-badges";

  if (typeof card.color === "string" && card.color.trim()) {
    const colorBadge = document.createElement("span");
    colorBadge.className = `obs-badge obs-badge-color ${colorBadgeClass(card.color)}`;
    const dot = document.createElement("span");
    dot.className = "obs-color-dot";
    dot.setAttribute("aria-hidden", "true");
    colorBadge.appendChild(dot);
    colorBadge.appendChild(document.createTextNode(card.color));
    badges.appendChild(colorBadge);
  }

  const kindBadge = document.createElement("span");
  kindBadge.className = "obs-badge";
  kindBadge.textContent = formatKind(card.kind);
  badges.appendChild(kindBadge);

  if (card.lucky) {
    const luckyBadge = document.createElement("span");
    luckyBadge.className = "obs-badge";
    luckyBadge.textContent = "Lucky";
    badges.appendChild(luckyBadge);
  }
  if (card.quick) {
    const quickBadge = document.createElement("span");
    quickBadge.className = "obs-badge";
    quickBadge.textContent = "Quick";
    badges.appendChild(quickBadge);
  }
  info.appendChild(badges);

  const statsRow = document.createElement("div");
  statsRow.className = "obs-stats-row";
  const addStat = (label, value) => {
    if (value === null || value === undefined) return;
    const chip = document.createElement("span");
    chip.className = "obs-stat";
    const lbl = document.createElement("span");
    lbl.className = "obs-stat-label";
    lbl.textContent = label;
    const val = document.createElement("span");
    val.className = "obs-stat-value";
    val.textContent = String(value);
    chip.appendChild(lbl);
    chip.appendChild(val);
    statsRow.appendChild(chip);
  };
  addStat("Cost", card.cost);
  addStat("Power", card.power);
  addStat("Strike", card.strike);
  addStat("Durability", card.durability);
  if (statsRow.childNodes.length > 0) {
    info.appendChild(statsRow);
  }

  if (typeof card.rulesText === "string" && card.rulesText.trim()) {
    const rulesEl = document.createElement("p");
    rulesEl.className = "obs-rules";
    rulesEl.textContent = card.rulesText.trim();
    info.appendChild(rulesEl);
  }

  spotlightEl.appendChild(info);
  spotlightEl.classList.remove("is-hidden");

  if (key !== lastSpotlightKey || hideTimer === null) {
    lastSpotlightKey = key;
    scheduleSpotlightAutoHide();
  }
}

function createPlayerBlock(sideKey, sideState, isActive) {
  const block = document.createElement("div");
  block.className = `obs-player-block is-${sideKey}${isActive ? " is-active" : ""}`;

  const idWrap = document.createElement("div");
  idWrap.className = "obs-player-id";
  const dot = document.createElement("span");
  dot.className = "obs-side-dot";
  dot.setAttribute("aria-hidden", "true");
  idWrap.appendChild(dot);

  const nameEl = document.createElement("span");
  nameEl.className = "obs-player-name";
  nameEl.textContent = String(sideState.label || (sideKey === "p1" ? "Player 1" : "Player 2"));
  idWrap.appendChild(nameEl);
  block.appendChild(idWrap);

  const lifePill = document.createElement("span");
  lifePill.className = "obs-life-pill";
  const lifeLbl = document.createElement("span");
  lifeLbl.className = "obs-life-label";
  lifeLbl.textContent = "Life";
  const lifeVal = document.createElement("span");
  lifeVal.className = "obs-life-val";
  const lifeNum = typeof sideState.life === "number" && Number.isFinite(sideState.life)
    ? Math.max(0, Math.min(10, Math.trunc(sideState.life)))
    : 10;
  lifeVal.textContent = String(lifeNum);
  lifePill.appendChild(lifeLbl);
  lifePill.appendChild(lifeVal);
  block.appendChild(lifePill);

  const metrics = document.createElement("div");
  metrics.className = "obs-metrics";
  const addMetric = (label, valText) => {
    const m = document.createElement("span");
    m.className = "obs-metric";
    m.appendChild(document.createTextNode(`${label} `));
    const strong = document.createElement("strong");
    strong.textContent = valText;
    m.appendChild(strong);
    metrics.appendChild(m);
  };

  const soulsStanding = Number.isFinite(sideState.soulsStanding) ? sideState.soulsStanding : 0;
  const soulsTotal = Number.isFinite(sideState.soulsTotal) ? sideState.soulsTotal : soulsStanding;
  const pals = Number.isFinite(sideState.pals) ? sideState.pals : 0;
  const grave = Number.isFinite(sideState.grave) ? sideState.grave : 0;

  addMetric("Souls", `${soulsStanding}/${soulsTotal}`);
  addMetric("Pals", `${pals}/5`);
  addMetric("Grave", String(grave));

  block.appendChild(metrics);
  return block;
}

function renderBoardStrip(payload) {
  if (!boardStripEl) return;
  if (!showBoard || !payload || !payload.board || !payload.board.p1 || !payload.board.p2) {
    boardStripEl.classList.add("is-hidden");
    return;
  }

  clearEl(boardStripEl);
  const activePlayer = payload.activePlayer === "p2" ? "p2" : payload.activePlayer === "p1" ? "p1" : null;
  boardStripEl.appendChild(createPlayerBlock("p1", payload.board.p1, activePlayer === "p1"));

  const meta = document.createElement("div");
  meta.className = "obs-strip-meta";
  const turnTag = document.createElement("span");
  turnTag.className = "obs-turn-tag";
  turnTag.textContent = typeof payload.turnNumber === "number" && payload.turnNumber >= 1
    ? `Turn ${payload.turnNumber}`
    : "Live";
  meta.appendChild(turnTag);

  const timeTag = document.createElement("span");
  timeTag.className = "obs-time-tag";
  timeTag.textContent = payload.timeOfDay === "night" ? "Night" : "Day";
  meta.appendChild(timeTag);
  boardStripEl.appendChild(meta);

  boardStripEl.appendChild(createPlayerBlock("p2", payload.board.p2, activePlayer === "p2"));
  boardStripEl.classList.remove("is-hidden");
}

function applyObsState(payload, meta = {}) {
  if (!payload || typeof payload !== "object") return;
  const seq = typeof meta.seq === "number" ? meta.seq : null;
  const updatedAt = typeof payload.updatedAt === "number"
    ? payload.updatedAt
    : (typeof meta.updatedAt === "number" ? meta.updatedAt : 0);

  if (seq !== null && seq >= 0) {
    if (seq < lastSeq) return;
    if (seq === lastSeq && updatedAt <= lastUpdatedAt) return;
    lastSeq = seq;
  } else if (updatedAt > 0 && updatedAt < lastUpdatedAt) {
    return;
  }
  if (updatedAt > lastUpdatedAt) {
    lastUpdatedAt = updatedAt;
  }

  renderBoardStrip(payload);
  if (payload.clearSpotlight) {
    hideSpotlight();
  } else if (payload.spotlight) {
    renderSpotlight(payload.spotlight, payload.headline);
  }
}

function startPollingFallback() {
  if (pollTimer !== null) return;
  const pollOnce = async () => {
    try {
      const resp = await fetch("/api/obs-state", { cache: "no-store" });
      if (!resp.ok) return;
      const doc = await resp.json();
      if (doc && doc.state) {
        applyObsState(doc.state, { seq: doc.seq, updatedAt: doc.updatedAt });
      }
    } catch {
      // Server may be offline or overlay opened statically.
    }
  };
  void pollOnce();
  pollTimer = window.setInterval(() => {
    void pollOnce();
  }, 1000);
}

function connectServerTransport() {
  if (typeof window.EventSource !== "function") {
    startPollingFallback();
    return;
  }

  try {
    const es = new window.EventSource("/api/obs-state?stream=1");
    es.addEventListener("state", (ev) => {
      try {
        const parsed = JSON.parse(ev.data);
        if (parsed && parsed.state) {
          applyObsState(parsed.state, { seq: parsed.seq, updatedAt: parsed.updatedAt });
        }
      } catch {
        // Ignore malformed SSE payload.
      }
    });
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data);
        if (parsed && parsed.state) {
          applyObsState(parsed.state, { seq: parsed.seq, updatedAt: parsed.updatedAt });
        }
      } catch {
        // Ignore malformed SSE payload.
      }
    };
    es.onerror = () => {
      startPollingFallback();
    };
  } catch {
    startPollingFallback();
  }
}

function connectBroadcastChannel() {
  if (typeof window.BroadcastChannel !== "function") return;
  try {
    const ch = new window.BroadcastChannel(CHANNEL_NAME);
    ch.addEventListener("message", (ev) => {
      if (ev.data && typeof ev.data === "object") {
        applyObsState(ev.data);
      }
    });
  } catch {
    // BroadcastChannel unavailable in restricted contexts.
  }
}

async function startMatchDemoPlayback(slug) {
  const url = slug === "default" || slug === "1"
    ? "/boardcast-data.json"
    : `/boardcast-data/${encodeURIComponent(slug)}.json`;
  try {
    const resp = await fetch(url, { cache: "no-store" });
    if (!resp.ok) return;
    const doc = await resp.json();
    const turns = Array.isArray(doc.turns) ? doc.turns : [];
    const cards = doc.cards && typeof doc.cards === "object" ? doc.cards : {};
    if (turns.length === 0) return;

    let turnIdx = 0;
    const emitTurn = () => {
      const turn = turns[turnIdx];
      if (!turn) return;
      const featuredId =
        (Array.isArray(turn.featuredCardIds) && turn.featuredCardIds[0]) ||
        (turn.p1 && Array.isArray(turn.p1.pals) && turn.p1.pals[0] && turn.p1.pals[0].cardId) ||
        (turn.p2 && Array.isArray(turn.p2.pals) && turn.p2.pals[0] && turn.p2.pals[0].cardId) ||
        null;
      const cardMeta = featuredId ? (cards[featuredId] || { id: featuredId, name: featuredId, kind: "pal" }) : null;
      const toSide = (s, fallbackLabel) => ({
        label: (s && s.label) || fallbackLabel,
        life: s && typeof s.life === "number" ? s.life : 10,
        soulsStanding: s && s.souls ? s.souls.standing : 0,
        soulsRested: s && s.souls ? s.souls.rested : 0,
        soulsTotal: s && s.souls ? s.souls.total : 0,
        pals: s && Array.isArray(s.pals) ? s.pals.length : 0,
        structures: s && Array.isArray(s.structures) ? s.structures.length : 0,
        grave: s && Array.isArray(s.graveyardSeen) ? s.graveyardSeen.length : 0,
        graveTop: (s && s.graveyardTop) || null,
      });
      applyObsState({
        source: "boardcast-demo",
        updatedAt: Date.now(),
        title: doc.title || slug,
        turnNumber: turn.turnNumber || turnIdx + 1,
        activePlayer: turn.activePlayer || "p1",
        timeOfDay: turn.timeOfDay || "day",
        headline: turn.events && turn.events[0] ? turn.events[0].summary : `Turn ${turn.turnNumber || turnIdx + 1}`,
        spotlight: cardMeta,
        board: {
          p1: toSide(turn.p1, (doc.players && doc.players.p1) || "Player 1"),
          p2: toSide(turn.p2, (doc.players && doc.players.p2) || "Player 2"),
        },
      });
      turnIdx = (turnIdx + 1) % turns.length;
    };

    emitTurn();
    const intervalMs = Math.max(4000, Math.round((calloutSec || 7) * 1000));
    demoTimer = window.setInterval(emitTurn, intervalMs);
  } catch {
    // Match file unavailable.
  }
}

connectBroadcastChannel();
connectServerTransport();
if (matchParam) {
  void startMatchDemoPlayback(matchParam);
}

window.addEventListener("beforeunload", () => {
  if (hideTimer !== null) window.clearTimeout(hideTimer);
  if (pollTimer !== null) window.clearInterval(pollTimer);
  if (demoTimer !== null) window.clearInterval(demoTimer);
});
