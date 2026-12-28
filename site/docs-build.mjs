// SPDX-License-Identifier: Apache-2.0
// Build-time Markdown + Mermaid SVG documentation compiler for https://tabletop.cv/docs/.
// Compiles `docs/*.md` into static HTML under `<out>/docs/` plus `<out>/docs/search-index.json`:
//   - Single source of truth: reads directly from `docs/*.md`
//   - Zero inline `<style>` tags and zero inline `style="..."` attributes (strict `style-src 'self'` CSP)
//   - All Mermaid diagrams rendered to adaptive SVG at build time via `beautiful-mermaid` (scoped marker IDs)
//   - Curated 5-section user-journey sidebar, right-rail "On this page" TOC, prev/next pager, and link checks

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const SITE_ORIGIN = "https://tabletop.cv";
export const EXCLUDED_SIDEBAR_SLUGS = new Set(["cws-reviewer-notes", "overview"]);

/** Curated user-journey sidebar navigation (31 pages across 5 sections). */
export const DOCS_NAV = [
  {
    id: "getting-started",
    label: "Getting Started",
    blurb: "Go from a card list and match video to live card recognition in minutes.",
    items: [
      { slug: "start-here", title: "Start Here" },
      { slug: "quickstart", title: "Quickstart" },
      { slug: "your-game", title: "Your Game" },
      { slug: "palworld", title: "Palworld TCG" },
      { slug: "adapt-your-game", title: "Adapt Your Game" },
    ],
  },
  {
    id: "sdk-packs-extensions",
    label: "SDK, Packs & Extensions",
    blurb: "Build portable Game Pack v1 manifests, Chrome extensions, and @tabletopcv/core apps.",
    items: [
      { slug: "pack-spec", title: "Game Pack v1 Spec" },
      { slug: "extension", title: "Browser Extension" },
      { slug: "extension-session", title: "Extension Session" },
      { slug: "stability", title: "SDK Stability" },
      { slug: "commands", title: "CLI Commands" },
    ],
  },
  {
    id: "architecture-diagrams",
    label: "Architecture & Diagrams",
    blurb: "Pipeline diagrams, 4-corner quad detection, DINOv2-S spatial tokens, and hover rules.",
    items: [
      { slug: "how-it-works", title: "How It Works" },
      { slug: "hover-map", title: "Hover Map" },
      { slug: "hover-spec", title: "Hover Spec" },
      { slug: "hover-coverage", title: "Hover Coverage" },
      { slug: "release-files", title: "Release Files" },
    ],
  },
  {
    id: "training-evaluation-hosting",
    label: "Training, Evaluation & Hosting",
    blurb: "Fine-tune models, label footage, calibrate thresholds, and self-host releases.",
    items: [
      { slug: "train", title: "Train" },
      { slug: "labeling", title: "Labeling" },
      { slug: "measure", title: "Measure" },
      { slug: "method", title: "Method" },
      { slug: "model-card", title: "Model Card" },
      { slug: "data-card", title: "Data Card" },
      { slug: "languages", title: "Languages" },
      { slug: "cdn", title: "Self-Hosting CDN" },
      { slug: "remote-releases", title: "Remote Releases" },
      { slug: "refresh-rule-template", title: "Refresh Rules" },
      { slug: "store-uploads", title: "Store Uploads" },
    ],
  },
  {
    id: "background-reference",
    label: "Background & Reference",
    blurb: "Answers on licensing, provenance, design trade-offs, and the full page index.",
    items: [
      { slug: "faq", title: "FAQ" },
      { slug: "whats-included", title: "What's Included" },
      { slug: "what-we-tried", title: "What We Tried" },
      { slug: "how-this-was-built", title: "How This Was Built" },
      { slug: "reference", title: "All Pages" },
    ],
  },
];

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function stripHtmlComments(text, replacement = "") {
  let out = String(text);
  for (;;) {
    const start = out.indexOf("<!--");
    if (start < 0) break;
    const end = out.indexOf("-->", start + 4);
    if (end < 0) break;
    out = out.slice(0, start) + replacement + out.slice(end + 3);
  }
  return out;
}

function stripHtmlTags(text, replacement = "") {
  let out = String(text);
  let searchFrom = 0;
  for (;;) {
    const start = out.indexOf("<", searchFrom);
    if (start < 0) break;
    const end = out.indexOf(">", start + 1);
    if (end < 0) break;
    const inner = out.lastIndexOf("<", end - 1);
    const open = inner > start ? inner : start;
    if (end === open + 1) {
      searchFrom = end + 1;
      continue;
    }
    out = out.slice(0, open) + replacement + out.slice(end + 1);
    searchFrom = 0;
  }
  return out;
}

function stripStyleElements(svg) {
  let out = String(svg);
  for (;;) {
    const lower = out.toLowerCase();
    let start = -1;
    let pos = 0;
    while (pos < lower.length) {
      const idx = lower.indexOf("<style", pos);
      if (idx < 0) break;
      const nextCh = lower[idx + 6];
      if (
        nextCh === ">" ||
        nextCh === " " ||
        nextCh === "\t" ||
        nextCh === "\n" ||
        nextCh === "\r" ||
        nextCh === "/"
      ) {
        start = idx;
        break;
      }
      pos = idx + 6;
    }
    if (start < 0) break;
    const closeTag = lower.indexOf("</style", start + 6);
    if (closeTag < 0) break;
    const closeEnd = out.indexOf(">", closeTag + 7);
    if (closeEnd < 0) break;
    let after = closeEnd + 1;
    while (after < out.length && /\s/.test(out[after])) {
      after += 1;
    }
    out = out.slice(0, start) + out.slice(after);
  }
  return out;
}

/** GitHub-compatible heading anchor slug (matches `tests/test_docs_links.py:slug`). */
export function githubSlug(heading) {
  const withoutLinks = String(heading).replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  const withoutTags = stripHtmlTags(withoutLinks).replace(/`/g, "");
  const withoutEmph = withoutTags
    .replace(/[*~]/g, "")
    .replace(/(?<!\w)_|_(?!\w)/g, "")
    .trim()
    .toLowerCase();
  return withoutEmph.replace(/[^\p{L}\p{N}_\-\s]/gu, "").replace(/ /g, "-");
}

function decodeHtmlEntities(text) {
  return String(text)
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function stripInlineMarkdown(text) {
  const withoutComments = stripHtmlComments(text, " ");
  const unwrapped = withoutComments
    .replace(/<(https?:\/\/[^>]+)>/gi, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1");
  return decodeHtmlEntities(stripHtmlTags(unwrapped).replace(/[*_~]/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function extractSummary(markdown) {
  const stripped = stripHtmlComments(markdown)
    .replace(/```[\s\S]*?```/g, "")
    .replace(/^#.*$/gm, "");
  for (const para of stripped.split(/\n\s*\n/)) {
    const clean = stripInlineMarkdown(para.replace(/^>\s?/gm, ""));
    if (clean.length >= 24 && !clean.startsWith("|")) {
      return clean.length > 180 ? `${clean.slice(0, 177).trimEnd()}...` : clean;
    }
  }
  return "TabletopCV documentation guide.";
}

function extractSearchText(markdown) {
  const withoutComments = stripHtmlComments(markdown, " ")
    .replace(/```mermaid[\s\S]*?```/g, " ")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/<(https?:\/\/[^>]+)>/gi, "$1")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  const plain = stripHtmlTags(withoutComments, " ")
    .replace(/[`*_~#|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > 4000 ? plain.slice(0, 4000) : plain;
}

/** Render Mermaid source to clean CSP-safe SVG with zero `<style>` tags or inline `style=` attributes. */
export function renderMermaidClean(renderMermaidSVG, source, diagramIndex) {
  let svg = renderMermaidSVG(source);
  if (typeof svg !== "string" || !svg.includes("<svg")) {
    throw new Error(`Mermaid diagram #${diagramIndex} failed to produce an <svg> element`);
  }
  // Remove embedded <style> blocks (external Google Fonts @import & CSS variables live in docs.css).
  svg = stripStyleElements(svg);
  // Remove inline style="..." attribute on root <svg> (and verify none remain anywhere).
  svg = svg.replace(/\sstyle="[^"]*"/gi, "");
  // Scope marker/element IDs per diagram so multi-diagram pages (e.g. hover-map) never collide.
  const prefix = `mmd-${diagramIndex}-`;
  const declaredIds = new Set();
  for (const match of svg.matchAll(/\sid="([^"]+)"/g)) {
    declaredIds.add(match[1]);
  }
  for (const id of declaredIds) {
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    svg = svg.replace(new RegExp(`\\bid="${escapedId}"`, "g"), `id="${prefix}${id}"`);
    svg = svg.replace(new RegExp(`url\\(#${escapedId}\\)`, "g"), `url(#${prefix}${id})`);
    svg = svg.replace(new RegExp(`href="#${escapedId}"`, "g"), `href="#${prefix}${id}"`);
  }
  // Expand viewBox with horizontal breathing room (at least 24px per side, and wider if any
  // left-aligned sequence note extends past the computed diagram width) to prevent edge clipping.
  const vbMatch = svg.match(/\bviewBox="(-?[\d.]+)\s+(-?[\d.]+)\s+([\d.]+)\s+([\d.]+)"/);
  if (vbMatch) {
    const vbX = Number(vbMatch[1]);
    const vbY = Number(vbMatch[2]);
    const vbW = Number(vbMatch[3]);
    const vbH = Number(vbMatch[4]);
    let maxRight = vbX + vbW;
    for (const m of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
      const attrs = m[1];
      const xMatch = attrs.match(/\bx="(-?[\d.]+)"/);
      if (!xMatch) continue;
      const x = Number(xMatch[1]);
      const fontSize = Number(attrs.match(/\bfont-size="([\d.]+)"/)?.[1] ?? 13);
      const anchor = attrs.match(/\btext-anchor="([^"]+)"/)?.[1] ?? "start";
      const lines = m[2]
        .split(/<\/tspan>/i)
        .map((chunk) => decodeHtmlEntities(stripHtmlTags(chunk)).trim())
        .filter(Boolean);
      const longest = lines.reduce((acc, s) => Math.max(acc, s.length), 0);
      const estW = longest * fontSize * 0.62;
      const right = anchor === "end" ? x : anchor === "middle" ? x + estW / 2 : x + estW;
      if (right > maxRight) maxRight = right;
    }
    const padX = 24;
    const newX = vbX - padX;
    const newW = Math.ceil(Math.max(vbW + padX * 2, maxRight - newX + padX));
    svg = svg.replace(vbMatch[0], `viewBox="${newX} ${vbY} ${newW} ${vbH}"`);
    svg = svg.replace(/\bwidth="[\d.]+"/, `width="${newW}"`);
  }

  svg = svg.replace("<svg ", `<svg class="mmd-svg" role="img" aria-label="Architecture diagram ${diagramIndex + 1}" `);

  if (/<style[\s>/]/i.test(svg) || /\sstyle=/i.test(svg)) {
    throw new Error(`Mermaid diagram #${diagramIndex} retained forbidden inline style or <style> tag`);
  }
  return svg;
}

function readToolkitVersion(repoRoot) {
  const pyproject = readFileSync(join(repoRoot, "pyproject.toml"), "utf-8");
  const m = pyproject.match(/^version = "([^"]+)"$/m);
  return m ? m[1] : "0.22.0";
}

function svgIcon(inner, viewBox = "0 0 24 24", extra = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"') {
  return `<svg viewBox="${viewBox}" ${extra} aria-hidden="true">${inner}</svg>`;
}

const BRAND_MARK_SVG = svgIcon(
  '<rect class="tcv-mark-tile" width="64" height="64" rx="14" fill="#14121B"/><path d="M22 12 48 17 43 53 14 46Z" fill="#C4B5FD" stroke="#C4B5FD" stroke-width="5" stroke-linejoin="round"/><g fill="#F7F4FA" stroke="#14121B" stroke-width="2.5"><circle cx="22" cy="12" r="5"/><circle cx="48" cy="17" r="5"/><circle cx="43" cy="53" r="5"/><circle cx="14" cy="46" r="5"/></g>',
  "0 0 64 64",
  "",
);
const MOON_SVG = svgIcon('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>');
const SUN_SVG = svgIcon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/>');
const COPY_SVG = `<svg class="icon-copy" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>`;
const CHECK_SVG = `<svg class="icon-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 13l4 4L19 7"/></svg>`;
const MENU_SVG = svgIcon('<path d="M4 6h16M4 12h16M4 18h16"/>');
const CLOSE_SVG = svgIcon('<path d="M6 6l12 12M18 6 6 18"/>');
const SEARCH_SVG = svgIcon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>');
const EXPAND_SVG = svgIcon('<path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/>');
const NEWTAB_SVG = svgIcon('<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>');
const ZOOM_IN_SVG = svgIcon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M11 8v6M8 11h6"/>');
const ZOOM_OUT_SVG = svgIcon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5M8 11h6"/>');

function rewriteHref(rawHref, { repoRoot, repoUrl, emittedSlugs, sourceSlug, recordedInternalLinks }) {
  const href = String(rawHref ?? "").trim();
  if (!href) return { href: "#", external: false };
  if (/^https?:\/\//i.test(href)) {
    return { href, external: true };
  }
  if (/^mailto:/i.test(href)) {
    return { href, external: false };
  }
  if (href.startsWith("/")) {
    return { href, external: false };
  }
  if (href.startsWith("#")) {
    const frag = decodeURIComponent(href.slice(1)).toLowerCase();
    recordedInternalLinks.push({ from: sourceSlug, targetSlug: sourceSlug, fragment: frag });
    return { href: `#${frag}`, external: false };
  }

  const hashAt = href.indexOf("#");
  const filePart = hashAt >= 0 ? href.slice(0, hashAt) : href;
  const fragment = hashAt >= 0 ? decodeURIComponent(href.slice(hashAt + 1)).toLowerCase() : "";
  const suffix = fragment ? `#${fragment}` : "";

  const normalized = posix.normalize(posix.join("docs", decodeURIComponent(filePart)));
  if (normalized.startsWith("docs/") && normalized.endsWith(".md") && !normalized.slice(5).includes("/")) {
    const slug = normalized.slice(5, -3);
    if (slug === "cws-reviewer-notes") {
      return { href: `${repoUrl}/blob/main/${normalized}${suffix}`, external: true };
    }
    if (emittedSlugs.has(slug)) {
      recordedInternalLinks.push({ from: sourceSlug, targetSlug: slug, fragment });
      return { href: `/docs/${slug}/${suffix}`, external: false };
    }
  }

  // Repository-relative non-docs links (e.g. ../AGENTS.md, ../playbooks/, ../LICENSE, ../extension/README.md).
  const repoRel = normalized.replace(/\/+$/, "");
  const fullOnDisk = resolve(repoRoot, repoRel);
  const isDir = filePart.endsWith("/") || (existsSync(fullOnDisk) && statSync(fullOnDisk).isDirectory());
  const kind = isDir ? "tree" : "blob";
  return { href: `${repoUrl}/${kind}/main/${repoRel}${suffix}`, external: true };
}

function renderSidebarNav(activeSlug) {
  const homeCurrent = activeSlug === null ? ' aria-current="page"' : "";
  const sectionsHtml = DOCS_NAV.map((section) => {
    const itemsHtml = section.items
      .map((item) => {
        const current = item.slug === activeSlug ? ' aria-current="page"' : "";
        return `<li><a href="/docs/${item.slug}/"${current}>${escapeHtml(item.title)}</a></li>`;
      })
      .join("\n            ");
    return `<div class="docs-nav-group">
          <p class="docs-nav-heading">${escapeHtml(section.label)}</p>
          <ul>
            ${itemsHtml}
          </ul>
        </div>`;
  }).join("\n        ");

  return `<nav class="docs-nav" aria-label="Documentation">
        <div class="docs-nav-home">
          <a href="/docs/"${homeCurrent}>Overview</a>
        </div>
        ${sectionsHtml}
      </nav>`;
}

/** Filter right-rail "On this page" TOC entries: dense specs show h2 sections only while search keeps all clauses. */
export function selectTocHeadings(headings) {
  const h2Count = headings.filter((h) => h.depth === 2).length;
  const h3Count = headings.filter((h) => h.depth === 3).length;
  if (h2Count >= 4 && (headings.length > 18 || h3Count > 12)) {
    return headings.filter((h) => h.depth === 2);
  }
  return headings;
}

function renderToc(headings) {
  const visible = selectTocHeadings(headings);
  if (visible.length === 0) return "";
  const items = visible
    .map(
      (h) =>
        `<li class="toc-l${h.depth}"><a href="#${escapeHtml(h.id)}" title="${escapeHtml(h.text)}">${escapeHtml(h.text)}</a></li>`,
    )
    .join("\n          ");
  return `<aside class="docs-toc" aria-label="On this page">
        <div class="docs-toc-inner">
          <p class="docs-toc-title">On this page</p>
          <ul>
            ${items}
          </ul>
        </div>
      </aside>`;
}

function renderPager(prev, next) {
  if (!prev && !next) return "";
  const prevHtml = prev
    ? `<a class="docs-pager-link docs-pager-prev" href="/docs/${prev.slug}/"><span class="docs-pager-dir">Previous</span><strong>${escapeHtml(prev.title)}</strong></a>`
    : `<span></span>`;
  const nextHtml = next
    ? `<a class="docs-pager-link docs-pager-next" href="/docs/${next.slug}/"><span class="docs-pager-dir">Next</span><strong>${escapeHtml(next.title)}</strong></a>`
    : `<span></span>`;
  return `<nav class="docs-pager" aria-label="Adjacent pages">
        ${prevHtml}
        ${nextHtml}
      </nav>`;
}

function renderDocsShell({
  pageTitle,
  metaDescription,
  canonicalPath,
  activeSlug,
  sectionLabel,
  bodyHtml,
  tocHeadings,
  prev,
  next,
  sourceFile,
  repoUrl,
  version,
}) {
  const fullTitle = activeSlug === null ? "Documentation | TabletopCV" : `${pageTitle} | TabletopCV Docs`;
  const canonicalUrl = `${SITE_ORIGIN}${canonicalPath}`;
  const sidebarNav = renderSidebarNav(activeSlug);
  const tocHtml = renderToc(tocHeadings);
  const pagerHtml = renderPager(prev, next);
  const editHtml = sourceFile
    ? `<p class="docs-edit"><a href="${escapeHtml(`${repoUrl}/blob/main/${sourceFile}`)}" target="_blank" rel="noopener noreferrer">View source (${escapeHtml(sourceFile)}) on GitHub</a></p>`
    : "";

  return `<!doctype html>
<!-- SPDX-License-Identifier: Apache-2.0 -->
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <script src="/theme-init.js"></script>
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeHtml(metaDescription)}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">
  <meta property="og:title" content="${escapeHtml(fullTitle)}">
  <meta property="og:description" content="${escapeHtml(metaDescription)}">
  <meta property="og:image" content="${SITE_ORIGIN}/og-image.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${escapeHtml(fullTitle)}">
  <meta name="twitter:description" content="${escapeHtml(metaDescription)}">
  <meta name="twitter:image" content="${SITE_ORIGIN}/og-image.png">
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/brand.css">
  <link rel="stylesheet" href="/site.css">
  <link rel="stylesheet" href="/docs.css">
</head>
<body class="docs-body">
  <a class="skip-link visually-hidden" href="#main">Skip to content</a>

  <header class="tcv-header">
    <div class="tcv-header-inner">
      <a class="tcv-brand" href="/" aria-label="TabletopCV home">
        ${BRAND_MARK_SVG}
        <span>tabletop<i class="tcv-node" aria-hidden="true"></i>cv</span>
      </a>
      <nav class="tcv-nav" aria-label="Primary">
        <a href="/demo/">Demo</a>
        <a href="/docs/" aria-current="page">Docs</a>
        <a href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub</a>
        <button type="button" class="tcv-theme-toggle" id="theme-toggle">
          <span class="theme-opt-dark">
            ${MOON_SVG}
            <span class="visually-hidden">Switch to dark theme</span>
          </span>
          <span class="theme-opt-light">
            ${SUN_SVG}
            <span class="visually-hidden">Switch to light theme</span>
          </span>
        </button>
      </nav>
    </div>
  </header>

  <div class="docs-mobile-bar">
    <button type="button" class="docs-drawer-trigger" id="docs-drawer-open" aria-controls="docs-drawer" aria-expanded="false">
      ${MENU_SVG}
      <span>Docs menu</span>
    </button>
    <span class="docs-mobile-crumb">${escapeHtml(sectionLabel || "Documentation")}</span>
  </div>

  <dialog class="docs-drawer" id="docs-drawer" aria-label="Documentation navigation">
    <div class="docs-drawer-sheet">
      <div class="docs-drawer-head">
        <strong>Documentation</strong>
        <button type="button" class="docs-drawer-close" id="docs-drawer-close" aria-label="Close documentation menu" autofocus>
          ${CLOSE_SVG}
        </button>
      </div>
      <div class="docs-drawer-body" id="docs-drawer-body"></div>
    </div>
  </dialog>

  <dialog class="docs-lightbox" id="docs-lightbox" closedby="any" aria-labelledby="docs-lightbox-title">
    <div class="docs-lightbox-shell">
      <header class="docs-lightbox-head">
        <h1 class="docs-lightbox-title" id="docs-lightbox-title">Diagram</h1>
        <div class="docs-lightbox-controls" role="toolbar" aria-label="Diagram zoom controls">
          <button type="button" class="docs-diagram-btn docs-diagram-btn--icon" id="docs-lightbox-zoom-out" aria-label="Zoom out">${ZOOM_OUT_SVG}</button>
          <span class="docs-lightbox-zoom-pill" id="docs-lightbox-zoom-pill" role="status" aria-live="polite">Fit</span>
          <button type="button" class="docs-diagram-btn docs-diagram-btn--icon" id="docs-lightbox-zoom-in" aria-label="Zoom in">${ZOOM_IN_SVG}</button>
          <button type="button" class="docs-diagram-btn" id="docs-lightbox-fit">Fit</button>
          <button type="button" class="docs-diagram-btn" id="docs-lightbox-newtab">${NEWTAB_SVG}<span>New tab</span></button>
          <button type="button" class="docs-diagram-btn docs-lightbox-close" id="docs-lightbox-close" aria-label="Close diagram viewer" autofocus>${CLOSE_SVG}<span>Close</span></button>
        </div>
      </header>
      <div class="docs-lightbox-stage" id="docs-lightbox-stage" data-zoom="fit" tabindex="0"></div>
    </div>
  </dialog>

  <div class="docs-shell">
    <aside class="docs-sidebar" id="docs-sidebar" aria-label="Documentation sidebar">
      <div class="docs-search" data-docs-search>
        <label class="visually-hidden" for="docs-search-input">Search documentation</label>
        <div class="docs-search-field">
          ${SEARCH_SVG}
          <input type="search" id="docs-search-input" placeholder="Search docs... (/)" autocomplete="off" spellcheck="false" aria-controls="docs-search-results" aria-expanded="false">
        </div>
        <span class="visually-hidden" id="docs-search-status" role="status"></span>
        <ul class="docs-search-results" id="docs-search-results" hidden></ul>
      </div>
      ${sidebarNav}
    </aside>

    <main id="main" class="docs-main">
      ${sectionLabel ? `<p class="docs-eyebrow"><a href="/docs/">Docs</a> <span aria-hidden="true">/</span> ${escapeHtml(sectionLabel)}</p>` : ""}
      <article class="docs-article">
        ${bodyHtml}
      </article>
      ${editHtml}
      ${pagerHtml}
    </main>

    ${tocHtml}
  </div>

  <footer class="site-footer">
    <div class="wrap footer-row">
      <nav class="footer-links" aria-label="Footer">
        <a href="/packs/">Build a game pack</a>
        <a href="/inspect/">Replay inspector</a>
        <a href="/docs/">Docs</a>
        <a href="${escapeHtml(repoUrl)}" target="_blank" rel="noopener noreferrer">GitHub</a>
        <a href="https://discord.gg/dsmmyU6RTG" target="_blank" rel="noopener noreferrer">Discord</a>
        <a href="https://pypi.org/project/tabletopcv/" target="_blank" rel="noopener noreferrer">PyPI (v${escapeHtml(version)})</a>
        <a href="https://www.npmjs.com/package/@tabletopcv/core" target="_blank" rel="noopener noreferrer">npm (@tabletopcv/core)</a>
        <a href="/privacy/">Privacy</a>
        <a href="/notices.txt">Third-party notices</a>
        <a href="mailto:support@tabletop.cv">support@tabletop.cv</a>
      </nav>
      <p class="footer-note">
        Apache-2.0 open source. Independent fan and developer toolkit; not endorsed by Riot Games,
        The Pokémon Company, Bandai, Konami, or Bushiroad.
      </p>
    </div>
  </footer>

  <script type="module" src="/site.js"></script>
  <script type="module" src="/docs.js"></script>
</body>
</html>
`;
}

function renderDocsIndexBody(summariesBySlug) {
  const quickCards = [
    {
      badge: "Start",
      title: "Start Here",
      slug: "start-here",
      blurb: "Pick your path from live browser demo to your own game, Game Packs, or training.",
    },
    {
      badge: "Pack v1",
      title: "Game Pack v1 Spec",
      slug: "pack-spec",
      blurb: "Build and verify portable tabletopcv-pack.json bundles with zero custom weights.",
    },
    {
      badge: "Architecture",
      title: "How It Works",
      slug: "how-it-works",
      blurb: "4-corner quad YOLOX, dual-output DINOv2-S spatial tokens, BoardGraph, and hover rules.",
    },
    {
      badge: "Extension",
      title: "Browser Extension",
      slug: "extension",
      blurb: "Load Game Packs into the TabletopCV extension or build a custom extension.",
    },
  ];

  const quickHtml = quickCards
    .map(
      (c) => `<article class="docs-card">
          <header class="docs-card-head">
            <span class="pack-badge">${escapeHtml(c.badge)}</span>
            <h3><a class="docs-card-link" href="/docs/${c.slug}/">${escapeHtml(c.title)}</a></h3>
          </header>
          <p>${escapeHtml(c.blurb)}</p>
        </article>`,
    )
    .join("\n        ");

  const sectionsHtml = DOCS_NAV.map((section) => {
    const itemsHtml = section.items
      .map((item) => {
        const desc = summariesBySlug.get(item.slug) ?? "";
        return `<li>
            <a href="/docs/${item.slug}/">${escapeHtml(item.title)}</a>
            <span>${escapeHtml(desc)}</span>
          </li>`;
      })
      .join("\n          ");
    return `<section class="docs-index-section" aria-labelledby="${escapeHtml(section.id)}">
        <h2 id="${escapeHtml(section.id)}">${escapeHtml(section.label)}</h2>
        <p class="docs-index-blurb">${escapeHtml(section.blurb)}</p>
        <ul class="docs-index-list">
          ${itemsHtml}
        </ul>
      </section>`;
  }).join("\n      ");

  return `<header class="docs-hero">
        <h1>TabletopCV <span class="lockon">Docs.<b aria-hidden="true"><i></i><i></i><i></i><i></i></b></span></h1>
        <p class="docs-lead">
          Guides, architecture diagrams, CLI reference, and Game Pack v1 specifications compiled
          directly from the open-source repository.
        </p>
      </header>

      <div class="docs-card-grid">
        ${quickHtml}
      </div>

      ${sectionsHtml}`;
}

/** Compile `docs/*.md` into `<outDir>/docs/` and `<outDir>/docs/search-index.json`. */
export async function buildDocs({ repoRoot, outDir, repoUrl = "https://github.com/ryangswe/tabletopcv", walkthroughMedia = null }) {
  const browserRoot = join(repoRoot, "browser");
  const docsSrcDir = join(repoRoot, "docs");
  const docsOutDir = join(outDir, "docs");
  mkdirSync(docsOutDir, { recursive: true });

  const { Marked } = await import(pathToFileURL(join(browserRoot, "node_modules", "marked", "lib", "marked.esm.js")).href);
  const { renderMermaidSVG } = await import(
    pathToFileURL(join(browserRoot, "node_modules", "beautiful-mermaid", "dist", "index.js")).href
  );

  // Verify DOCS_NAV matches every non-excluded docs/*.md file (single source of truth).
  const diskSlugs = new Set(
    readdirSync(docsSrcDir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => f.slice(0, -3)),
  );
  const flatNav = DOCS_NAV.flatMap((section) =>
    section.items.map((item) => ({ ...item, sectionLabel: section.label, sectionId: section.id })),
  );
  const navSlugs = new Set(flatNav.map((item) => item.slug));
  for (const slug of navSlugs) {
    if (!diskSlugs.has(slug)) {
      throw new Error(`site/docs-build.mjs: DOCS_NAV lists missing docs/${slug}.md`);
    }
  }
  const unlisted = [...diskSlugs].filter((s) => !navSlugs.has(s) && !EXCLUDED_SIDEBAR_SLUGS.has(s));
  if (unlisted.length > 0) {
    throw new Error(`site/docs-build.mjs: docs/*.md files missing from DOCS_NAV: ${unlisted.join(", ")}`);
  }

  // Emit all 30 sidebar pages plus unlisted `overview` (redirect stub linked from external video descriptions).
  const emittedSlugs = new Set([...navSlugs, ...(diskSlugs.has("overview") ? ["overview"] : [])]);
  const version = readToolkitVersion(repoRoot);

  const anchorsBySlug = new Map();
  const summariesBySlug = new Map();
  const recordedInternalLinks = [];
  const searchIndex = [];
  let mermaidCount = 0;

  const compileMarkdownPage = (slug, sectionLabel, navTitle, prev, next, includeInSearch) => {
    const relSource = `docs/${slug}.md`;
    const rawMd = readFileSync(join(repoRoot, relSource), "utf-8");
    const slugCounts = new Map();
    const pageAnchors = new Set();
    const tocHeadings = [];
    const headingDiagramCounts = new Map();
    let currentSectionHeading = "";
    let codeBlockIdx = 0;
    let diagramIdx = 0;

    const marked = new Marked({ gfm: true, breaks: false });
    const renderer = {
      heading({ tokens, depth, text }) {
        const renderedInline = this.parser.parseInline(tokens);
        const plain = stripInlineMarkdown(renderedInline);
        const base = githubSlug(text) || `section-${tocHeadings.length + 1}`;
        const seen = slugCounts.get(base) ?? 0;
        slugCounts.set(base, seen + 1);
        const id = seen === 0 ? base : `${base}-${seen}`;
        pageAnchors.add(id);
        if (depth === 2 || depth === 3) {
          tocHeadings.push({ depth, id, text: plain });
          currentSectionHeading = plain;
        }
        if (depth === 1) {
          return `<h1 id="${escapeHtml(id)}">${renderedInline}</h1>\n`;
        }
        return `<h${depth} id="${escapeHtml(id)}">${renderedInline}<a class="docs-anchor" href="#${escapeHtml(id)}" aria-label="Link to ${escapeHtml(plain)}">#</a></h${depth}>\n`;
      },

      code({ text, lang }) {
        const cleanLang = (lang || "").trim().split(/\s+/)[0].toLowerCase();
        if (cleanLang === "mermaid") {
          const cleanSvg = renderMermaidClean(renderMermaidSVG, text, diagramIdx);
          diagramIdx += 1;
          mermaidCount += 1;
          let diagramLabel = `Diagram ${diagramIdx}`;
          if (currentSectionHeading && currentSectionHeading.length <= 64) {
            const count = headingDiagramCounts.get(currentSectionHeading) ?? 0;
            headingDiagramCounts.set(currentSectionHeading, count + 1);
            diagramLabel = count === 0 ? currentSectionHeading : `${currentSectionHeading} (${count + 1})`;
          }
          return `<figure class="docs-mermaid" data-diagram-label="${escapeHtml(diagramLabel)}" role="group" aria-label="${escapeHtml(diagramLabel)}"><figcaption class="docs-mermaid-bar"><span class="docs-mermaid-label">${escapeHtml(diagramLabel)}</span><span class="docs-mermaid-actions"><button type="button" class="docs-diagram-btn" data-diagram-expand aria-label="Expand ${escapeHtml(diagramLabel)}">${EXPAND_SVG}<span>Expand</span></button><button type="button" class="docs-diagram-btn" data-diagram-newtab aria-label="Open ${escapeHtml(diagramLabel)} in new tab">${NEWTAB_SVG}<span>New tab</span></button></span></figcaption><div class="docs-mermaid-scroll" tabindex="0">${cleanSvg}</div></figure>\n`;
        }
        const id = `doc-code-${codeBlockIdx++}`;
        const langAttr = cleanLang ? ` class="language-${escapeHtml(cleanLang)}"` : "";
        return `<div class="code-block copyable"><span class="copy"><button type="button" class="copy-button" command="--copy" commandfor="${id}" aria-label="Copy code snippet">${COPY_SVG}${CHECK_SVG}</button><span class="copy-tip" role="status"></span></span><pre tabindex="0"><code id="${id}"${langAttr}>${escapeHtml(text)}</code></pre></div>\n`;
      },

      table(token) {
        const headerCells = token.header
          .map((cell, i) => {
            const align = token.align[i];
            const cls = align ? ` class="align-${align}"` : "";
            return `<th${cls}>${this.parser.parseInline(cell.tokens)}</th>`;
          })
          .join("");
        const bodyRows = token.rows
          .map((row) => {
            const cells = row
              .map((cell, i) => {
                const align = token.align[i];
                const cls = align ? ` class="align-${align}"` : "";
                return `<td${cls}>${this.parser.parseInline(cell.tokens)}</td>`;
              })
              .join("");
            return `<tr>${cells}</tr>`;
          })
          .join("\n");
        return `<div class="docs-table-wrap" tabindex="0" role="region" aria-label="Data table"><table><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>\n`;
      },

      link({ href, title, tokens }) {
        const text = this.parser.parseInline(tokens);
        const rewritten = rewriteHref(href, {
          repoRoot,
          repoUrl,
          emittedSlugs,
          sourceSlug: slug,
          recordedInternalLinks,
        });
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : "";
        const targetAttr = rewritten.external ? ' target="_blank" rel="noopener noreferrer"' : "";
        return `<a href="${escapeHtml(rewritten.href)}"${titleAttr}${targetAttr}>${text}</a>`;
      },

      html({ text }) {
        // Strip SPDX/HTML comments; allow only explicit `<a id="..."></a>` anchors used by docs/adapt-your-game.md.
        const trimmed = text.trim();
        if (/^<!--[\s\S]*-->$/.test(trimmed)) return "";
        const anchorOpen = /^<a\s+id="([a-z0-9-]+)"\s*>\s*(?:<\/a>)?$/i.exec(trimmed);
        if (anchorOpen) {
          const id = anchorOpen[1].toLowerCase();
          pageAnchors.add(id);
          return `<span class="docs-explicit-anchor" id="${escapeHtml(id)}"></span>`;
        }
        if (/^<\/a>$/i.test(trimmed)) return "";
        return escapeHtml(text);
      },
    };

    marked.use({ renderer });
    let bodyHtml = marked.parse(rawMd);
    if (slug === "start-here" && walkthroughMedia?.src) {
      const posterAttr = walkthroughMedia.poster ? ` poster="${escapeHtml(walkthroughMedia.poster)}"` : "";
      const walkthroughBlock = `<figure class="docs-walkthrough"><div class="tcv-video-shell"><video controls playsinline preload="metadata" width="1280" height="720"${posterAttr} src="${escapeHtml(walkthroughMedia.src)}"></video><button type="button" class="tcv-video-play" aria-label="Play 0:33 walkthrough video"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg></button></div><figcaption>0:33 walkthrough: from a card list and match video to live card hovers.</figcaption></figure>\n`;
      const h1End = bodyHtml.indexOf("</h1>");
      if (h1End >= 0) {
        bodyHtml = `${bodyHtml.slice(0, h1End + 5)}\n${walkthroughBlock}${bodyHtml.slice(h1End + 5)}`;
      } else {
        bodyHtml = `${walkthroughBlock}${bodyHtml}`;
      }
    }
    const summary = extractSummary(rawMd);
    const h1Match = rawMd.match(/^#\s+(.+)$/m);
    const pageHeading = h1Match ? stripInlineMarkdown(h1Match[1]) : navTitle;

    anchorsBySlug.set(slug, pageAnchors);
    summariesBySlug.set(slug, summary);

    const html = renderDocsShell({
      pageTitle: navTitle || pageHeading,
      metaDescription: summary,
      canonicalPath: `/docs/${slug}/`,
      activeSlug: navSlugs.has(slug) ? slug : null,
      sectionLabel,
      bodyHtml,
      tocHeadings,
      prev,
      next,
      sourceFile: relSource,
      repoUrl,
      version,
    });

    const pageDir = join(docsOutDir, slug);
    mkdirSync(pageDir, { recursive: true });
    writeFileSync(join(pageDir, "index.html"), html, "utf-8");

    if (includeInSearch) {
      searchIndex.push({
        slug,
        url: `/docs/${slug}/`,
        title: navTitle,
        heading: pageHeading,
        section: sectionLabel,
        summary,
        headings: tocHeadings.map((h) => ({ id: h.id, text: h.text })),
        text: extractSearchText(rawMd),
      });
    }
  };

  for (let i = 0; i < flatNav.length; i += 1) {
    const entry = flatNav[i];
    const prev = i > 0 ? flatNav[i - 1] : null;
    const next = i + 1 < flatNav.length ? flatNav[i + 1] : null;
    compileMarkdownPage(entry.slug, entry.sectionLabel, entry.title, prev, next, true);
  }
  if (diskSlugs.has("overview")) {
    compileMarkdownPage("overview", "Getting Started", "Overview", null, flatNav[0], false);
  }

  // Emit /docs/index.html overview landing page.
  const indexToc = DOCS_NAV.map((s) => ({ depth: 2, id: s.id, text: s.label }));
  const indexHtml = renderDocsShell({
    pageTitle: "Documentation",
    metaDescription:
      "Guides, architecture diagrams, CLI reference, and Game Pack v1 specifications for TabletopCV.",
    canonicalPath: "/docs/",
    activeSlug: null,
    sectionLabel: "",
    bodyHtml: renderDocsIndexBody(summariesBySlug),
    tocHeadings: indexToc,
    prev: null,
    next: flatNav[0],
    sourceFile: null,
    repoUrl,
    version,
  });
  writeFileSync(join(docsOutDir, "index.html"), indexHtml, "utf-8");

  // Emit /docs/search-index.json for instant client-side search.
  writeFileSync(join(docsOutDir, "search-index.json"), `${JSON.stringify(searchIndex)}\n`, "utf-8");

  // Verify zero dead internal /docs/<slug>/ links or fragment anchors across every generated page.
  const brokenLinks = [];
  for (const link of recordedInternalLinks) {
    const targetAnchors = anchorsBySlug.get(link.targetSlug);
    if (!targetAnchors) {
      brokenLinks.push(`${link.from} -> /docs/${link.targetSlug}/ (page not emitted)`);
      continue;
    }
    if (link.fragment && !targetAnchors.has(link.fragment)) {
      brokenLinks.push(`${link.from} -> /docs/${link.targetSlug}/#${link.fragment} (anchor not found)`);
    }
  }
  if (brokenLinks.length > 0) {
    throw new Error(`Broken internal docs links:\n  ${brokenLinks.join("\n  ")}`);
  }

  return {
    pages: [...emittedSlugs].sort(),
    sidebarCount: flatNav.length,
    searchIndexCount: searchIndex.length,
    mermaidCount,
    internalLinksChecked: recordedInternalLinks.length,
  };
}
