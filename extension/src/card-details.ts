// SPDX-License-Identifier: Apache-2.0
// Structured card metadata extraction and strict HTTPS allowlist sanitization for rich
// tooltips and popup card links (Palworld Official Card Game + generic TabletopCV packs).

export interface CardDetails {
  readonly cardId: string;
  readonly name: string;
  readonly kind: string | null;
  readonly setCode: string | null;
  readonly setName: string | null;
  readonly rarity: string | null;
  readonly language: string | null;
  readonly color: string | null;
  readonly cost: number | null;
  readonly power: number | null;
  readonly durability: number | null;
  readonly strike: number | null;
  readonly elements: readonly string[];
  readonly workSuitability: readonly string[];
  readonly keywords: readonly string[];
  readonly lucky: boolean;
  readonly quick: boolean;
  readonly rulesText: string | null;
  readonly nameJp: string | null;
  readonly palworldCenterUrl: string | null;
  readonly artUrl: string | null;
}

export interface RecentHoveredCard {
  readonly cardId: string;
  readonly name: string;
  readonly packName: string;
  readonly timestamp: number;
  readonly details: CardDetails | null;
}

const TRUSTED_MEDIA_HOSTS = new Set(["palworldcenter.com", "www.palworldcenter.com", "tabletop.cv"]);

/** Validate an HTTPS URL strictly against trusted hosts (plus optional pack homepage host). */
export function sanitizeTrustedHttpsUrl(raw: unknown, extraAllowedOrigin?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (TRUSTED_MEDIA_HOSTS.has(host)) {
    return parsed.href;
  }
  if (extraAllowedOrigin) {
    try {
      const allowed = new URL(extraAllowedOrigin);
      if (allowed.protocol === "https:" && allowed.hostname.toLowerCase() === host) {
        return parsed.href;
      }
    } catch {
      // ignore invalid extra origin
    }
  }
  return null;
}

function asText(value: unknown, maxLen = 120): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim();
  if (!cleaned) return null;
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1)}…` : cleaned;
}

function asInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.trunc(value);
}

function asTextList(value: unknown, maxItems = 8, maxLen = 40): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    const t = asText(item, maxLen);
    if (t && !out.includes(t)) {
      out.push(t);
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

/** Extract a safe CardDetails lookup map from a validated catalog JSON object. */
export function extractCatalogDetails(
  rawCatalog: unknown,
  homepageOrigin?: string | null,
): Record<string, CardDetails> {
  const out: Record<string, CardDetails> = {};
  if (typeof rawCatalog !== "object" || rawCatalog === null) return out;
  const cards = (rawCatalog as { cards?: unknown }).cards;
  if (!Array.isArray(cards)) return out;

  for (const item of cards) {
    if (typeof item !== "object" || item === null) continue;
    const c = item as Record<string, unknown>;
    const cardId = asText(c.id, 64);
    const name = asText(c.name, 120);
    if (!cardId || !name) continue;
    const kind = asText(c.kind, 32);
    const extra =
      typeof c.extra === "object" && c.extra !== null && !Array.isArray(c.extra)
        ? (c.extra as Record<string, unknown>)
        : {};
    const facets =
      typeof c.facets === "object" && c.facets !== null && !Array.isArray(c.facets)
        ? (c.facets as Record<string, unknown>)
        : {};

    const firstFacetText = (key: string): string | null => {
      const val = facets[key];
      if (typeof val === "string") return asText(val, 40);
      if (Array.isArray(val) && typeof val[0] === "string") return asText(val[0], 40);
      return null;
    };

    const details: CardDetails = {
      cardId,
      name,
      kind,
      setCode: asText(extra.setCode, 32) ?? firstFacetText("set"),
      setName: asText(extra.setName, 80),
      rarity: asText(extra.rarity, 16) ?? firstFacetText("rarity"),
      language: asText(extra.language, 12) ?? firstFacetText("language"),
      color: asText(extra.color, 24) ?? firstFacetText("color"),
      cost: asInt(extra.cost) ?? asInt(facets.cost),
      power: asInt(extra.power),
      durability: asInt(extra.durability),
      strike: asInt(extra.strike),
      elements: asTextList(extra.elements, 4, 24),
      workSuitability: asTextList(extra.workSuitability, 6, 32),
      keywords: asTextList(extra.keywords, 6, 32),
      lucky: extra.lucky === true,
      quick: extra.quick === true,
      rulesText: asText(extra.rulesText, 700),
      nameJp: asText(extra.nameJp, 120),
      palworldCenterUrl: sanitizeTrustedHttpsUrl(extra.palworldCenterUrl, homepageOrigin),
      artUrl: sanitizeTrustedHttpsUrl(extra.artUrl, homepageOrigin),
    };
    out[cardId] = details;
  }
  return out;
}

/** Validate a structured CardDetails payload received across an iframe postMessage boundary. */
export function parseCardDetails(raw: unknown): CardDetails | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const cardId = asText(r.cardId, 64);
  const name = asText(r.name, 120);
  if (!cardId || !name) return null;
  return {
    cardId,
    name,
    kind: asText(r.kind, 32),
    setCode: asText(r.setCode, 32),
    setName: asText(r.setName, 80),
    rarity: asText(r.rarity, 16),
    language: asText(r.language, 12),
    color: asText(r.color, 24),
    cost: asInt(r.cost),
    power: asInt(r.power),
    durability: asInt(r.durability),
    strike: asInt(r.strike),
    elements: asTextList(r.elements, 4, 24),
    workSuitability: asTextList(r.workSuitability, 6, 32),
    keywords: asTextList(r.keywords, 6, 32),
    lucky: r.lucky === true,
    quick: r.quick === true,
    rulesText: asText(r.rulesText, 700),
    nameJp: asText(r.nameJp, 120),
    palworldCenterUrl: sanitizeTrustedHttpsUrl(r.palworldCenterUrl),
    artUrl: sanitizeTrustedHttpsUrl(r.artUrl),
  };
}

/** Whether a CardDetails object carries rich game metadata beyond bare name & id. */
export function hasRichDetails(details: CardDetails | null | undefined): boolean {
  if (!details) return false;
  return Boolean(
    details.cost !== null ||
      details.power !== null ||
      details.durability !== null ||
      details.strike !== null ||
      details.color !== null ||
      details.elements.length > 0 ||
      details.workSuitability.length > 0 ||
      details.keywords.length > 0 ||
      details.rulesText !== null ||
      details.artUrl !== null,
  );
}
