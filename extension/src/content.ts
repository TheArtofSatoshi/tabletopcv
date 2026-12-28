// SPDX-License-Identifier: Apache-2.0
// Content script for https://www.youtube.com/* and https://www.twitch.tv/*.
//
// Activation policy:
//   - Twitch: exact normalized category match across enabled packs (tie >= 2 stays idle).
//   - YouTube: manual per-tab or per-channel picker by default, with 1-click title suggestions
//     in the popup and an opt-in "Auto-match YouTube titles" preference.
// Uses Push Host v2 (`startPushHostContent`) + nonce-bound private `MessagePort` + GPU-loss
// recovery (`?exclude=webgpu` routing to bundled Nano CPU WASM fallback), plus rich card
// inspector tooltips powered by the active pack's catalog metadata.

import { type HostContent, startPushHostContent } from "@cardvision/host-content";
import type { ExecutionProvider } from "@tabletopcv/providers";

import type { CardDetails, RecentHoveredCard } from "./card-details.js";
import { makeProductConfig } from "./config.js";
import { BUILTIN_TOY_PACK_KEY, STORAGE_KEYS } from "./constants.js";
import type { TabWatchStatus } from "./messages.js";
import { excludeQuery, planRecovery, RECOVERY_FAILURE_LIMIT } from "./recovery.js";
import {
  type ActivationDecision,
  type ChannelPackPrefs,
  type MatchablePack,
  matchYouTubeTitlePacks,
  resolveStreamActivation,
  twitchChannelKey,
  type WatchSite,
  youtubeChannelKey,
} from "./stream-match.js";
import { createRichViewAdapter } from "./view-adapter.js";

const MAX_RECENT_CARDS = 8;

function detectSite(): WatchSite | null {
  if (location.protocol !== "https:") return null;
  if (location.hostname === "www.youtube.com") return "youtube";
  if (location.hostname === "www.twitch.tv") return "twitch";
  return null;
}

/** Read current Twitch category link safely using textContent only (zero HTML parsing). */
function readTwitchCategory(): string | null {
  const selectors = [
    'a[data-a-target="stream-game-link"]',
    'a[href^="/directory/category/"]',
    'a[href^="/directory/game/"]',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    const text = el?.textContent?.trim();
    if (text) return text;
  }
  return null;
}

/** Read current YouTube video title safely using textContent only. */
function readYouTubeTitle(): string | null {
  const selectors = [
    "ytd-watch-metadata h1 yt-formatted-string",
    "h1.ytd-watch-metadata yt-formatted-string",
    "h1.title yt-formatted-string",
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    const text = el?.textContent?.trim();
    if (text) return text;
  }
  const title = document.title.replace(/\s*-\s*YouTube\s*$/i, "").trim();
  return title || null;
}

/** Read canonical YouTube channel handle/ID and display name safely via DOM properties. */
function readYouTubeChannel(): { key: string | null; label: string | null } {
  const link = document.querySelector<HTMLAnchorElement>(
    'ytd-video-owner-renderer a[href*="/@"], ytd-video-owner-renderer a[href*="/channel/"], ytd-channel-name a[href]',
  );
  if (!link) return { key: null, label: null };
  const key = youtubeChannelKey(link.getAttribute("href") ?? link.href);
  const label = link.textContent?.trim() || null;
  return { key, label };
}

function readChannelInfo(site: WatchSite): { key: string | null; label: string | null } {
  if (site === "youtube") return readYouTubeChannel();
  const key = twitchChannelKey(location.pathname);
  return { key, label: key ? key.slice(3) : null };
}

async function fetchMatchablePacks(): Promise<MatchablePack[]> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: "list-matchable-packs" })) as { ok?: boolean; packs?: MatchablePack[] } | undefined;
    return Array.isArray(res?.packs) ? res.packs : [];
  } catch {
    return [];
  }
}

async function fetchPackDetails(packKey: string): Promise<Record<string, CardDetails>> {
  try {
    const res = (await chrome.runtime.sendMessage({ type: "get-pack-details", packKey })) as
      | { ok?: boolean; details?: Record<string, CardDetails> }
      | undefined;
    return res?.ok && res.details && typeof res.details === "object" ? res.details : {};
  } catch {
    return {};
  }
}

async function readPrefs(): Promise<{
  channelPrefs: ChannelPackPrefs;
  showCardArt: boolean;
  autoMatchYouTube: boolean;
}> {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.channelPrefs,
    STORAGE_KEYS.showCardArt,
    STORAGE_KEYS.autoMatchYouTube,
  ]);
  const rawChannels = stored[STORAGE_KEYS.channelPrefs];
  const channelPrefs: ChannelPackPrefs =
    typeof rawChannels === "object" && rawChannels !== null && !Array.isArray(rawChannels)
      ? (rawChannels as ChannelPackPrefs)
      : {};
  const showCardArt = stored[STORAGE_KEYS.showCardArt] !== false;
  const autoMatchYouTube = stored[STORAGE_KEYS.autoMatchYouTube] === true;
  return { channelPrefs, showCardArt, autoMatchYouTube };
}

async function recordRecentCard(entry: RecentHoveredCard): Promise<void> {
  try {
    const stored = await chrome.storage.local.get([STORAGE_KEYS.recentCards]);
    const prev = Array.isArray(stored[STORAGE_KEYS.recentCards])
      ? (stored[STORAGE_KEYS.recentCards] as RecentHoveredCard[])
      : [];
    const deduped = prev.filter((item) => item.cardId !== entry.cardId);
    const next = [entry, ...deduped].slice(0, MAX_RECENT_CARDS);
    await chrome.storage.local.set({ [STORAGE_KEYS.recentCards]: next });
  } catch {
    // non-fatal if storage is temporarily unavailable
  }
}

const site = detectSite();
if (site !== null) {
  let packs: MatchablePack[] = [];
  let channelPrefs: ChannelPackPrefs = {};
  let showCardArt = true;
  let autoMatchYouTube = false;
  let tabOverride: string | null = null;
  let lastDecision: ActivationDecision = { kind: "idle", reason: site === "youtube" ? "youtube-manual-only" : "no-match" };
  let activePackKey: string | null = null;
  let activeCardDetails: Record<string, CardDetails> = {};
  let activeHost: HostContent | null = null;
  let excludedProviders: ExecutionProvider[] = [];
  let consecutiveFailures = 0;

  const packNameFor = (key: string | null): string | null => {
    if (!key) return null;
    if (key === BUILTIN_TOY_PACK_KEY) return "Toy Card Game (Built-in Demo)";
    return packs.find((p) => p.packKey === key)?.displayName ?? null;
  };

  const stopHost = (): void => {
    if (activeHost) {
      activeHost.stop();
      activeHost = null;
    }
    activePackKey = null;
    activeCardDetails = {};
  };

  const buildComputePath = (packKey: string): string => {
    const parts = [`packKey=${encodeURIComponent(packKey)}`];
    const ex = excludeQuery(excludedProviders);
    if (ex) parts.push(ex);
    return `compute.html?${parts.join("&")}`;
  };

  const mountHostForPack = (packKey: string): void => {
    stopHost();
    activePackKey = packKey;
    const expectedPackKey = packKey;
    void fetchPackDetails(packKey).then((map) => {
      if (activePackKey === expectedPackKey) {
        activeCardDetails = map;
      }
    });
    const config = makeProductConfig(buildComputePath(packKey));
    activeHost = startPushHostContent({
      config,
      win: window,
      doc: document,
      extensionUrl: (path) => chrome.runtime.getURL(path),
      storage: chrome.storage.local,
      storageChanges: chrome.storage.onChanged,
      view: createRichViewAdapter({
        getDetails: (cardId) => activeCardDetails[cardId] ?? null,
        shouldShowArt: () => showCardArt,
        onCardShown: (card, details) => {
          void recordRecentCard({
            cardId: card.cardId,
            name: card.name,
            packName: packNameFor(activePackKey) ?? "TabletopCV",
            timestamp: Date.now(),
            details,
          });
        },
      }),
      sendNonce: (msg) => chrome.runtime.sendMessage(msg),
    });
  };

  /** Trigger GPU-loss recovery by recreating the compute iframe without WebGPU. */
  const handleRuntimeFailure = (): void => {
    consecutiveFailures += 1;
    if (consecutiveFailures < RECOVERY_FAILURE_LIMIT || !activePackKey) return;
    consecutiveFailures = 0;
    const plan = planRecovery(
      { executionProviders: ["webgpu", "wasm"], inUse: ["webgpu"], hasFallbackTier: true },
      excludedProviders,
    );
    if (plan.kind === "recreate") {
      excludedProviders = plan.exclude;
      mountHostForPack(activePackKey);
    } else {
      stopHost();
    }
  };

  window.addEventListener("error", (ev) => {
    if (activeHost && typeof ev.message === "string" && /webgpu|device lost/i.test(ev.message)) {
      handleRuntimeFailure();
    }
  });

  const evaluate = (): void => {
    const twitchCategory = site === "twitch" ? readTwitchCategory() : null;
    const youtubeTitle = site === "youtube" ? readYouTubeTitle() : null;
    const channel = readChannelInfo(site);
    const decision = resolveStreamActivation({
      site,
      packs,
      twitchCategory,
      youtubeTitle,
      autoMatchYouTube,
      channelKey: channel.key,
      tabOverride,
      channelPrefs,
    });
    lastDecision = decision;

    if (decision.kind === "active") {
      if (activePackKey !== decision.packKey || !activeHost) {
        consecutiveFailures = 0;
        mountHostForPack(decision.packKey);
      }
    } else {
      stopHost();
    }
  };

  let refreshScheduled: ReturnType<typeof setTimeout> | null = null;
  const scheduleEvaluate = (): void => {
    if (refreshScheduled !== null) return;
    refreshScheduled = setTimeout(() => {
      refreshScheduled = null;
      evaluate();
    }, 350);
  };

  const refreshAll = async (): Promise<void> => {
    const [nextPacks, prefs] = await Promise.all([fetchMatchablePacks(), readPrefs()]);
    packs = nextPacks;
    channelPrefs = prefs.channelPrefs;
    showCardArt = prefs.showCardArt;
    autoMatchYouTube = prefs.autoMatchYouTube;
    evaluate();
  };

  void refreshAll();

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    if (
      changes[STORAGE_KEYS.packRevision] ||
      changes[STORAGE_KEYS.channelPrefs] ||
      changes[STORAGE_KEYS.showCardArt] ||
      changes[STORAGE_KEYS.autoMatchYouTube]
    ) {
      void refreshAll();
    }
  });

  // Watch SPA navigation & Twitch category / YouTube title updates cleanly without polling.
  let lastHref = location.href;
  const observer = new MutationObserver(() => {
    if (location.href !== lastHref) {
      lastHref = location.href;
      tabOverride = null;
    }
    scheduleEvaluate();
  });
  observer.observe(document.documentElement, { childList: true, subtree: true });

  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (typeof message !== "object" || message === null) return false;
    const m = message as { type?: unknown; packKey?: unknown };
    if (m.type === "get-tab-status") {
      evaluate();
      const channel = readChannelInfo(site);
      const videoTitle = site === "youtube" ? readYouTubeTitle() : null;
      const ytMatches = site === "youtube" ? matchYouTubeTitlePacks(videoTitle, packs) : [];
      const suggestedPackKey = ytMatches.length === 1 ? ytMatches[0]! : null;
      const status: TabWatchStatus = {
        site,
        activePackKey: lastDecision.kind === "active" ? lastDecision.packKey : null,
        activePackName: lastDecision.kind === "active" ? packNameFor(lastDecision.packKey) : null,
        state: lastDecision.kind,
        reason: lastDecision.kind === "ambiguous" ? "multiple-packs-match" : lastDecision.reason,
        matchingPackKeys: lastDecision.kind === "ambiguous" ? lastDecision.matchingPackKeys : [],
        suggestedPackKey,
        suggestedPackName: packNameFor(suggestedPackKey),
        videoTitle,
        twitchCategory: site === "twitch" ? readTwitchCategory() : null,
        channelKey: channel.key,
        channelLabel: channel.label,
        tabOverride,
        rememberedPackKey: channel.key ? channelPrefs[channel.key] ?? null : null,
      };
      sendResponse({ ok: true, status });
      return false;
    }
    if (m.type === "set-tab-pack") {
      tabOverride = typeof m.packKey === "string" ? m.packKey : null;
      evaluate();
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });
}
