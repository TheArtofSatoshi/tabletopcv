// SPDX-License-Identifier: Apache-2.0
// Rich card-inspector ViewAdapter placing the isolated tooltip iframe beside the hovered card.
// Supplies structured card metadata (stats, elements, work suitability, rules text, optional
// sanitized HTTPS art) when available and degrades cleanly to a compact name tooltip otherwise.

import type { ShownCard, ViewAdapter, ViewFrame, ViewLayout } from "@cardvision/host-content";

import type { CardDetails } from "./card-details.js";
import { parseFromView, VIEW_TAG } from "./messages.js";

const FIRST_SIZE = { width: 260, height: 72 };
const GAP = 12;
const CORNER_RADIUS = 12;

export interface RichViewAdapterOptions {
  /** Look up structured CardDetails for the hovered card id (from the active pack catalog). */
  getDetails?: (cardId: string) => CardDetails | null;
  /** Whether opt-in card artwork previews are enabled. */
  shouldShowArt?: () => boolean;
  /** Optional notification when a card is shown (e.g., to record recent cards for popup links). */
  onCardShown?: (card: ShownCard, details: CardDetails | null) => void;
}

export function createRichViewAdapter(opts: RichViewAdapterOptions = {}): ViewAdapter {
  let frame: ViewFrame | null = null;
  let ready = false;
  let told: { cardId: string; name: string; held: boolean; showArt: boolean; seq: number } | null = null;
  let sized: { cardId: string; seq: number; width: number; height: number } | null = null;
  let seq = 0;

  return {
    look: { title: "TabletopCV card inspector", shadow: "0 12px 32px rgba(6, 7, 14, 0.72)" },

    attach(next) {
      frame = next;
      ready = false;
      told = null;
      sized = null;
      next.place({ left: 0, top: 0, ...FIRST_SIZE, cornerRadius: CORNER_RADIUS });
    },

    detach() {
      frame = null;
      ready = false;
      told = null;
      sized = null;
    },

    message(data) {
      const msg = parseFromView(data);
      if (!msg) return false;
      if (msg.kind === "ready") {
        const changed = !ready;
        ready = true;
        return changed;
      }
      if (!told || msg.cardId !== told.cardId || msg.seq !== told.seq) return false;
      const changed = !sized || sized.width !== msg.width || sized.height !== msg.height || sized.seq !== msg.seq;
      sized = { cardId: msg.cardId, seq: msg.seq, width: msg.width, height: msg.height };
      return changed;
    },

    show(card: ShownCard, layout: ViewLayout) {
      if (!frame || !ready) return false;
      const held = card.held === true;
      const showArt = opts.shouldShowArt ? opts.shouldShowArt() : true;
      if (!told || told.cardId !== card.cardId || told.name !== card.name || told.held !== held || told.showArt !== showArt) {
        seq += 1;
        told = { cardId: card.cardId, name: card.name, held, showArt, seq };
        sized = null;
        const details = opts.getDetails ? opts.getDetails(card.cardId) : null;
        const ok = frame.post({
          tag: VIEW_TAG,
          kind: "card",
          cardId: card.cardId,
          name: card.name,
          showArt,
          ...(details !== null ? { details } : {}),
          ...(held ? { held: true as const } : {}),
          seq,
        });
        if (!ok) {
          told = null;
          return false;
        }
        opts.onCardShown?.(card, details);
      }
      if (!sized || sized.cardId !== card.cardId || sized.seq !== told.seq) return false;
      const { width, height } = sized;
      const { card: box, viewport, minTop } = layout;
      const right = box.left + box.width + GAP;
      const leftOfCard = box.left - GAP - width;
      let left: number;
      if (right + width <= viewport.width - 8) {
        left = right;
      } else if (leftOfCard >= 8) {
        left = leftOfCard;
      } else {
        left = Math.max(8, Math.min(viewport.width - width - 8, right));
      }
      const maxTop = Math.max(minTop + 8, viewport.height - height - 8);
      const top = Math.min(Math.max(box.top, minTop + 8), maxTop);
      frame.place({ left, top, width, height, cornerRadius: CORNER_RADIUS });
      return true;
    },

    hide() {
      frame?.post({ tag: VIEW_TAG, kind: "hide" });
    },
  };
}

/** Backwards-compatible alias for tests and minimal integrations. */
export function createNamesOnlyViewAdapter(): ViewAdapter {
  return createRichViewAdapter({ shouldShowArt: () => false });
}
