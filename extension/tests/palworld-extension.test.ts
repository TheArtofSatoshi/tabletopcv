// SPDX-License-Identifier: Apache-2.0
// Palworld TCG Chrome extension unit tests: rich card details extraction, HTTPS URL allowlist,
// YouTube/Twitch Palworld stream matching, PalworldCenter externally_connectable handoff, and
// rich ViewAdapter messaging.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { handleExternalSiteMessage } from "../src/background.js";
import { extractCatalogDetails, hasRichDetails, parseCardDetails, sanitizeTrustedHttpsUrl } from "../src/card-details.js";
import {
  ALLOWED_EXTERNAL_ORIGINS,
  hasEnabledPalworldPack,
  isPalworldPack,
  PALWORLD_BOARDCAST_URL,
  PALWORLD_HOSTED_PACK_URL,
  PALWORLD_PACK_ID_PREFIX,
} from "../src/constants.js";
import { parseToView, VIEW_TAG } from "../src/messages.js";
import { canonicalizePackUrl } from "../src/pack-verify.js";
import { type MatchablePack, matchYouTubeTitlePacks, resolveStreamActivation } from "../src/stream-match.js";
import { createRichViewAdapter } from "../src/view-adapter.js";

const extRoot = fileURLToPath(new URL("..", import.meta.url));

const PALWORLD_PACK: MatchablePack = {
  packKey: "url:palworld-bilingual",
  displayName: "Palworld Official Card Game (EN+JP)",
  enabled: true,
  twitchCategories: ["Palworld Official Card Game", "Palworld"],
  youtubeTitlePatterns: ["Palworld TCG", "Palworld Official Card Game", "パルワールド カードゲーム"],
};

describe("Palworld card details & strict HTTPS sanitization", () => {
  it("extracts full Palworld card details including landscape Structures and JP metadata", () => {
    const rawCatalog = {
      game: "palworld",
      cards: [
        {
          id: "EBP01-001",
          name: "Jormuntide Ignis – Savage Lava Dragon",
          kind: "pal",
          extra: {
            setCode: "EBP01",
            setName: "Dawn of Palpagos",
            rarity: "RR",
            language: "en",
            color: "Red",
            cost: 8,
            power: 1600,
            durability: null,
            strike: 3,
            elements: ["Fire", "Dragon"],
            workSuitability: ["Kindling"],
            keywords: ["Assault"],
            lucky: true,
            quick: false,
            rulesText: "[CONT] Assault",
            nameJp: "荒ぶる溶岩竜 – アグニドラ",
            palworldCenterUrl: "https://palworldcenter.com/cards/ebp01-001",
            artUrl: "https://palworldcenter.com/images/cards/EBP01/EBP01-001.png",
          },
        },
        {
          id: "EBP01-015",
          name: "Mounted Machine Gun",
          kind: "structure",
          extra: {
            setCode: "EBP01",
            rarity: "U",
            color: "Red",
            cost: 4,
            power: null,
            durability: 1000,
            workSuitability: ["Handiwork"],
            rulesText: "[ACT] [1/Turn] Deal 500 Damage.",
            artUrl: "https://evil.example.com/spoof.png",
          },
        },
      ],
    };

    const details = extractCatalogDetails(rawCatalog, "https://palworldcenter.com");
    const jorm = details["EBP01-001"]!;
    expect(hasRichDetails(jorm)).toBe(true);
    expect(jorm.cost).toBe(8);
    expect(jorm.power).toBe(1600);
    expect(jorm.strike).toBe(3);
    expect(jorm.lucky).toBe(true);
    expect(jorm.elements).toEqual(["Fire", "Dragon"]);
    expect(jorm.workSuitability).toEqual(["Kindling"]);
    expect(jorm.nameJp).toBe("荒ぶる溶岩竜 – アグニドラ");
    expect(jorm.palworldCenterUrl).toBe("https://palworldcenter.com/cards/ebp01-001");
    expect(jorm.artUrl).toBe("https://palworldcenter.com/images/cards/EBP01/EBP01-001.png");

    // Untrusted host art URL is rejected even if present in catalog extra.
    const gun = details["EBP01-015"]!;
    expect(gun.durability).toBe(1000);
    expect(gun.artUrl).toBeNull();
  });

  it("rejects non-HTTPS, credentialed, or untrusted URLs in sanitizeTrustedHttpsUrl", () => {
    expect(sanitizeTrustedHttpsUrl("https://palworldcenter.com/cards/foo")).toBe("https://palworldcenter.com/cards/foo");
    expect(sanitizeTrustedHttpsUrl("http://palworldcenter.com/cards/foo")).toBeNull();
    expect(sanitizeTrustedHttpsUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeTrustedHttpsUrl("data:image/png;base64,AAAA")).toBeNull();
    expect(sanitizeTrustedHttpsUrl("https://user:pass@palworldcenter.com/a")).toBeNull();
    expect(sanitizeTrustedHttpsUrl("https://attacker.example/card.png")).toBeNull();
    expect(sanitizeTrustedHttpsUrl("https://cdn.example.org/card.png", "https://cdn.example.org")).toBe(
      "https://cdn.example.org/card.png",
    );
  });

  it("round-trips rich ToViewMessage safely through parseToView", () => {
    const details = parseCardDetails({
      cardId: "ETD01-001",
      name: "Grizzbolt – Rumbling Tank",
      kind: "pal",
      color: "Red",
      cost: 7,
      power: 1600,
      strike: 4,
      elements: ["Electric"],
      workSuitability: ["Electricity", "Crafting"],
      lucky: true,
      rulesText: "[CONT] Assault",
      artUrl: "https://palworldcenter.com/images/cards/ETD01/ETD01-001.png",
    });
    expect(details).not.toBeNull();
    const parsed = parseToView({
      tag: VIEW_TAG,
      kind: "card",
      cardId: "ETD01-001",
      name: "Grizzbolt – Rumbling Tank",
      showArt: true,
      details,
      seq: 1,
    });
    expect(parsed?.kind).toBe("card");
    if (parsed?.kind === "card") {
      expect(parsed.details?.cost).toBe(7);
      expect(parsed.details?.artUrl).toBe("https://palworldcenter.com/images/cards/ETD01/ETD01-001.png");
    }
  });
});

describe("Palworld stream matching & PalworldCenter handoff", () => {
  it("matches Palworld Twitch categories and YouTube EN/JP titles", () => {
    expect(
      resolveStreamActivation({
        site: "twitch",
        packs: [PALWORLD_PACK],
        twitchCategory: "Palworld Official Card Game",
        channelKey: "tw:palworldcaster",
        tabOverride: null,
        channelPrefs: {},
      }),
    ).toEqual({ kind: "active", packKey: PALWORLD_PACK.packKey, reason: "twitch-category" });

    // YouTube hints detect EN and JP Palworld titles cleanly.
    expect(matchYouTubeTitlePacks("Palworld TCG Regional Finals — Red/Blue vs Green/Purple", [PALWORLD_PACK])).toEqual([
      PALWORLD_PACK.packKey,
    ]);
    expect(matchYouTubeTitlePacks("【パルワールド カードゲーム】対戦動画", [PALWORLD_PACK])).toEqual([
      PALWORLD_PACK.packKey,
    ]);

    // Default YouTube policy remains safe manual-only unless opted in.
    expect(
      resolveStreamActivation({
        site: "youtube",
        packs: [PALWORLD_PACK],
        twitchCategory: null,
        youtubeTitle: "Palworld TCG Finals",
        channelKey: "yt:@palworldcenter",
        tabOverride: null,
        channelPrefs: {},
      }),
    ).toEqual({ kind: "idle", reason: "youtube-manual-only" });

    // Opt-in autoMatchYouTube activates cleanly when 1 pack matches.
    expect(
      resolveStreamActivation({
        site: "youtube",
        packs: [PALWORLD_PACK],
        twitchCategory: null,
        youtubeTitle: "Palworld TCG Finals",
        autoMatchYouTube: true,
        channelKey: "yt:@palworldcenter",
        tabOverride: null,
        channelPrefs: {},
      }),
    ).toEqual({ kind: "active", packKey: PALWORLD_PACK.packKey, reason: "youtube-title" });
  });

  it("accepts 1-click pack install handoff from https://palworldcenter.com", async () => {
    const openManager = vi.fn(async () => undefined);
    const res = await handleExternalSiteMessage(
      { type: "install-pack", url: "https://palworldcenter.com/packs/palworld/tabletopcv-pack.json" },
      "https://palworldcenter.com",
      { version: "0.1.0", openManager },
    );
    expect(res).toEqual({ ok: true, openedManager: true });
    expect(openManager).toHaveBeenCalledWith("https://palworldcenter.com/packs/palworld/tabletopcv-pack.json");

    const blocked = await handleExternalSiteMessage(
      { type: "install-pack", url: "https://palworldcenter.com/packs/palworld/tabletopcv-pack.json" },
      "https://evil.example.com",
      { version: "0.1.0", openManager },
    );
    expect(blocked).toEqual({ ok: false, error: "origin-not-allowed" });
  });

  it("createRichViewAdapter posts details & notifies onCardShown", () => {
    const posted: unknown[] = [];
    const placed: unknown[] = [];
    const seen: string[] = [];
    const details = parseCardDetails({
      cardId: "ETD01-001",
      name: "Grizzbolt – Rumbling Tank",
      kind: "pal",
      cost: 7,
      power: 1600,
      strike: 4,
    })!;
    const adapter = createRichViewAdapter({
      getDetails: (id) => (id === "ETD01-001" ? details : null),
      shouldShowArt: () => true,
      onCardShown: (card) => seen.push(card.cardId),
    });
    adapter.attach({
      place: (b) => placed.push(b),
      post: (m) => {
        posted.push(m);
        return true;
      },
    });
    expect(adapter.message({ tag: VIEW_TAG, kind: "ready" })).toBe(true);
    const layout = {
      picture: { left: 0, top: 0, width: 1280, height: 720 },
      card: { left: 100, top: 100, width: 120, height: 168 },
      others: [],
      viewport: { width: 1280, height: 720 },
      minTop: 0,
      visible: false,
    };
    const card = {
      cardId: "ETD01-001",
      name: "Grizzbolt – Rumbling Tank",
      box: { x: 0.1, y: 0.1, width: 0.1, height: 0.2 },
      others: [],
    };
    // First show sends payload and awaits iframe size measurement.
    expect(adapter.show(card, layout)).toBe(false);
    expect(seen).toEqual(["ETD01-001"]);
    expect(posted).toHaveLength(1);
    expect(adapter.message({ tag: VIEW_TAG, kind: "size", cardId: "ETD01-001", seq: 1, width: 360, height: 220 })).toBe(true);
    expect(adapter.show(card, layout)).toBe(true);
    expect(placed.length).toBeGreaterThanOrEqual(2);
  });
});

describe("One-click hosted Palworld TCG pack install flow", () => {
  it("canonicalizes PALWORLD_HOSTED_PACK_URL cleanly and matches ALLOWED_EXTERNAL_ORIGINS", async () => {
    const canon = canonicalizePackUrl(PALWORLD_HOSTED_PACK_URL);
    expect(canon.ok).toBe(true);
    if (canon.ok) {
      expect(canon.url).toBe("https://palworldcenter.com/packs/palworld/tabletopcv-pack.json");
      expect(canon.origin).toBe("https://palworldcenter.com");
      expect(ALLOWED_EXTERNAL_ORIGINS.has(canon.origin)).toBe(true);

      const openManager = vi.fn(async () => undefined);
      const res = await handleExternalSiteMessage({ type: "install-pack", url: canon.url }, canon.origin, {
        version: "0.1.0",
        openManager,
      });
      expect(res).toEqual({ ok: true, openedManager: true });
      expect(openManager).toHaveBeenCalledWith(canon.url);
    }
  });

  it("detects enabled Palworld packs by packId prefix (and displayName fallback)", () => {
    expect(PALWORLD_PACK_ID_PREFIX).toBe("palworld-");
    expect(hasEnabledPalworldPack([])).toBe(false);
    const otherPack: MatchablePack = {
      packKey: "url:other",
      packId: "sorcery-en",
      displayName: "Sorcery",
      enabled: true,
      twitchCategories: [],
    };
    const disabledPalworld: MatchablePack = {
      packKey: "url:pw",
      packId: "palworld-ocg-en-jp",
      displayName: "Palworld Official Card Game (EN+JP)",
      enabled: false,
      twitchCategories: [],
    };
    const enabledPalworld: MatchablePack = {
      ...disabledPalworld,
      enabled: true,
    };
    expect(hasEnabledPalworldPack([otherPack])).toBe(false);
    expect(hasEnabledPalworldPack([disabledPalworld])).toBe(false);
    expect(hasEnabledPalworldPack([enabledPalworld])).toBe(true);
    expect(isPalworldPack({ packId: "palworld-en" })).toBe(true);
    expect(isPalworldPack({ packId: "palworld-ocg-bilingual" })).toBe(true);
    expect(isPalworldPack({ packId: "other-game", displayName: "Palworld Fake" })).toBe(false);
    expect(hasEnabledPalworldPack([PALWORLD_PACK])).toBe(true);
  });

  it("exposes install buttons and Boardcast Replays shortcut safely without violating security hygiene", () => {
    expect(PALWORLD_BOARDCAST_URL).toBe("https://palworldcenter.com/play/boardcast");
    expect(sanitizeTrustedHttpsUrl(PALWORLD_BOARDCAST_URL)).toBe("https://palworldcenter.com/play/boardcast");

    const popupHtml = readFileSync(join(extRoot, "static", "popup.html"), "utf-8");
    const managerHtml = readFileSync(join(extRoot, "static", "manager.html"), "utf-8");
    const popupTs = readFileSync(join(extRoot, "src", "popup.ts"), "utf-8");
    const managerTs = readFileSync(join(extRoot, "src", "manager.ts"), "utf-8");

    expect(popupHtml).toContain('id="install-palworld-btn"');
    expect(popupHtml).toContain("Install Palworld TCG Pack");
    expect(/<button[^>]*id="install-palworld-btn"[^>]*\bhidden\b/.test(popupHtml)).toBe(true);
    expect(popupHtml).toContain('id="boardcast-shortcut"');
    expect(/type\s*=\s*["']file["']|webkitdirectory/i.test(popupHtml)).toBe(false);
    expect(/\son[a-z]+\s*=/i.test(popupHtml)).toBe(false);

    expect(managerHtml).toContain('id="install-palworld-preset-btn"');
    expect(managerHtml).toContain("Palworld TCG (EN+JP) · palworldcenter.com");
    expect(/\son[a-z]+\s*=/i.test(managerHtml)).toBe(false);

    const forbidden = /\.(?:innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write\s*\(|\beval\s*\(|\bnew\s+Function\b/;
    expect(forbidden.test(popupTs)).toBe(false);
    expect(forbidden.test(managerTs)).toBe(false);
    expect(popupTs).toContain("PALWORLD_HOSTED_PACK_URL");
    expect(popupTs).toContain("PALWORLD_BOARDCAST_URL");
    expect(popupTs).toContain("Boardcast Replays ↗");
    expect(popupTs).toContain('link.rel = "noopener noreferrer"');
    expect(managerTs).toContain("PALWORLD_HOSTED_PACK_URL");
    expect(managerTs).toContain("PALWORLD_BOARDCAST_URL");
    expect(managerTs).toContain("Boardcast Replays ↗");
    expect(managerTs).toContain("isPalworldPack(pack)");
    expect(managerTs).toContain('boardcastLink.rel = "noopener noreferrer"');
    expect(managerTs).toContain("namesOnly (optional tooltip art from trusted pack homepage when enabled)");
    expect(managerTs).toContain("Manual picker by default (optional title auto-match toggle in popup)");
  });
});
