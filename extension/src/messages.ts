// SPDX-License-Identifier: Apache-2.0
// Runtime message types & shape guards for internal extension IPC and externally_connectable
// handoff from https://tabletop.cv/* and https://palworldcenter.com/*.

import { type CardDetails, parseCardDetails } from "./card-details.js";
import type { WatchSite } from "./stream-match.js";

export const VIEW_TAG = "tabletopcv-view";

/** Messages sent from content script -> view.html tooltip iframe. */
export type ToViewMessage =
  | {
      readonly tag: typeof VIEW_TAG;
      readonly kind: "card";
      readonly cardId: string;
      readonly name: string;
      readonly held?: true;
      readonly showArt?: boolean;
      readonly details?: CardDetails;
      readonly seq: number;
    }
  | { readonly tag: typeof VIEW_TAG; readonly kind: "hide" };

/** Messages sent from view.html tooltip iframe -> content script. */
export type FromViewMessage =
  | { readonly tag: typeof VIEW_TAG; readonly kind: "ready" }
  | { readonly tag: typeof VIEW_TAG; readonly kind: "size"; readonly cardId: string; readonly seq: number; readonly width: number; readonly height: number };

export function parseToView(data: unknown): ToViewMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.tag !== VIEW_TAG) return null;
  if (m.kind === "hide") return { tag: VIEW_TAG, kind: "hide" };
  if (
    m.kind === "card" &&
    typeof m.cardId === "string" &&
    typeof m.name === "string" &&
    typeof m.seq === "number" &&
    Number.isInteger(m.seq) &&
    m.seq > 0
  ) {
    const parsedDetails = m.details !== undefined ? parseCardDetails(m.details) : null;
    return {
      tag: VIEW_TAG,
      kind: "card",
      cardId: m.cardId,
      name: m.name,
      ...(m.held === true ? { held: true as const } : {}),
      ...(typeof m.showArt === "boolean" ? { showArt: m.showArt } : {}),
      ...(parsedDetails !== null ? { details: parsedDetails } : {}),
      seq: m.seq,
    };
  }
  return null;
}

export function parseFromView(data: unknown): FromViewMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.tag !== VIEW_TAG) return null;
  if (m.kind === "ready") return { tag: VIEW_TAG, kind: "ready" };
  if (
    m.kind === "size" &&
    typeof m.cardId === "string" &&
    typeof m.seq === "number" &&
    Number.isInteger(m.seq) &&
    typeof m.width === "number" &&
    Number.isFinite(m.width) &&
    m.width > 0 &&
    typeof m.height === "number" &&
    Number.isFinite(m.height) &&
    m.height > 0
  ) {
    return { tag: VIEW_TAG, kind: "size", cardId: m.cardId, seq: m.seq, width: m.width, height: m.height };
  }
  return null;
}

/** Tab status snapshot returned by content script to popup. */
export interface TabWatchStatus {
  readonly site: WatchSite;
  readonly activePackKey: string | null;
  readonly activePackName: string | null;
  readonly state: "active" | "ambiguous" | "idle";
  readonly reason: string;
  readonly matchingPackKeys: readonly string[];
  readonly suggestedPackKey: string | null;
  readonly suggestedPackName: string | null;
  readonly videoTitle: string | null;
  readonly twitchCategory: string | null;
  readonly channelKey: string | null;
  readonly channelLabel: string | null;
  readonly tabOverride: string | null;
  readonly rememberedPackKey: string | null;
}

/** Internal messages handled by background service worker or content script. */
export type InternalMessage =
  | { readonly type: "open-manager"; readonly installUrl?: string }
  | { readonly type: "open-toy-table" }
  | { readonly type: "packs-changed"; readonly removedPackKey?: string }
  | { readonly type: "get-tab-status" }
  | { readonly type: "set-tab-pack"; readonly packKey: string | null }
  | { readonly type: "list-matchable-packs" }
  | { readonly type: "get-pack-details"; readonly packKey: string };

/** External messages allowed strictly from pinned origins via externally_connectable. */
export type ExternalSiteMessage =
  | { readonly type: "ping" }
  | { readonly type: "install-pack"; readonly url: string };

export function parseExternalSiteMessage(data: unknown): ExternalSiteMessage | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type === "ping") return { type: "ping" };
  if (m.type === "install-pack" && typeof m.url === "string" && m.url.trim().length > 0 && m.url.length <= 2048) {
    return { type: "install-pack", url: m.url.trim() };
  }
  return null;
}
