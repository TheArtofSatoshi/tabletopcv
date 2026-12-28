// SPDX-License-Identifier: Apache-2.0
// TabletopCV Chrome Extension background service worker.
//
// Responsibilities:
//   - Handle externally_connectable handoff pinned to https://tabletop.cv/* and
//     https://palworldcenter.com/* (opens manager.html?install=... for explicit Consent Card
//     review; NEVER installs silently).
//   - Serve installed pack metadata (MatchablePack[]) and sanitized card details from
//     extension-origin IndexedDB to content scripts on youtube.com / twitch.tv.
//   - Sweep orphaned staged IndexedDB blobs on install/startup and prune channel prefs on removal.

import { type CardDetails, extractCatalogDetails } from "./card-details.js";
import { ALLOWED_EXTERNAL_ORIGINS, BUILTIN_TOY_PACK_KEY, STORAGE_KEYS } from "./constants.js";
import { openPackDb } from "./db.js";
import { type InternalMessage, parseExternalSiteMessage } from "./messages.js";
import { canonicalizePackUrl } from "./pack-verify.js";
import { type ChannelPackPrefs, type MatchablePack, pruneRemovedPackFromPrefs } from "./stream-match.js";

/** Open an extension page tab, or focus/update an existing one matching `basePath`. */
async function openOrFocusExtensionPage(basePath: string, query = ""): Promise<void> {
  const baseUrl = chrome.runtime.getURL(basePath);
  const fullUrl = query ? `${baseUrl}?${query}` : baseUrl;
  const existing = await chrome.tabs.query({ url: `${baseUrl}*` });
  const first = existing[0];
  if (first?.id !== undefined) {
    await chrome.tabs.update(first.id, { url: fullUrl, active: true });
    return;
  }
  await chrome.tabs.create({ url: fullUrl, active: true });
}

/** Validate an incoming externally_connectable message strictly against pinned origins. */
export async function handleExternalSiteMessage(
  rawMessage: unknown,
  senderOrigin: string | undefined,
  deps: {
    version: string;
    openManager: (canonicalUrl: string) => Promise<void>;
  },
): Promise<Record<string, unknown>> {
  if (!senderOrigin || !ALLOWED_EXTERNAL_ORIGINS.has(senderOrigin)) {
    return { ok: false, error: "origin-not-allowed" };
  }
  const msg = parseExternalSiteMessage(rawMessage);
  if (!msg) {
    return { ok: false, error: "invalid-message" };
  }
  if (msg.type === "ping") {
    return { ok: true, version: deps.version, mode: "mode-a" };
  }
  const canon = canonicalizePackUrl(msg.url);
  if (!canon.ok) {
    return { ok: false, error: canon.issue.code, message: canon.issue.message };
  }
  await deps.openManager(canon.url);
  return { ok: true, openedManager: true };
}

async function listMatchablePacks(): Promise<MatchablePack[]> {
  const db = await openPackDb();
  try {
    const packs = await db.listPacks();
    return packs.map((p) => ({
      packKey: p.packKey,
      packId: p.packId,
      displayName: p.displayName,
      enabled: p.enabled,
      twitchCategories: p.twitchCategories,
      youtubeTitlePatterns: p.manifest.streamMatchers?.youtubeTitlePatterns ?? [],
    }));
  } finally {
    db.close();
  }
}

async function loadPackCardDetails(packKey: string): Promise<Record<string, CardDetails>> {
  if (packKey === BUILTIN_TOY_PACK_KEY) {
    try {
      const resp = await fetch(chrome.runtime.getURL("toy/catalog.json"));
      if (!resp.ok) return {};
      const raw: unknown = await resp.json();
      return extractCatalogDetails(raw, null);
    } catch {
      return {};
    }
  }
  const db = await openPackDb();
  try {
    const active = await db.getActivePackFiles(packKey);
    if (!active) return {};
    const text = await active.catalogBlob.text();
    const raw: unknown = JSON.parse(text);
    return extractCatalogDetails(raw, active.record.homepage);
  } catch {
    return {};
  } finally {
    db.close();
  }
}

async function handlePacksChanged(removedPackKey?: string): Promise<void> {
  const stored = await chrome.storage.local.get([STORAGE_KEYS.channelPrefs, STORAGE_KEYS.packRevision]);
  const rawRev = stored[STORAGE_KEYS.packRevision];
  const prevRev = typeof rawRev === "number" ? rawRev : 0;
  const updates: Record<string, unknown> = { [STORAGE_KEYS.packRevision]: prevRev + 1 };
  if (removedPackKey) {
    const rawPrefs = stored[STORAGE_KEYS.channelPrefs];
    const prefs: ChannelPackPrefs =
      typeof rawPrefs === "object" && rawPrefs !== null && !Array.isArray(rawPrefs) ? (rawPrefs as ChannelPackPrefs) : {};
    updates[STORAGE_KEYS.channelPrefs] = pruneRemovedPackFromPrefs(prefs, removedPackKey);
  }
  await chrome.storage.local.set(updates);
}

if (typeof chrome !== "undefined" && chrome.runtime) {
  chrome.runtime.onInstalled.addListener(() => {
    void openPackDb()
      .then(async (db) => {
        try {
          await db.sweepOrphanBlobs();
        } finally {
          db.close();
        }
      })
      .catch(() => undefined);
  });

  chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
    let origin = sender.origin;
    if (!origin && sender.url) {
      try {
        origin = new URL(sender.url).origin;
      } catch {
        origin = undefined;
      }
    }
    void handleExternalSiteMessage(message, origin, {
      version: chrome.runtime.getManifest().version,
      openManager: (canonicalUrl) => openOrFocusExtensionPage("manager.html", `install=${encodeURIComponent(canonicalUrl)}`),
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  });

  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (typeof message !== "object" || message === null || typeof (message as { type?: unknown }).type !== "string") {
      return false;
    }
    const msg = message as InternalMessage;
    switch (msg.type) {
      case "open-manager": {
        const query = msg.installUrl ? `install=${encodeURIComponent(msg.installUrl)}` : "";
        void openOrFocusExtensionPage("manager.html", query)
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }));
        return true;
      }
      case "open-toy-table": {
        void openOrFocusExtensionPage("toy-table.html")
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }));
        return true;
      }
      case "list-matchable-packs": {
        void listMatchablePacks()
          .then((packs) => sendResponse({ ok: true, packs }))
          .catch((err) => sendResponse({ ok: false, error: String(err), packs: [] }));
        return true;
      }
      case "get-pack-details": {
        void loadPackCardDetails(msg.packKey)
          .then((details) => sendResponse({ ok: true, details }))
          .catch((err) => sendResponse({ ok: false, error: String(err), details: {} }));
        return true;
      }
      case "packs-changed": {
        void handlePacksChanged(msg.removedPackKey)
          .then(() => sendResponse({ ok: true }))
          .catch((err) => sendResponse({ ok: false, error: String(err) }));
        return true;
      }
      case "get-tab-status":
      case "set-tab-pack":
        return false;
    }
  });
}
