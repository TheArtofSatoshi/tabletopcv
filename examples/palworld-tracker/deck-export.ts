// SPDX-License-Identifier: Apache-2.0
// PalworldCenter portable `PWC.<base64url>` deck code codec and plain-text exporter.
// Byte-for-byte compatible with `palworldcenter.com/src/lib/deckCode.ts` (`docs/deck-code-standard.md`).

import type { PalworldCardKind } from "./zones.js";

export const DECK_CODE_PREFIX = "PWC.";
export const DEFAULT_PALWORLD_CENTER_BASE_URL = "https://palworldcenter.com";

const DECK_CODE_VERSION = 0x01;
const MAX_U8 = 255;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export interface InferredDeckEntry {
  readonly cardId: string;
  readonly name: string;
  readonly kind: PalworldCardKind;
  readonly count: number;
  readonly palworldCenterUrl: string | null;
}

export interface PlayerInferredDeck {
  readonly main: readonly InferredDeckEntry[];
  readonly soul: readonly InferredDeckEntry[];
  readonly totalMainCopies: number;
  readonly totalSoulCopies: number;
  readonly pwcCode: string | null;
  readonly palworldCenterImportUrl: string | null;
  readonly textList: string;
}

function normalizeCardNumber(raw: string): string {
  return raw.trim().toUpperCase();
}

function stripWhitespace(raw: string): string {
  return raw.replace(/\s+/g, "");
}

function checksumByte(bytes: readonly number[] | Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    sum = (sum + bytes[i]!) & 0xff;
  }
  return sum;
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]!);
  }
  const b64 = btoa(bin);
  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(text: string): Uint8Array | null {
  if (!text || !/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) {
    return null;
  }
  const clean = text.replace(/-/g, "+").replace(/_/g, "/");
  const pad = clean.length % 4 === 0 ? "" : "=".repeat(4 - (clean.length % 4));
  try {
    const bin = atob(clean + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

function countsFor(list: readonly string[]): [string, number][] {
  const counts = new Map<string, number>();
  for (const raw of list) {
    const num = normalizeCardNumber(raw);
    if (!num || num.length > MAX_U8) continue;
    counts.set(num, (counts.get(num) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, MAX_U8);
}

function metadataPairs(metadata?: Readonly<Record<string, string>>): [string, string][] {
  if (!metadata) return [];
  return Object.entries(metadata)
    .map(([k, v]) => [k.trim().toLowerCase(), String(v)] as [string, string])
    .filter(([k, v]) => k.length > 0 && /^[\x20-\x7e]+$/.test(k) && v.length > 0)
    .filter(([, v]) => textEncoder.encode(v).length <= MAX_U8)
    .filter(([k]) => k.length <= MAX_U8)
    .slice(0, MAX_U8)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function readMetadataU8(
  payload: Uint8Array,
  offset: number,
  end: number,
): { metadata: Record<string, string>; next: number } | null {
  if (offset >= end) return null;
  const count = payload[offset]!;
  let pos = offset + 1;
  const metadata: Record<string, string> = {};
  for (let i = 0; i < count; i += 1) {
    if (pos + 2 > end) return null;
    const klen = payload[pos]!;
    pos += 1;
    if (klen === 0 || pos + klen + 1 > end) return null;
    const key = textDecoder.decode(payload.subarray(pos, pos + klen));
    pos += klen;
    const vlen = payload[pos]!;
    pos += 1;
    if (pos + vlen > end) return null;
    metadata[key] = textDecoder.decode(payload.subarray(pos, pos + vlen));
    pos += vlen;
  }
  return { metadata, next: pos };
}

function readAsciiSection(
  payload: Uint8Array,
  offset: number,
  end: number,
): { list: string[]; next: number } | null {
  if (offset >= end) return null;
  const unique = payload[offset]!;
  let pos = offset + 1;
  const list: string[] = [];
  for (let i = 0; i < unique; i += 1) {
    if (pos + 2 > end) return null;
    const count = payload[pos]!;
    const len = payload[pos + 1]!;
    pos += 2;
    if (len === 0 || pos + len > end) return null;
    const num = textDecoder.decode(payload.subarray(pos, pos + len));
    pos += len;
    for (let k = 0; k < count; k += 1) {
      list.push(num);
    }
  }
  return { list, next: pos };
}

/**
 * Encode a Palworld TCG decklist into a portable `PWC.<base64url>` deck code
 * compatible with `palworldcenter.com/src/lib/deckCode.ts`.
 */
export function encodePwcDeckCode(
  mainDeck: readonly string[],
  soulDeck: readonly string[],
  metadata?: Readonly<Record<string, string>>,
): string {
  const pairs = metadataPairs(metadata);
  const main = countsFor(mainDeck);
  const soul = countsFor(soulDeck);
  const bytes: number[] = [DECK_CODE_VERSION, pairs.length];

  for (const [key, val] of pairs) {
    const kb = textEncoder.encode(key);
    const vb = textEncoder.encode(val);
    bytes.push(kb.length, ...kb, vb.length, ...vb);
  }

  const pushSection = (entries: readonly [string, number][]): void => {
    bytes.push(entries.length);
    for (const [num, count] of entries) {
      bytes.push(Math.min(count, MAX_U8), num.length);
      for (let i = 0; i < num.length; i += 1) {
        bytes.push(num.charCodeAt(i) & 0xff);
      }
    }
  };

  pushSection(main);
  pushSection(soul);
  bytes.push(checksumByte(bytes));
  return DECK_CODE_PREFIX + b64urlEncode(new Uint8Array(bytes));
}

/**
 * Decode a portable `PWC.<base64url>` deck code.
 * Returns `null` if the prefix, base64url payload, version, bounds, or checksum is invalid.
 */
export function decodePwcDeckCode(
  raw: string,
): { main: string[]; soul: string[]; metadata: Record<string, string> } | null {
  if (typeof raw !== "string") return null;
  const clean = stripWhitespace(raw);
  if (!/^pwc\./i.test(clean)) return null;
  const payload = b64urlDecode(clean.slice(clean.indexOf(".") + 1));
  if (!payload || payload.length < 4 || payload[0] !== DECK_CODE_VERSION) return null;

  const end = payload.length - 1;
  if (checksumByte(payload.subarray(0, end)) !== payload[end]) return null;

  const meta = readMetadataU8(payload, 1, end);
  if (!meta) return null;
  const main = readAsciiSection(payload, meta.next, end);
  if (!main) return null;
  const soul = readAsciiSection(payload, main.next, end);
  if (!soul || soul.next !== end) return null;

  return { main: main.list, soul: soul.list, metadata: meta.metadata };
}

/**
 * Build a PalworldCenter deck builder import URL (`https://palworldcenter.com/decks/builder?import=PWC....`).
 * Returns `null` when both `mainDeck` and `soulDeck` contain zero valid card numbers.
 */
export function buildPalworldCenterImportUrl(
  mainDeck: readonly string[],
  soulDeck: readonly string[],
  metadata?: Readonly<Record<string, string>>,
  baseUrl = DEFAULT_PALWORLD_CENTER_BASE_URL,
): string | null {
  const hasAnyCard =
    mainDeck.some((c) => normalizeCardNumber(c).length > 0) ||
    soulDeck.some((c) => normalizeCardNumber(c).length > 0);
  if (!hasAnyCard) return null;

  const code = encodePwcDeckCode(mainDeck, soulDeck, metadata);
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  return `${normalizedBase}/decks/builder?import=${encodeURIComponent(code)}`;
}

/**
 * Format inferred deck entries as a plain-text decklist compatible with PalworldCenter's Import Modal:
 * `// Main Deck` + `Nx CARD-ID Name` lines, followed by `// Soul Deck` when non-empty.
 */
export function formatPalworldDeckTextList(
  main: readonly InferredDeckEntry[],
  soul: readonly InferredDeckEntry[] = [],
): string {
  const formatLine = (entry: InferredDeckEntry): string => {
    const id = normalizeCardNumber(entry.cardId);
    const name = entry.name.trim();
    return name && name !== id ? `${entry.count}x ${id} ${name}` : `${entry.count}x ${id}`;
  };

  const sections: string[] = [];
  if (main.length > 0) {
    sections.push(["// Main Deck", ...main.map(formatLine)].join("\n"));
  }
  if (soul.length > 0) {
    sections.push(["// Soul Deck", ...soul.map(formatLine)].join("\n"));
  }
  return sections.join("\n\n");
}
