// SPDX-License-Identifier: Apache-2.0
// Stream activation policy for TabletopCV Chrome Extension:
//   - Twitch: exact normalized category match (0 matches -> idle; 1 match -> active;
//     >=2 matches -> ambiguous/idle so no hostile pack can hijack another game).
//     Manual per-tab or per-channel override resolves ties or forces a pack/off.
//   - YouTube: NEVER silently auto-activates from titles by default (`autoMatchYouTube` defaults
//     to false). Exposes plain NFKC substring title hints so the popup can show a 1-click
//     "Activate Palworld TCG" suggestion, or auto-activate when the user explicitly opts in.

import { matchStreamTitle } from "@tabletopcv/pack";

import { BUILTIN_TOY_PACK_KEY } from "./constants.js";

export type WatchSite = "youtube" | "twitch";

export interface MatchablePack {
  readonly packKey: string;
  readonly packId?: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly twitchCategories: readonly string[];
  readonly youtubeTitlePatterns?: readonly string[];
}

/** Remembered per-channel selections keyed by `"yt:<channelId>"` or `"tw:<channelLogin>"`. */
export type ChannelPackPrefs = Record<string, string>;

export interface ActivationInput {
  readonly site: WatchSite;
  readonly packs: readonly MatchablePack[];
  /** Raw Twitch category text (e.g. "Palworld Official Card Game"), null on YouTube or when absent. */
  readonly twitchCategory: string | null;
  /** Optional YouTube video title for opt-in title matching and popup hints. */
  readonly youtubeTitle?: string | null;
  /** Opt-in flag allowing exact 1-pack YouTube title matches to auto-activate (default false). */
  readonly autoMatchYouTube?: boolean;
  /** Canonical channel key (`"yt:<id>"` or `"tw:<login>"`), or null if unknown. */
  readonly channelKey: string | null;
  /** Explicit per-tab manual selection (`null` = not set, `"off"` = forced off, else `packKey`). */
  readonly tabOverride: string | null;
  /** Remembered per-channel pack selections. */
  readonly channelPrefs: Readonly<ChannelPackPrefs>;
}

export type ActivationDecision =
  | {
      readonly kind: "active";
      readonly packKey: string;
      readonly reason: "tab-override" | "channel-pref" | "twitch-category" | "youtube-title";
    }
  | { readonly kind: "ambiguous"; readonly matchingPackKeys: readonly string[]; readonly twitchCategory: string }
  | { readonly kind: "idle"; readonly reason: "forced-off" | "youtube-manual-only" | "no-twitch-category" | "no-match" };

export function normalizeCategory(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase();
}

/** Return enabled pack keys whose plain NFKC `youtubeTitlePatterns` match `title` (zero RegEx). */
export function matchYouTubeTitlePacks(title: string | null | undefined, packs: readonly MatchablePack[]): string[] {
  const cleanTitle = title?.trim() ?? "";
  if (!cleanTitle) return [];
  const matched: string[] = [];
  for (const pack of packs) {
    if (!pack.enabled) continue;
    const patterns = pack.youtubeTitlePatterns ?? [];
    if (patterns.length === 0) continue;
    if (matchStreamTitle({ twitchCategories: [], youtubeTitlePatterns: patterns }, { youtubeTitle: cleanTitle })) {
      matched.push(pack.packKey);
    }
  }
  return matched;
}

/** Canonical YouTube channel identifier derived from channel href or handle, or null. */
export function youtubeChannelKey(rawHrefOrHandle: string | null | undefined): string | null {
  if (!rawHrefOrHandle) return null;
  const trimmed = rawHrefOrHandle.trim();
  if (!trimmed) return null;
  const handleMatch = /(?:^|\/)(@[A-Za-z0-9._-]{2,60})(?:\/|$|[?#])/.exec(trimmed);
  if (handleMatch?.[1]) return `yt:${handleMatch[1].toLowerCase()}`;
  const channelIdMatch = /\/channel\/(UC[A-Za-z0-9_-]{10,40})(?:\/|$|[?#])/.exec(trimmed);
  if (channelIdMatch?.[1]) return `yt:${channelIdMatch[1]}`;
  const customMatch = /\/(?:c|user)\/([A-Za-z0-9._-]{2,60})(?:\/|$|[?#])/.exec(trimmed);
  if (customMatch?.[1]) return `yt:c:${customMatch[1].toLowerCase()}`;
  return null;
}

/** Canonical Twitch channel key from a twitch.tv pathname, or null on non-channel pages. */
export function twitchChannelKey(pathname: string): string | null {
  const m = /^\/([A-Za-z0-9_]{1,25})(?:\/(?:clip\/[A-Za-z0-9_-]+)?)?\/?$/.exec(pathname);
  if (!m?.[1]) return null;
  const login = m[1].toLowerCase();
  const reserved = new Set([
    "bits", "broadcast", "collections", "creatorcamp", "directory", "downloads", "drops",
    "following", "friends", "inventory", "jobs", "messages", "moderator", "p", "payments",
    "popout", "prime", "privacy", "products", "search", "settings", "store", "subscriptions",
    "team", "turbo", "u", "videos", "wallet",
  ]);
  if (reserved.has(login)) return null;
  return `tw:${login}`;
}

function isSelectablePack(packKey: string, packs: readonly MatchablePack[]): boolean {
  if (packKey === BUILTIN_TOY_PACK_KEY) return true;
  return packs.some((p) => p.packKey === packKey && p.enabled);
}

/** Decide which pack (if any) activates on the current YouTube or Twitch tab. */
export function resolveStreamActivation(input: ActivationInput): ActivationDecision {
  // 1. Explicit per-tab manual override always wins.
  if (input.tabOverride === "off") {
    return { kind: "idle", reason: "forced-off" };
  }
  if (input.tabOverride && isSelectablePack(input.tabOverride, input.packs)) {
    return { kind: "active", packKey: input.tabOverride, reason: "tab-override" };
  }

  // 2. Remembered per-channel preference (applies to both YouTube and Twitch).
  if (input.channelKey) {
    const pref = input.channelPrefs[input.channelKey];
    if (pref === "off") return { kind: "idle", reason: "forced-off" };
    if (pref && isSelectablePack(pref, input.packs)) {
      return { kind: "active", packKey: pref, reason: "channel-pref" };
    }
  }

  // 3. YouTube: manual-only unless the user explicitly opted into YouTube title auto-matching.
  if (input.site === "youtube") {
    if (input.autoMatchYouTube === true) {
      const titleMatches = matchYouTubeTitlePacks(input.youtubeTitle, input.packs);
      if (titleMatches.length === 1) {
        return { kind: "active", packKey: titleMatches[0]!, reason: "youtube-title" };
      }
      if (titleMatches.length >= 2) {
        return {
          kind: "ambiguous",
          matchingPackKeys: titleMatches,
          twitchCategory: input.youtubeTitle?.trim() ?? "",
        };
      }
      return { kind: "idle", reason: "no-match" };
    }
    return { kind: "idle", reason: "youtube-manual-only" };
  }

  // 4. Twitch exact category match across enabled packs.
  const rawCat = input.twitchCategory?.trim() ?? "";
  if (!rawCat) {
    return { kind: "idle", reason: "no-twitch-category" };
  }
  const target = normalizeCategory(rawCat);
  const matched: string[] = [];
  for (const pack of input.packs) {
    if (!pack.enabled) continue;
    const hit = pack.twitchCategories.some((cat) => normalizeCategory(cat) === target);
    if (hit) matched.push(pack.packKey);
  }
  if (matched.length === 1) {
    return { kind: "active", packKey: matched[0]!, reason: "twitch-category" };
  }
  if (matched.length >= 2) {
    return { kind: "ambiguous", matchingPackKeys: matched, twitchCategory: rawCat };
  }
  return { kind: "idle", reason: "no-match" };
}

/** Prune any remembered channel preferences referencing a removed pack. */
export function pruneRemovedPackFromPrefs(prefs: Readonly<ChannelPackPrefs>, removedPackKey: string): ChannelPackPrefs {
  const next: ChannelPackPrefs = {};
  for (const [channelKey, packKey] of Object.entries(prefs)) {
    if (packKey !== removedPackKey) next[channelKey] = packKey;
  }
  return next;
}
