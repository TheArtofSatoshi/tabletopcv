// SPDX-License-Identifier: Apache-2.0
// Toolbar popup (`popup.html`).
//
// Strictly uses `document.createElement` + `textContent` (zero `innerHTML`) and contains NO file
// inputs (folder picking lives exclusively in the persistent full-tab Pack Manager `manager.html`).

import { type RecentHoveredCard, sanitizeTrustedHttpsUrl } from "./card-details.js";
import {
  BUILTIN_TOY_PACK_KEY,
  hasEnabledPalworldPack,
  PALWORLD_BOARDCAST_URL,
  PALWORLD_HOSTED_PACK_URL,
  STORAGE_KEYS,
} from "./constants.js";
import type { TabWatchStatus } from "./messages.js";
import type { ChannelPackPrefs, MatchablePack } from "./stream-match.js";

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing required element #${id}`);
  return el as T;
}

const statusPill = byId<HTMLElement>("status-pill");
const statusLine = byId<HTMLElement>("status-line");
const detailLine = byId<HTMLElement>("detail-line");
const suggestBtn = byId<HTMLButtonElement>("suggest-btn");
const installPalworldBtn = byId<HTMLButtonElement>("install-palworld-btn");
const pickerSection = byId<HTMLElement>("picker-section");
const packSelect = byId<HTMLSelectElement>("pack-select");
const rememberWrap = byId<HTMLElement>("remember-wrap");
const rememberCheck = byId<HTMLInputElement>("remember-check");
const rememberLabel = byId<HTMLElement>("remember-label");
const showArtCheck = byId<HTMLInputElement>("show-art-check");
const autoYtCheck = byId<HTMLInputElement>("auto-yt-check");
const recentSection = byId<HTMLElement>("recent-section");
const recentList = byId<HTMLElement>("recent-list");
const clearRecentBtn = byId<HTMLButtonElement>("clear-recent-btn");
const toyBtn = byId<HTMLButtonElement>("toy-btn");
const managerBtn = byId<HTMLButtonElement>("manager-btn");
const boardcastShortcut = byId<HTMLElement>("boardcast-shortcut");

let currentTabId: number | null = null;
let currentStatus: TabWatchStatus | null = null;

function clearEl(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function addOption(sel: HTMLSelectElement, value: string, label: string): void {
  const opt = document.createElement("option");
  opt.value = value;
  opt.textContent = label;
  sel.appendChild(opt);
}

async function fetchPacks(): Promise<MatchablePack[]> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: "list-matchable-packs" })) as { packs?: MatchablePack[] } | undefined;
    return Array.isArray(res?.packs) ? res.packs : [];
  } catch {
    return [];
  }
}

async function saveChannelPref(channelKey: string, packKey: string | null): Promise<void> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.channelPrefs]);
  const raw = stored[STORAGE_KEYS.channelPrefs];
  const prefs: ChannelPackPrefs =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? { ...(raw as ChannelPackPrefs) } : {};
  if (packKey === null) {
    delete prefs[channelKey];
  } else {
    prefs[channelKey] = packKey;
  }
  await chrome.storage.local.set({ [STORAGE_KEYS.channelPrefs]: prefs });
}

function renderBoardcastShortcut(): void {
  clearEl(boardcastShortcut);
  const safeHref = sanitizeTrustedHttpsUrl(PALWORLD_BOARDCAST_URL);
  if (!safeHref) {
    boardcastShortcut.hidden = true;
    return;
  }
  const label = document.createElement("span");
  label.className = "shortcut-label";
  label.textContent = "PalworldCenter";
  boardcastShortcut.appendChild(label);

  const link = document.createElement("a");
  link.className = "shortcut-link";
  link.href = safeHref;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent = "Boardcast Replays ↗";
  boardcastShortcut.appendChild(link);
  boardcastShortcut.hidden = false;
}

function renderRecentCards(cards: readonly RecentHoveredCard[]): void {
  clearEl(recentList);
  if (cards.length === 0) {
    recentSection.hidden = true;
    return;
  }
  recentSection.hidden = false;
  for (const item of cards) {
    const li = document.createElement("li");
    li.className = "recent-item";

    const info = document.createElement("div");
    info.className = "recent-info";

    const name = document.createElement("span");
    name.className = "recent-name";
    name.textContent = item.name;
    info.appendChild(name);

    const metaParts: string[] = [item.cardId];
    if (item.details?.cost !== null && item.details?.cost !== undefined) metaParts.push(`◇${item.details.cost}`);
    if (item.details?.power !== null && item.details?.power !== undefined) metaParts.push(`PWR ${item.details.power}`);
    if (item.details?.durability !== null && item.details?.durability !== undefined) metaParts.push(`DUR ${item.details.durability}`);
    if (item.details?.strike !== null && item.details?.strike !== undefined) metaParts.push(`STR ${item.details.strike}`);
    const meta = document.createElement("span");
    meta.className = "recent-meta";
    meta.textContent = metaParts.join(" · ");
    info.appendChild(meta);

    li.appendChild(info);

    const safeHref = sanitizeTrustedHttpsUrl(item.details?.palworldCenterUrl);
    if (safeHref) {
      const link = document.createElement("a");
      link.className = "recent-link";
      link.href = safeHref;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Card ↗";
      li.appendChild(link);
    }

    recentList.appendChild(li);
  }
}

async function applySelection(overridePackKey?: string): Promise<void> {
  if (currentTabId === null || !currentStatus) return;
  const val = overridePackKey !== undefined ? overridePackKey : packSelect.value;
  const tabPackKey = val === "" ? null : val;
  try {
    await chrome.tabs.sendMessage(currentTabId, { type: "set-tab-pack", packKey: tabPackKey });
  } catch {
    // tab may have navigated
  }
  if (currentStatus.channelKey && overridePackKey === undefined) {
    if (rememberCheck.checked && tabPackKey !== null) {
      await saveChannelPref(currentStatus.channelKey, tabPackKey);
    } else if (!rememberCheck.checked && currentStatus.rememberedPackKey !== null) {
      await saveChannelPref(currentStatus.channelKey, null);
    }
  }
  await loadState();
}

async function loadState(): Promise<void> {
  const [tabs, packs, stored] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    fetchPacks(),
    chrome.storage.local.get([STORAGE_KEYS.showCardArt, STORAGE_KEYS.autoMatchYouTube, STORAGE_KEYS.recentCards]),
  ]);

  showArtCheck.checked = stored[STORAGE_KEYS.showCardArt] !== false;
  autoYtCheck.checked = stored[STORAGE_KEYS.autoMatchYouTube] === true;
  const recent = Array.isArray(stored[STORAGE_KEYS.recentCards])
    ? (stored[STORAGE_KEYS.recentCards] as RecentHoveredCard[])
    : [];
  renderRecentCards(recent);

  const hasPalworldPack = hasEnabledPalworldPack(packs);
  installPalworldBtn.hidden = hasPalworldPack;
  renderBoardcastShortcut();

  const tab = tabs[0];
  currentTabId = tab?.id ?? null;

  let tabStatus: TabWatchStatus | null = null;
  if (currentTabId !== null) {
    try {
      const res = (await chrome.tabs.sendMessage(currentTabId, { type: "get-tab-status" })) as { ok?: boolean; status?: TabWatchStatus } | undefined;
      if (res?.ok && res.status) tabStatus = res.status;
    } catch {
      tabStatus = null;
    }
  }
  currentStatus = tabStatus;
  suggestBtn.hidden = true;

  if (!tabStatus) {
    statusPill.className = "pill pill-idle";
    statusPill.textContent = "Standby";
    statusLine.textContent = "Open a YouTube or Twitch video, or test offline on the Toy Table.";
    detailLine.textContent = hasPalworldPack
      ? "Palworld TCG pack ready — hover cards on YouTube or Twitch."
      : "Install the Palworld TCG pack for rich stats, JP names & card art.";
    pickerSection.hidden = true;
    return;
  }

  pickerSection.hidden = false;
  clearEl(packSelect);
  addOption(packSelect, "", tabStatus.site === "twitch" ? "Auto (Twitch category)" : "Auto / Off");
  addOption(packSelect, "off", "Off on this tab");
  addOption(packSelect, BUILTIN_TOY_PACK_KEY, "Toy Card Game (Built-in Demo)");
  for (const p of packs) {
    if (!p.enabled) continue;
    const tag = tabStatus.matchingPackKeys.includes(p.packKey) || tabStatus.suggestedPackKey === p.packKey ? " ★" : "";
    addOption(packSelect, p.packKey, `${p.displayName}${tag}`);
  }

  const selectedValue = tabStatus.tabOverride ?? tabStatus.activePackKey ?? "";
  packSelect.value = selectedValue;

  if (tabStatus.state === "active") {
    statusPill.className = "pill pill-active";
    statusPill.textContent = "Active";
    statusLine.textContent = tabStatus.activePackName ?? "Active pack";
    detailLine.textContent =
      tabStatus.site === "twitch" && tabStatus.twitchCategory
        ? `Twitch · ${tabStatus.twitchCategory}`
        : tabStatus.reason === "youtube-title"
          ? "YouTube · matched video title"
          : tabStatus.site === "youtube"
            ? "YouTube · active on this video"
            : "Hover cards on the video";
  } else if (tabStatus.state === "ambiguous") {
    statusPill.className = "pill pill-warn";
    statusPill.textContent = "Pick pack";
    statusLine.textContent = `${tabStatus.matchingPackKeys.length} packs match — pick one`;
    detailLine.textContent = tabStatus.twitchCategory ? `Matched: ${tabStatus.twitchCategory}` : "Choose which pack to run.";
  } else {
    statusPill.className = "pill pill-idle";
    statusPill.textContent = "Idle";
    statusLine.textContent = tabStatus.site === "youtube" ? "Pick a pack to hover cards on this video" : "No matching pack for this stream";
    detailLine.textContent =
      tabStatus.site === "twitch" && tabStatus.twitchCategory
        ? `Twitch category: ${tabStatus.twitchCategory}`
        : tabStatus.suggestedPackName
          ? `Detected ${tabStatus.suggestedPackName} in video title.`
          : "Enable Auto-activate below or pick a pack for this channel.";
    if (tabStatus.suggestedPackKey && tabStatus.suggestedPackName && tabStatus.tabOverride !== "off") {
      suggestBtn.textContent = `Activate ${tabStatus.suggestedPackName} on this video`;
      suggestBtn.hidden = false;
    }
  }

  if (tabStatus.channelKey) {
    rememberWrap.hidden = false;
    rememberLabel.textContent = `Remember for ${tabStatus.channelLabel ?? tabStatus.channelKey}`;
    rememberCheck.checked = tabStatus.rememberedPackKey !== null;
  } else {
    rememberWrap.hidden = true;
    rememberCheck.checked = false;
  }
}

packSelect.addEventListener("change", () => {
  void applySelection();
});

rememberCheck.addEventListener("change", () => {
  void applySelection();
});

suggestBtn.addEventListener("click", () => {
  if (currentStatus?.suggestedPackKey) {
    void applySelection(currentStatus.suggestedPackKey);
  }
});

installPalworldBtn.addEventListener("click", () => {
  void (async () => {
    try {
      await chrome.runtime.sendMessage({
        type: "open-manager",
        installUrl: PALWORLD_HOSTED_PACK_URL,
      });
    } finally {
      window.close();
    }
  })();
});

showArtCheck.addEventListener("change", () => {
  void chrome.storage.local.set({ [STORAGE_KEYS.showCardArt]: showArtCheck.checked });
});

autoYtCheck.addEventListener("change", () => {
  void chrome.storage.local.set({ [STORAGE_KEYS.autoMatchYouTube]: autoYtCheck.checked });
});

clearRecentBtn.addEventListener("click", () => {
  void chrome.storage.local.set({ [STORAGE_KEYS.recentCards]: [] }).then(() => renderRecentCards([]));
});

toyBtn.addEventListener("click", () => {
  void chrome.runtime.sendMessage({ type: "open-toy-table" }).then(() => window.close());
});

managerBtn.addEventListener("click", () => {
  void chrome.runtime.sendMessage({ type: "open-manager" }).then(() => window.close());
});

void loadState();
