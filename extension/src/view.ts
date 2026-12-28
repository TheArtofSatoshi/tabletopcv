// SPDX-License-Identifier: Apache-2.0
// Isolated card-inspector tooltip iframe (`view.html`).
// Renders strictly via `document.createElement` + `textContent` (zero `innerHTML`) and enforces
// strict HTTPS host allowlisting on optional card art previews.

import { allowedParentOrigin } from "@cardvision/host-settings";

import { type CardDetails, hasRichDetails, sanitizeTrustedHttpsUrl } from "./card-details.js";
import { makeProductConfig } from "./config.js";
import { type FromViewMessage, parseToView, VIEW_TAG } from "./messages.js";

const config = makeProductConfig();
const cardEl = document.getElementById("card") as HTMLElement;
const artWrapEl = document.getElementById("art-wrap") as HTMLElement;
const headerMetaEl = document.getElementById("header-meta") as HTMLElement;
const nameEl = document.getElementById("name") as HTMLElement;
const nameJpEl = document.getElementById("name-jp") as HTMLElement;
const statsEl = document.getElementById("stats") as HTMLElement;
const tagsEl = document.getElementById("tags") as HTMLElement;
const rulesEl = document.getElementById("rules") as HTMLElement;
const badgeEl = document.getElementById("badge") as HTMLElement;

const ancestor = (location as Location & { ancestorOrigins?: DOMStringList }).ancestorOrigins?.[0];
const parentOrigin = ancestor !== undefined && allowedParentOrigin(ancestor, config) ? ancestor : null;

let currentSeq = 0;
let currentCardId = "";

function postParent(message: FromViewMessage): void {
  if (parentOrigin !== null) {
    window.parent.postMessage(message, parentOrigin);
  }
}

function clearEl(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function makePill(text: string, cls: string): HTMLElement {
  const span = document.createElement("span");
  span.className = cls;
  span.textContent = text;
  return span;
}

function colorClass(color: string | null): string {
  switch ((color ?? "").toLowerCase()) {
    case "red":
      return "accent-red";
    case "blue":
      return "accent-blue";
    case "green":
      return "accent-green";
    case "purple":
      return "accent-purple";
    case "colorless":
      return "accent-colorless";
    default:
      return "accent-default";
  }
}

function reportSize(): void {
  if (!currentCardId || currentSeq <= 0 || cardEl.hidden) return;
  const rect = cardEl.getBoundingClientRect();
  postParent({
    tag: VIEW_TAG,
    kind: "size",
    cardId: currentCardId,
    seq: currentSeq,
    width: Math.max(160, Math.min(440, Math.ceil(rect.width))),
    height: Math.max(48, Math.min(540, Math.ceil(rect.height))),
  });
}

function renderArt(details: CardDetails | undefined, showArt: boolean, seq: number): void {
  clearEl(artWrapEl);
  const safeUrl = showArt && details?.artUrl ? sanitizeTrustedHttpsUrl(details.artUrl) : null;
  if (!safeUrl) {
    artWrapEl.hidden = true;
    artWrapEl.className = "tooltip-art";
    return;
  }
  const isLandscape = details?.kind?.toLowerCase() === "structure";
  artWrapEl.className = isLandscape ? "tooltip-art tooltip-art-landscape" : "tooltip-art tooltip-art-portrait";
  const img = document.createElement("img");
  img.alt = details?.name ?? "";
  img.referrerPolicy = "no-referrer";
  img.decoding = "async";
  img.addEventListener("load", () => {
    if (seq === currentSeq) reportSize();
  });
  img.addEventListener("error", () => {
    if (seq === currentSeq) {
      artWrapEl.hidden = true;
      clearEl(artWrapEl);
      reportSize();
    }
  });
  img.src = safeUrl;
  artWrapEl.appendChild(img);
  artWrapEl.hidden = false;
}

function renderCard(
  cardId: string,
  name: string,
  held: boolean,
  showArt: boolean,
  details: CardDetails | undefined,
  seq: number,
): void {
  currentCardId = cardId;
  currentSeq = seq;

  const rich = hasRichDetails(details);
  cardEl.className = `tooltip-card ${rich ? "tooltip-rich" : "tooltip-compact"} ${colorClass(details?.color ?? null)}`;

  renderArt(details, showArt, seq);

  clearEl(headerMetaEl);
  const idChip = details?.rarity ? `${cardId} · ${details.rarity}` : cardId;
  headerMetaEl.appendChild(makePill(idChip, "meta-id"));
  if (details?.kind) {
    const label = details.kind.charAt(0).toUpperCase() + details.kind.slice(1);
    headerMetaEl.appendChild(makePill(label, "meta-kind"));
  }
  if (details?.color) {
    headerMetaEl.appendChild(makePill(details.color, `meta-color color-${details.color.toLowerCase()}`));
  }
  if (details?.language === "jp") {
    headerMetaEl.appendChild(makePill("JP", "meta-lang"));
  }
  headerMetaEl.hidden = !rich;

  nameEl.textContent = name;

  if (details?.nameJp && details.nameJp !== name) {
    nameJpEl.textContent = details.nameJp;
    nameJpEl.hidden = false;
  } else {
    nameJpEl.textContent = "";
    nameJpEl.hidden = true;
  }

  clearEl(statsEl);
  if (details) {
    if (details.cost !== null) statsEl.appendChild(makePill(`◇ ${details.cost}`, "stat-pill stat-cost"));
    if (details.power !== null) statsEl.appendChild(makePill(`PWR ${details.power}`, "stat-pill stat-power"));
    if (details.durability !== null) statsEl.appendChild(makePill(`DUR ${details.durability}`, "stat-pill stat-durability"));
    if (details.strike !== null) statsEl.appendChild(makePill(`STR ${details.strike}`, "stat-pill stat-strike"));
    if (details.lucky) statsEl.appendChild(makePill("☆ Lucky", "stat-pill stat-lucky"));
    if (details.quick) statsEl.appendChild(makePill("⚡ Quick", "stat-pill stat-quick"));
  }
  statsEl.hidden = statsEl.childElementCount === 0;

  clearEl(tagsEl);
  if (details) {
    for (const elName of details.elements) {
      tagsEl.appendChild(makePill(elName, "tag-pill tag-element"));
    }
    for (const work of details.workSuitability) {
      tagsEl.appendChild(makePill(work, "tag-pill tag-work"));
    }
  }
  tagsEl.hidden = tagsEl.childElementCount === 0;

  if (details?.rulesText) {
    rulesEl.textContent = details.rulesText;
    rulesEl.hidden = false;
  } else {
    rulesEl.textContent = "";
    rulesEl.hidden = true;
  }

  const footerParts: string[] = [];
  if (details?.setName) footerParts.push(details.setName);
  if (details?.palworldCenterUrl) footerParts.push("PalworldCenter.com");
  if (held) footerParts.push("held");
  badgeEl.textContent = footerParts.length > 0 ? footerParts.join(" · ") : held ? "TabletopCV · held" : "TabletopCV";

  cardEl.hidden = false;
  reportSize();
}

window.addEventListener("message", (event) => {
  if (!event.isTrusted || event.source !== window.parent || parentOrigin === null || event.origin !== parentOrigin) {
    return;
  }
  const msg = parseToView(event.data);
  if (!msg) return;
  if (msg.kind === "hide") {
    cardEl.hidden = true;
    return;
  }
  renderCard(msg.cardId, msg.name, msg.held === true, msg.showArt !== false, msg.details, msg.seq);
});

postParent({ tag: VIEW_TAG, kind: "ready" });
