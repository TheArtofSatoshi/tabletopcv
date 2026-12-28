// SPDX-License-Identifier: Apache-2.0
// Tests for the https://tabletop.cv Cloudflare Worker (`site/worker/handler.ts`, `site/worker/index.ts`)
// and build (`site/build.mjs`): workerd default-only export guard, canonical 301 redirects,
// private /_chunks/* blocking, byte-identical streaming reassembly of >25 MiB ORT JSEP WASM,
// route-scoped CSP & security headers, brand palette & OG/font generation, --media injection,
// and landing page structural/copy guardrails.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, describe, expect, it } from "vitest";

import { CANONICAL_HOST, cspForPath, handleRequest, redirectTarget, type AssetsBinding, type WorkerExecutionContext } from "../../site/worker/handler.js";
import * as workerEntrypoint from "../../site/worker/index.js";
import {
  fetchVerifiedPackBytes,
  PACK_LIMITS,
  packOrigins,
  UNIVERSAL_MODEL_PROFILE,
  validatePackBankBytes,
  validatePackCatalog,
  validatePackManifest,
} from "../src/pack.js";

const browserRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = dirname(browserRoot);
const siteRoot = join(repoRoot, "site");
const publicDir = join(siteRoot, "public");

function makeMemoryAssets(files: Record<string, { body: Uint8Array | string; contentType: string }>): AssetsBinding {
  return {
    async fetch(input: Request | URL | string): Promise<Response> {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      let key = url.pathname;
      if (key.endsWith("/")) key += "index.html";
      const entry = files[key];
      if (!entry) return new Response("Not Found", { status: 404 });
      const body = typeof entry.body === "string" ? new TextEncoder().encode(entry.body) : entry.body;
      const bytes = new Uint8Array(body);
      return new Response(bytes, { status: 200, headers: { "Content-Type": entry.contentType } });
    },
  };
}

function makeCtx(): { ctx: WorkerExecutionContext; flush: () => Promise<void> } {
  const pending: Promise<unknown>[] = [];
  return {
    ctx: {
      waitUntil(promise: Promise<unknown>): void {
        pending.push(promise);
      },
    },
    async flush(): Promise<void> {
      await Promise.all(pending);
    },
  };
}

function writeSyntheticToy(toy: string): void {
  mkdirSync(join(toy, "release"), { recursive: true });
  mkdirSync(join(toy, "art"), { recursive: true });
  writeFileSync(join(toy, "art", "c1.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(toy, "table.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(toy, "table.webm"), Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  writeFileSync(join(toy, "release", "catalog.json"), JSON.stringify({ game: "toy", cards: [{ id: "T1", name: "One", art: "c1.png" }] }));
  writeFileSync(join(toy, "release", "detector.onnx"), "det");
  writeFileSync(join(toy, "release", "recognizer.onnx"), "rec");
  writeFileSync(join(toy, "release", "bank.json"), "{}");
  writeFileSync(join(toy, "release", "groups.json"), "{}");
  writeFileSync(
    join(toy, "release", "release.json"),
    JSON.stringify({
      detector: { path: "detector.onnx" },
      recognizer: { path: "recognizer.onnx" },
      bank: { path: "bank.json" },
      identity: { groups: { path: "groups.json" } },
      catalog: { path: "catalog.json" },
    }),
  );
}

describe("tabletop.cv Cloudflare Worker", () => {
  it("exports only the default ExportedHandler from site/worker/index.ts (workerd requirement)", () => {
    expect(Object.keys(workerEntrypoint)).toEqual(["default"]);
    expect(typeof workerEntrypoint.default.fetch).toBe("function");
  });

  it("301 redirects all alias hosts to https://tabletop.cv preserving path and query", async () => {
    const assets = makeMemoryAssets({});
    const { ctx } = makeCtx();
    for (const host of ["www.tabletop.cv", "tabletopcv.com", "www.tabletopcv.com"]) {
      const req = new Request(`https://${host}/demo/?game=toy#top`);
      expect(redirectTarget(new URL(req.url))).toBe(`https://${CANONICAL_HOST}/demo/?game=toy`);
      const res = await handleRequest(req, { ASSETS: assets }, ctx);
      expect(res.status).toBe(301);
      expect(res.headers.get("Location")).toBe(`https://${CANONICAL_HOST}/demo/?game=toy`);
    }
    for (const host of ["tabletop.cv", "localhost", "127.0.0.1"]) {
      expect(redirectTarget(new URL(`http://${host}/demo/`))).toBeNull();
    }
  });

  it("blocks direct requests to /_chunks/* with 404", async () => {
    const assets = makeMemoryAssets({
      "/_chunks/manifest.json": { body: "{}", contentType: "application/json" },
      "/_chunks/part0": { body: "secret", contentType: "application/octet-stream" },
    });
    const { ctx } = makeCtx();
    for (const path of ["/_chunks", "/_chunks/", "/_chunks/manifest.json", "/_chunks/part0"]) {
      const res = await handleRequest(new Request(`https://tabletop.cv${path}`), { ASSETS: assets }, ctx);
      expect(res.status, path).toBe(404);
    }
  });

  it("streams chunked >25 MiB WASM binaries byte-identically on GET and reports exact Content-Length on HEAD", async () => {
    const part0 = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
    const part1 = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x42]);
    const expected = new Uint8Array([...part0, ...part1]);
    const sha256 = createHash("sha256").update(expected).digest("hex");
    const manifest = {
      "/lib/ort-wasm-simd-threaded.jsep.wasm": {
        contentType: "application/wasm",
        totalBytes: expected.length,
        sha256,
        parts: ["/_chunks/jsep.part0", "/_chunks/jsep.part1"],
      },
      "/demo/lib/ort-wasm-simd-threaded.jsep.wasm": {
        contentType: "application/wasm",
        totalBytes: expected.length,
        sha256,
        parts: ["/_chunks/jsep.part0", "/_chunks/jsep.part1"],
      },
    };
    const assets = makeMemoryAssets({
      "/_chunks/manifest.json": { body: JSON.stringify(manifest), contentType: "application/json" },
      "/_chunks/jsep.part0": { body: part0, contentType: "application/octet-stream" },
      "/_chunks/jsep.part1": { body: part1, contentType: "application/octet-stream" },
    });

    for (const route of ["/lib/ort-wasm-simd-threaded.jsep.wasm", "/demo/lib/ort-wasm-simd-threaded.jsep.wasm"]) {
      const { ctx: headCtx } = makeCtx();
      const headRes = await handleRequest(new Request(`https://tabletop.cv${route}`, { method: "HEAD" }), { ASSETS: assets }, headCtx);
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("Content-Type")).toBe("application/wasm");
      expect(headRes.headers.get("Content-Length")).toBe(String(expected.length));
      expect(headRes.headers.get("Cache-Control")).toContain("immutable");

      const { ctx: getCtx, flush } = makeCtx();
      const getRes = await handleRequest(new Request(`https://tabletop.cv${route}`), { ASSETS: assets }, getCtx);
      expect(getRes.status).toBe(200);
      const got = new Uint8Array(await getRes.arrayBuffer());
      await flush();
      expect(got).toEqual(expected);
      expect(createHash("sha256").update(got).digest("hex")).toBe(sha256);
    }
  });

  it("applies strict route-scoped CSP (including font-src 'self') and security headers on /, /packs/, /privacy/, /demo/, and /inspect/, plus CORS * on /packs/toy/*", async () => {
    const assets = makeMemoryAssets({
      "/index.html": { body: "<!doctype html><html></html>", contentType: "text/html; charset=utf-8" },
      "/packs/index.html": { body: "<!doctype html><html></html>", contentType: "text/html; charset=utf-8" },
      "/packs/toy/tabletopcv-pack.json": { body: "{}", contentType: "application/json; charset=utf-8" },
      "/packs/toy/bank.bin": { body: new Uint8Array([1, 2, 3]), contentType: "application/octet-stream" },
      "/privacy/index.html": { body: "<!doctype html><html></html>", contentType: "text/html; charset=utf-8" },
      "/docs/index.html": { body: "<!doctype html><html></html>", contentType: "text/html; charset=utf-8" },
      "/docs/start-here/index.html": { body: "<!doctype html><html></html>", contentType: "text/html; charset=utf-8" },
      "/docs/search-index.json": { body: "[]", contentType: "application/json" },
      "/demo/index.html": { body: "<!doctype html><html></html>", contentType: "text/html; charset=utf-8" },
      "/inspect/index.html": { body: "<!doctype html><html></html>", contentType: "text/html; charset=utf-8" },
      "/fonts/inter-latin-wght-normal.woff2": { body: "woff", contentType: "font/woff2" },
      "/media/manifest.json": { body: "{}", contentType: "application/json" },
      "/media/reel-web.mp4": { body: "mp4", contentType: "video/mp4" },
    });
    const { ctx } = makeCtx();

    const rootRes = await handleRequest(new Request("https://tabletop.cv/"), { ASSETS: assets }, ctx);
    const rootCsp = rootRes.headers.get("Content-Security-Policy") ?? "";
    expect(rootCsp).toBe(cspForPath("/"));
    expect(rootCsp).not.toContain("'wasm-unsafe-eval'");
    expect(rootCsp).not.toContain("'unsafe-inline'");
    expect(rootCsp).not.toContain("'unsafe-eval'");
    expect(rootCsp).toContain("font-src 'self'");
    expect(rootCsp).toContain("frame-ancestors 'none'");
    expect(rootRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(rootRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(rootRes.headers.get("X-Frame-Options")).toBe("DENY");

    const packsRes = await handleRequest(new Request("https://tabletop.cv/packs/"), { ASSETS: assets }, ctx);
    expect(packsRes.headers.get("Content-Security-Policy")).toBe(rootCsp);
    expect(packsRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(packsRes.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const privacyRes = await handleRequest(new Request("https://tabletop.cv/privacy/"), { ASSETS: assets }, ctx);
    expect(privacyRes.headers.get("Content-Security-Policy")).toBe(rootCsp);
    expect(privacyRes.headers.get("X-Frame-Options")).toBe("DENY");
    expect(privacyRes.headers.get("Referrer-Policy")).toBe("no-referrer");

    const toyManifestRes = await handleRequest(new Request("https://tabletop.cv/packs/toy/tabletopcv-pack.json"), { ASSETS: assets }, ctx);
    expect(toyManifestRes.status).toBe(200);
    expect(toyManifestRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(toyManifestRes.headers.get("Access-Control-Allow-Methods")).toBe("GET, HEAD, OPTIONS");
    expect(toyManifestRes.headers.get("Cross-Origin-Resource-Policy")).toBe("cross-origin");
    expect(toyManifestRes.headers.get("Cache-Control")).toBe("public, max-age=300");

    const toyBankRes = await handleRequest(new Request("https://tabletop.cv/packs/toy/bank.bin"), { ASSETS: assets }, ctx);
    expect(toyBankRes.status).toBe(200);
    expect(toyBankRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(toyBankRes.headers.get("Cross-Origin-Resource-Policy")).toBe("cross-origin");
    expect(toyBankRes.headers.get("Cache-Control")).toBe("public, max-age=3600");

    const toyPreflight = await handleRequest(new Request("https://tabletop.cv/packs/toy/tabletopcv-pack.json", { method: "OPTIONS" }), { ASSETS: assets }, ctx);
    expect(toyPreflight.status).toBe(204);
    expect(toyPreflight.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(toyPreflight.headers.get("Access-Control-Allow-Methods")).toBe("GET, HEAD, OPTIONS");
    expect(toyPreflight.headers.get("Cross-Origin-Resource-Policy")).toBe("cross-origin");

    for (const docsRoute of ["/docs/", "/docs/start-here/"]) {
      const docsRes = await handleRequest(new Request(`https://tabletop.cv${docsRoute}`), { ASSETS: assets }, ctx);
      expect(docsRes.headers.get("Content-Security-Policy")).toBe(rootCsp);
      expect(docsRes.headers.get("X-Frame-Options")).toBe("DENY");
    }

    const searchIndexRes = await handleRequest(new Request("https://tabletop.cv/docs/search-index.json"), { ASSETS: assets }, ctx);
    expect(searchIndexRes.headers.get("Cache-Control")).toBe("public, max-age=300");

    const demoCsp = (await handleRequest(new Request("https://tabletop.cv/demo/"), { ASSETS: assets }, ctx)).headers.get("Content-Security-Policy") ?? "";
    expect(demoCsp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(demoCsp).toContain("worker-src 'self' blob:");
    expect(demoCsp).toContain("font-src 'self'");
    expect(demoCsp).toContain("https://huggingface.co/ryangdev/tabletopcv-demo-v020/");

    const inspectCsp = (await handleRequest(new Request("https://tabletop.cv/inspect/"), { ASSETS: assets }, ctx)).headers.get("Content-Security-Policy") ?? "";
    expect(inspectCsp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(inspectCsp).toContain("worker-src 'self' blob:");
    expect(inspectCsp).toContain("font-src 'self'");
    expect(inspectCsp).toContain("https://huggingface.co/");

    const fontRes = await handleRequest(new Request("https://tabletop.cv/fonts/inter-latin-wght-normal.woff2"), { ASSETS: assets }, ctx);
    expect(fontRes.headers.get("Cache-Control")).toContain("immutable");

    const mediaManifestRes = await handleRequest(new Request("https://tabletop.cv/media/manifest.json"), { ASSETS: assets }, ctx);
    expect(mediaManifestRes.headers.get("Cache-Control")).toBe("public, max-age=60");

    const mediaVideoRes = await handleRequest(new Request("https://tabletop.cv/media/reel-web.mp4"), { ASSETS: assets }, ctx);
    expect(mediaVideoRes.headers.get("Cache-Control")).toBe("public, max-age=86400");
  });
});

describe("tabletop.cv brand system, landing page & build guardrails", () => {
  const work = mkdtempSync(join(tmpdir(), "tabletopcv-site-test-"));
  afterAll(() => rmSync(work, { recursive: true, force: true }));

  it("enforces brand palette tokens, concise jargon-free copy, OG metadata, accessible tabs/copy-buttons, and zero inline styles/scripts", () => {
    const html = readFileSync(join(publicDir, "index.html"), "utf-8");
    expect(html).toContain(
      '<h1 id="hero-title">Open card vision for <span class="lockon">any TCG.<b aria-hidden="true"><i></i><i></i><i></i><i></i></b></span></h1>',
    );

    // Zero inline style/script attributes (keeps strict CSP clean), no spaced percent signs, and zero em dashes.
    expect(html).not.toMatch(/\sstyle="/i);
    expect(html).not.toMatch(/\sonclick="/i);
    expect(html).not.toMatch(/\d\s+%/);
    expect(html).not.toContain("—");
    expect(html).not.toContain("#documentation");
    expect(html).not.toContain('class="meta"');
    expect(html).toContain("Play 0:36 reel");
    expect(html).not.toContain("0:54");
    expect(html).not.toContain("0:35");

    // Zero banned AI-slop hype words, ML jargon, or retired lime green.
    const lower = html.toLowerCase();
    for (const banned of ["supercharge", "revolutionize", "seamless", "game-changer", "cvspat", "sutherland", "#c4f042", "#7c3aed"]) {
      expect(lower, `banned term ${banned}`).not.toContain(banned);
    }

    // Modern Web Guidance accessible tabs, dark-mode toggle & copy buttons + OG/Twitter metadata + required links.
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain('<script src="/theme-init.js"></script>');
    expect(html).toContain('id="theme-toggle"');
    expect(html).toContain('role="tablist"');
    expect(html).toContain('focusgroup="tablist nomemory"');
    expect(html).toContain('hidden="until-found"');
    expect(html).toContain('command="--copy"');
    expect(html).toContain('property="og:image" content="https://tabletop.cv/og-image.png"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    // Global 3-item primary navbar (Demo | Docs | GitHub) + theme toggle; /inspect/ & /packs/ live in footer & docs.
    const primaryNav = (doc: string) => doc.match(/<nav class="tcv-nav"[\s\S]*?<\/nav>/)?.[0] ?? "";
    for (const [label, doc] of [
      ["/", html],
    ] as const) {
      const nav = primaryNav(doc);
      expect(Array.from(nav.matchAll(/<a\b[^>]*>([^<]+)<\/a>/g), (m) => m[1]), `${label} nav`).toEqual([
        "Demo",
        "Docs",
        "GitHub",
      ]);
    }
    expect(html).toContain('id="gtab-riftbound" aria-selected="true"');
    expect(html).toContain('id="gtab-vanguard"');
    expect(html).toContain('href="/docs/measure/"');
    expect(html).toContain('id="tab-watch"');
    expect(html).toContain('id="tab-create"');
    expect(html).toContain('id="tab-build"');
    expect(html).not.toContain("Open replay inspector");
    expect(html).not.toContain("Extensions &amp; broadcast tools");
    expect(html).toContain('href="/demo/"');
    expect(html).toContain('href="/packs/"');
    expect(html).toContain('href="/docs/"');
    expect(html).toContain('href="/inspect/"');
    expect(html).toContain('href="/privacy/"');
    expect(html).toContain('href="/notices.txt"');
    const supportEmail = "support@tabletop.cv";
    expect(html).toContain(supportEmail);
    expect(html).not.toContain("hello@");
    expect(html).toContain('id="community-projects"');

    // /packs/ page shares the same Palette #1 Warm Paper + Dark Mode system, 3-item top nav,
    // builder-focused Pack v1 CLI commands ($WORK/tabletopcv-try), and Toy Game reference pack URL.
    const packsHtml = readFileSync(join(publicDir, "packs", "index.html"), "utf-8");
    expect(Array.from(primaryNav(packsHtml).matchAll(/<a\b[^>]*>([^<]+)<\/a>/g), (m) => m[1])).toEqual([
      "Demo",
      "Docs",
      "GitHub",
    ]);
    expect(packsHtml).not.toMatch(/\sstyle="/i);
    expect(packsHtml).not.toMatch(/\sonclick="/i);
    expect(packsHtml).not.toMatch(/\d\s+%/);
    expect(packsHtml).not.toContain("—");
    expect(packsHtml).not.toContain("#documentation");
    expect(packsHtml).not.toContain('class="meta"');
    expect(packsHtml).not.toContain("Starter packs &amp; founding maintainers");
    expect(packsHtml).not.toContain("Open in live demo");
    expect(packsHtml).not.toContain("cardvision-try");
    const packsLower = packsHtml.toLowerCase();
    for (const banned of ["supercharge", "revolutionize", "seamless", "game-changer", "cvspat", "sutherland", "#c4f042", "#7c3aed"]) {
      expect(packsLower, `/packs/ banned term ${banned}`).not.toContain(banned);
    }
    expect(packsHtml).toContain("<title>Build a game pack | TabletopCV</title>");
    expect(packsHtml).toContain('<meta name="color-scheme" content="light dark">');
    expect(packsHtml).toContain('<script src="/theme-init.js"></script>');
    expect(packsHtml).toContain('id="theme-toggle"');
    expect(packsHtml).toContain('href="/packs/" aria-current="page"');
    expect(packsHtml).toContain('href="/docs/"');
    expect(packsHtml).toContain("tabletopcv-pack.json");
    expect(packsHtml).toContain("tabletopcv pack build");
    expect(packsHtml).toContain("$WORK/tabletopcv-try");
    expect(packsHtml).toContain("tabletopcv pack verify");
    expect(packsHtml).toContain("https://tabletop.cv/packs/toy/tabletopcv-pack.json");
    expect(packsHtml).toContain('commandfor="pack-url-toy"');
    expect(packsHtml).toContain("Chrome\n          Web Store review");
    expect(packsHtml).toContain('href="/privacy/"');
    expect(packsHtml).toContain(supportEmail);
    expect(packsHtml).toContain('command="--copy"');

    // /privacy/ page shares the same Palette #1 Warm Paper + Dark Mode system, 3-item top nav,
    // strict CSP hygiene, honest website + extension disclosures, and contact links.
    const privacyHtml = readFileSync(join(publicDir, "privacy", "index.html"), "utf-8");
    expect(Array.from(primaryNav(privacyHtml).matchAll(/<a\b[^>]*>([^<]+)<\/a>/g), (m) => m[1])).toEqual([
      "Demo",
      "Docs",
      "GitHub",
    ]);
    expect(privacyHtml).not.toMatch(/\sstyle="/i);
    expect(privacyHtml).not.toMatch(/\sonclick="/i);
    expect(privacyHtml).not.toMatch(/\d\s+%/);
    expect(privacyHtml).not.toContain("—");
    const privacyLower = privacyHtml.toLowerCase();
    for (const banned of ["supercharge", "revolutionize", "seamless", "game-changer", "cvspat", "sutherland", "#c4f042", "#7c3aed"]) {
      expect(privacyLower, `/privacy/ banned term ${banned}`).not.toContain(banned);
    }
    expect(privacyHtml).toContain('<meta name="color-scheme" content="light dark">');
    expect(privacyHtml).toContain('<script src="/theme-init.js"></script>');
    expect(privacyHtml).toContain('id="theme-toggle"');
    expect(privacyHtml).toContain("color-scheme");
    expect(privacyHtml).toContain("localStorage");
    expect(privacyHtml).toContain("namesOnly");
    expect(privacyHtml).toContain("Consent Card");
    expect(privacyHtml).toContain("IndexedDB");
    expect(privacyHtml).toContain(supportEmail);
    expect(privacyHtml).toContain('href="/privacy/" aria-current="page"');

    // Every external https:// anchor opens in a new tab with noopener noreferrer; internal and mailto links stay in the same tab.
    for (const [label, doc] of [
      ["/", html],
      ["/packs/", packsHtml],
      ["/privacy/", privacyHtml],
    ] as const) {
      const anchors = Array.from(doc.matchAll(/<a\s+[^>]*>/g), (m) => m[0]);
      const external = anchors.filter((tag) => /href="https:\/\//.test(tag));
      expect(external.length, `${label} external links`).toBeGreaterThan(0);
      for (const tag of external) {
        expect(tag, `${label} external anchor missing target=_blank: ${tag}`).toContain('target="_blank"');
        expect(tag, `${label} external anchor missing noopener noreferrer: ${tag}`).toContain('rel="noopener noreferrer"');
      }
      for (const tag of anchors.filter((t) => !/href="https:\/\//.test(t))) {
        expect(tag, `${label} same-site/mailto anchor should not open a new tab: ${tag}`).not.toContain('target="_blank"');
      }
    }

    // Top-layer SVG tag group, external target on community showcase links, and clean tablist border removal.
    const siteJs = readFileSync(join(publicDir, "site.js"), "utf-8");
    expect(siteJs).toContain('class: "stage-tags"');
    expect(siteJs).toContain("dynamicGroup.append(tagsLayer)");
    expect(siteJs).toContain('link.target = "_blank"');
    expect(siteJs).not.toContain("0:54");

    const siteCss = readFileSync(join(publicDir, "site.css"), "utf-8");
    const tablistBlock = siteCss.match(/\.tablist\s*\{[^}]*\}/)?.[0] ?? "";
    expect(tablistBlock).not.toContain("border-bottom");
  });

  it("matches live Cloudflare Worker configuration in site/wrangler.jsonc", () => {
    const raw = readFileSync(join(siteRoot, "wrangler.jsonc"), "utf-8").replace(/^\s*\/\/.*$/gm, "");
    const cfg = JSON.parse(raw) as {
      name: string;
      workers_dev: boolean;
      observability: { enabled: boolean; traces: { enabled: boolean } };
      routes: Array<{ pattern: string; custom_domain: boolean }>;
      assets: { directory: string; binding: string; run_worker_first: boolean };
    };
    expect(cfg.name).toBe("tabletop-cv");
    expect(cfg.workers_dev).toBe(false);
    expect(cfg.observability).toEqual({ enabled: true, traces: { enabled: true } });
    expect(cfg.routes.map((r) => r.pattern)).toEqual([
      "tabletop.cv",
      "www.tabletop.cv",
      "tabletopcv.com",
      "www.tabletopcv.com",
    ]);
    expect(cfg.routes.every((r) => r.custom_domain === true)).toBe(true);
    expect(cfg.assets).toEqual({ directory: "./dist", binding: "ASSETS", run_worker_first: true });
  });

  it("builds site/dist with fonts, 1200x630 og-image.png, One Piece first on /demo/, and byte-identical chunked JSEP WASM", async () => {
    const toy = join(work, "toy");
    writeSyntheticToy(toy);
    const out = join(work, "dist");

    // @ts-expect-error: plain .mjs build script without declarations
    const { buildSite, CLOUDFLARE_MAX_ASSET_BYTES } = await import("../../site/build.mjs");
    const built = (await buildSite({ toy, out })) as {
      files: Array<{ rel: string; bytes: number; full: string }>;
      chunkManifest: Record<string, { totalBytes: number; sha256: string; parts: string[] }>;
      docs: {
        pages: string[];
        sidebarCount: number;
        searchIndexCount: number;
        mermaidCount: number;
        internalLinksChecked: number;
      };
    };

    expect(built.files.every((f) => f.bytes < CLOUDFLARE_MAX_ASSET_BYTES)).toBe(true);
    expect(existsSync(join(out, "index.html"))).toBe(true);
    expect(existsSync(join(out, "packs", "index.html"))).toBe(true);
    expect(existsSync(join(out, "packs", "toy", "tabletopcv-pack.json"))).toBe(true);
    expect(existsSync(join(out, "packs", "toy", "catalog.json"))).toBe(true);
    expect(existsSync(join(out, "packs", "toy", "bank.bin"))).toBe(true);
    expect(existsSync(join(out, "privacy", "index.html"))).toBe(true);
    expect(existsSync(join(out, "docs", "index.html"))).toBe(true);
    expect(existsSync(join(out, "docs", "search-index.json"))).toBe(true);
    expect(existsSync(join(out, "docs.css"))).toBe(true);
    expect(existsSync(join(out, "docs.js"))).toBe(true);
    expect(existsSync(join(out, "brand.css"))).toBe(true);
    expect(existsSync(join(out, "theme-init.js"))).toBe(true);
    expect(existsSync(join(out, "demo", "index.html"))).toBe(true);
    expect(existsSync(join(out, "inspect", "index.html"))).toBe(true);
    expect(existsSync(join(out, "notices.txt"))).toBe(true);
    expect(existsSync(join(out, "favicon.svg"))).toBe(true);
    expect(existsSync(join(out, "og-image.png"))).toBe(true);
    expect(existsSync(join(out, "fonts", "bricolage-grotesque-latin-opsz-normal.woff2"))).toBe(true);
    expect(existsSync(join(out, "fonts", "inter-latin-wght-normal.woff2"))).toBe(true);
    expect(existsSync(join(out, "fonts", "martian-mono-latin-wght-normal.woff2"))).toBe(true);

    // Verify generated og-image.png is a valid 1200x630 PNG (IHDR header check).
    const ogBytes = readFileSync(join(out, "og-image.png"));
    expect(ogBytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(ogBytes.readUInt32BE(16)).toBe(1200);
    expect(ogBytes.readUInt32BE(20)).toBe(630);

    // Verify SIL OFL font licenses are appended into notices.txt.
    const noticesText = readFileSync(join(out, "notices.txt"), "utf-8");
    expect(noticesText).toContain("Bricolage Grotesque");
    expect(noticesText).toContain("Inter");
    expect(noticesText).toContain("Martian Mono");
    expect(noticesText).toContain("SIL OPEN FONT LICENSE");

    // Verify /demo/ offers v0.20.0 Riftbound, One Piece, and Yu-Gi-Oh! + local pack loader (no Toy practice radio),
    // shares the adaptive 3-item brand header + light/dark toggle, and supports both videos and images.
    const demoHtml = readFileSync(join(out, "demo", "index.html"), "utf-8");
    const gamesMatch = demoHtml.match(/<meta name="cardvision-games" content="([^"]+)">/);
    expect(gamesMatch).toBeTruthy();
    const gamesList = JSON.parse(
      gamesMatch![1]!.replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&"),
    ) as Array<{ id: string; label: string; spatial?: string }>;
    expect(gamesList.map((g) => g.id)).toEqual(["riftbound", "one-piece", "yugioh", "local"]);
    expect(gamesList[0]!.label).toBe("RiftSight (Riftbound)");
    expect(gamesList[1]!.label).toBe("Kenbunshoku (One Piece Card Game)");
    expect(gamesList[2]!.label).toBe("DuelSight (Yu-Gi-Oh!)");
    expect(gamesList[0]!.spatial).toContain("riftbound-spatial.json");
    expect(gamesList[1]!.spatial).toContain("onepiece-spatial.json");
    expect(gamesList[2]!.spatial).toContain("yugioh-spatial.json");
    expect(demoHtml).toContain('<meta name="color-scheme" content="light dark">');
    expect(demoHtml).toContain('src="/theme-init.js"');
    expect(demoHtml).toContain('src="/theme-toggle.js"');
    expect(demoHtml).toContain('id="theme-toggle"');
    expect(demoHtml).toContain('id="demo-game-tabs"');
    expect(demoHtml).toContain("Use your own video or image");
    expect(demoHtml).toContain("Bushiroad");
    expect(demoHtml).toContain("<title>Live demo | TabletopCV</title>");
    expect(demoHtml).toContain('href="/demo-hosted.css"');
    expect(demoHtml).toContain('id="demo-rail"');
    expect(demoHtml).toContain("Load another game...");
    expect(demoHtml).toContain("Using a different TCG?");
    expect(demoHtml).not.toContain("Toy game (practice)");
    expect(demoHtml).toContain('href="/docs/"');
    expect(demoHtml).toContain("font-src 'self'");
    expect(demoHtml).not.toContain("#documentation");
    expect(demoHtml).toContain('target="_blank" rel="noopener noreferrer">GitHub</a>');
    const demoNav = demoHtml.match(/<nav class="tcv-nav"[\s\S]*?<\/nav>/)?.[0] ?? "";
    expect(Array.from(demoNav.matchAll(/<a\b[^>]*>([^<]+)<\/a>/g), (m) => m[1])).toEqual(["Demo", "Docs", "GitHub"]);

    const inspectHtml = readFileSync(join(out, "inspect", "index.html"), "utf-8");
    expect(inspectHtml).toContain("<title>Vision Debug Inspector | TabletopCV</title>");
    expect(inspectHtml).toContain('<meta name="color-scheme" content="light dark">');
    expect(inspectHtml).toContain('id="theme-toggle"');
    expect(inspectHtml).toContain('src="/theme-toggle.js"');
    expect(inspectHtml).toContain('href="/docs/"');
    expect(inspectHtml).toContain("Runs 100% in your browser. Nothing is uploaded.");
    expect(inspectHtml).toContain("/inspect/games/toy/release/release.json");
    expect(existsSync(join(out, "inspect", "games", "toy", "release", "release.json"))).toBe(true);
    expect(inspectHtml).not.toContain("#documentation");
    expect(inspectHtml).toContain('target="_blank" rel="noopener noreferrer">GitHub</a>');
    const inspectNav = inspectHtml.match(/<nav class="tcv-nav"[\s\S]*?<\/nav>/)?.[0] ?? "";
    expect(Array.from(inspectNav.matchAll(/<a\b[^>]*>([^<]+)<\/a>/g), (m) => m[1])).toEqual(["Demo", "Docs", "GitHub"]);

    // Verify every top-level footer credits Bushiroad alongside Riot Games, Pokemon, Bandai, and Konami.
    for (const rel of ["index.html", "packs/index.html", "privacy/index.html", "docs/index.html", "demo/index.html"]) {
      expect(readFileSync(join(out, rel), "utf-8"), `${rel} footer must credit Bushiroad`).toContain("Bushiroad");
    }

    const docsOverviewHtml = readFileSync(join(out, "docs", "index.html"), "utf-8");
    expect(docsOverviewHtml).not.toContain("Chrome Mode A");
    const docsNav = docsOverviewHtml.match(/<nav class="tcv-nav"[\s\S]*?<\/nav>/)?.[0] ?? "";
    expect(Array.from(docsNav.matchAll(/<a\b[^>]*>([^<]+)<\/a>/g), (m) => m[1])).toEqual(["Demo", "Docs", "GitHub"]);

    // Verify native /docs/ compilation: 30 curated sidebar pages, valid search index, internal link
    // verification, zero internal cws-reviewer-notes exposure, and all 17 Mermaid diagrams rendered
    // to CSP-pure inline SVG with zero <style> tags, zero inline style= attrs, and zero duplicate IDs.
    expect(built.docs.sidebarCount).toBe(31);
    expect(built.docs.searchIndexCount).toBe(31);
    expect(built.docs.mermaidCount).toBe(17);
    expect(built.docs.internalLinksChecked).toBeGreaterThan(100);
    expect(existsSync(join(out, "docs", "cws-reviewer-notes", "index.html"))).toBe(false);

    const searchIndex = JSON.parse(readFileSync(join(out, "docs", "search-index.json"), "utf-8")) as Array<{
      slug: string;
      url: string;
      title: string;
      section: string;
      summary: string;
      headings: Array<{ id: string; text: string }>;
      text: string;
    }>;
    expect(searchIndex.length).toBe(31);
    expect(searchIndex.some((e) => e.slug === "palworld" && e.url === "/docs/palworld/")).toBe(true);
    expect(searchIndex.some((e) => e.slug === "cws-reviewer-notes" || e.slug === "overview")).toBe(false);
    expect(searchIndex.some((e) => e.slug === "pack-spec" && e.url === "/docs/pack-spec/")).toBe(true);
    expect(searchIndex.every((e) => e.title.length > 0 && e.section.length > 0 && e.text.length > 20)).toBe(true);
    // Angle-bracket autolinks (<https://...>) must remain visible in summaries & search text (never stripped as HTML tags).
    const refEntry = searchIndex.find((e) => e.slug === "reference");
    expect(refEntry?.summary).toContain("https://tabletop.cv/docs/");
    expect(refEntry?.summary).toContain("https://tabletop.cv/packs/");
    expect(refEntry?.summary).not.toContain("at  and");

    const howItWorksHtml = readFileSync(join(out, "docs", "how-it-works", "index.html"), "utf-8");
    expect(howItWorksHtml).toContain("Accept rule:");
    expect(howItWorksHtml).not.toContain(">ACC<");
    expect(howItWorksHtml).toContain("data-diagram-expand");
    expect(howItWorksHtml).toContain("data-diagram-newtab");
    const startHereHtml = readFileSync(join(out, "docs", "start-here", "index.html"), "utf-8");
    expect(startHereHtml).not.toContain(">M1<");
    expect(startHereHtml).not.toContain(">F<");

    // Dense specs filter ON THIS PAGE TOC to h2 sections only while keeping all h2+h3 clauses in search-index.json.
    const hoverSpecSearch = searchIndex.find((e) => e.slug === "hover-spec");
    expect(hoverSpecSearch?.headings.length).toBeGreaterThan(70);
    expect(hoverSpecSearch?.headings.some((h) => h.text.includes("S-B3"))).toBe(true);
    const hoverSpecHtml = readFileSync(join(out, "docs", "hover-spec", "index.html"), "utf-8");
    const hoverSpecToc = hoverSpecHtml.match(/<aside class="docs-toc"[\s\S]*?<\/aside>/)?.[0] ?? "";
    expect(hoverSpecToc.match(/class="toc-l2"/g)?.length).toBe(10);
    expect(hoverSpecToc).not.toContain('class="toc-l3"');
    expect(hoverSpecToc).toContain('title="');

    const extSessionHtml = readFileSync(join(out, "docs", "extension-session", "index.html"), "utf-8");
    const extSessionToc = extSessionHtml.match(/<aside class="docs-toc"[\s\S]*?<\/aside>/)?.[0] ?? "";
    expect(extSessionToc.match(/class="toc-l2"/g)?.length).toBe(14);
    expect(extSessionToc).not.toContain('class="toc-l3"');

    const hoverMapHtml = readFileSync(join(out, "docs", "hover-map", "index.html"), "utf-8");
    const hoverMapToc = hoverMapHtml.match(/<aside class="docs-toc"[\s\S]*?<\/aside>/)?.[0] ?? "";
    expect(hoverMapToc).toContain('class="toc-l3"');
    const methodHtml = readFileSync(join(out, "docs", "method", "index.html"), "utf-8");
    const methodToc = methodHtml.match(/<aside class="docs-toc"[\s\S]*?<\/aside>/)?.[0] ?? "";
    expect(methodToc).toContain('class="toc-l3"');

    // Verify CSP-pure lightbox styling, scrollbar styling, and zero el.style.* mutations in docs.js.
    const docsCssText = readFileSync(join(publicDir, "docs.css"), "utf-8");
    expect(docsCssText).toContain("dialog:modal");
    expect(docsCssText).toContain("overscroll-behavior: contain");
    expect(docsCssText).toContain(".docs-lightbox[open]");
    expect(docsCssText).toContain("scrollbar-color: var(--scrollbar-thumb) var(--scrollbar-track)");
    expect(docsCssText).toContain("@supports not (scrollbar-color: auto)");
    const docsJsText = readFileSync(join(publicDir, "docs.js"), "utf-8");
    expect(docsJsText).not.toMatch(/\.style\./);
    expect(docsJsText).toContain('closedBy" in HTMLDialogElement.prototype');

    const docsHtmlFiles = built.files.filter((f) => f.rel.startsWith("docs/") && f.rel.endsWith(".html"));
    expect(docsHtmlFiles.length).toBe(33); // /docs/index.html + 31 sidebar pages + unlisted /docs/overview/
    let totalRenderedMermaid = 0;
    for (const file of docsHtmlFiles) {
      const docHtml = readFileSync(file.full, "utf-8");
      expect(docHtml, `${file.rel} must not contain <style>`).not.toMatch(/<style[\s>]/i);
      expect(docHtml, `${file.rel} must not contain inline style=`).not.toMatch(/\sstyle="/i);
      expect(docHtml, `${file.rel} must not contain onclick=`).not.toMatch(/\sonclick="/i);
      expect(docHtml, `${file.rel} must not fetch Google Fonts`).not.toContain("fonts.googleapis.com");
      expect(docHtml, `${file.rel} must not leave raw mermaid blocks`).not.toContain("language-mermaid");
      const title = docHtml.match(/<title>(.*?)<\/title>/)?.[1] ?? "";
      expect(title, `${file.rel} title must not contain em dash`).not.toContain("—");
      expect(docHtml, `${file.rel} header must highlight /docs/`).toContain('<a href="/docs/" aria-current="page">Docs</a>');
      expect(docHtml, `${file.rel} footer must link /privacy/`).toContain('<a href="/privacy/">Privacy</a>');
      expect(docHtml, `${file.rel} must include native modal lightbox dialog`).toContain(
        '<dialog class="docs-lightbox" id="docs-lightbox" closedby="any" aria-labelledby="docs-lightbox-title">',
      );
      expect(docHtml, `${file.rel} modal dialog must not set redundant role/aria-modal`).not.toContain('role="dialog"');
      expect(docHtml, `${file.rel} modal dialog must not set redundant aria-modal`).not.toContain("aria-modal");
      const mmdMatches = docHtml.match(/class="mmd-svg"/g) ?? [];
      totalRenderedMermaid += mmdMatches.length;
      if (mmdMatches.length > 0) {
        expect(docHtml, `${file.rel} Mermaid viewBox must include horizontal breathing room`).toContain('viewBox="-24 ');
        expect(docHtml.match(/data-diagram-expand/g)?.length, `${file.rel} expand button per diagram`).toBe(mmdMatches.length);
        expect(docHtml.match(/data-diagram-newtab/g)?.length, `${file.rel} newtab button per diagram`).toBe(mmdMatches.length);
      }

      const ids = Array.from(docHtml.matchAll(/\sid="([^"]+)"/g), (m) => m[1]!);
      expect(new Set(ids).size, `${file.rel} has duplicate HTML IDs`).toBe(ids.length);
    }
    expect(totalRenderedMermaid).toBe(17);

    // Verify chunked JSEP WASM reassembles byte-for-byte identically to onnxruntime-web's real file.
    const ortDist = dirname(createRequire(join(browserRoot, "package.json")).resolve("onnxruntime-web"));
    const realJsep = readFileSync(join(ortDist, "ort-wasm-simd-threaded.jsep.wasm"));
    const realSha = createHash("sha256").update(realJsep).digest("hex");
    const entry = built.chunkManifest["/lib/ort-wasm-simd-threaded.jsep.wasm"];
    expect(entry).toBeDefined();
    expect(entry!.totalBytes).toBe(realJsep.length);
    expect(entry!.sha256).toBe(realSha);

    const reassembled = Buffer.concat(entry!.parts.map((p) => readFileSync(join(out, p.slice(1)))));
    expect(reassembled.length).toBe(realJsep.length);
    expect(createHash("sha256").update(reassembled).digest("hex")).toBe(realSha);

    // Verify generated /packs/toy/ passes @tabletopcv/core Pack v1 validators end-to-end,
    // including Worker CORS `*`, byte caps, SHA-256, binary bank header, and catalog parity.
    const packManifestBytes = readFileSync(join(out, "packs", "toy", "tabletopcv-pack.json"));
    const packCatalogBytes = readFileSync(join(out, "packs", "toy", "catalog.json"));
    const packBankBytes = readFileSync(join(out, "packs", "toy", "bank.bin"));
    const packAssets = makeMemoryAssets({
      "/packs/toy/tabletopcv-pack.json": { body: packManifestBytes, contentType: "application/json; charset=utf-8" },
      "/packs/toy/catalog.json": { body: packCatalogBytes, contentType: "application/json; charset=utf-8" },
      "/packs/toy/bank.bin": { body: packBankBytes, contentType: "application/octet-stream" },
    });
    const { ctx: packCtx } = makeCtx();
    const workerFetch: typeof fetch = async (input, init) => {
      const reqUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      return handleRequest(new Request(reqUrl, init), { ASSETS: packAssets }, packCtx);
    };

    const fetchedManifest = await fetchVerifiedPackBytes(
      "https://tabletop.cv/packs/toy/tabletopcv-pack.json",
      "manifest",
      { maxBytes: PACK_LIMITS.manifestBytes, requireCorsWildcard: true, fetchFn: workerFetch },
    );
    expect(fetchedManifest.ok).toBe(true);
    if (!fetchedManifest.ok) throw new Error(fetchedManifest.issue.message);

    const parsedManifest = JSON.parse(new TextDecoder("utf-8").decode(fetchedManifest.bytes));
    const manifestVal = validatePackManifest(parsedManifest, {
      expectedMode: "remote",
      modelProfile: UNIVERSAL_MODEL_PROFILE,
      allowOptInArt: false,
    });
    expect(manifestVal.ok, JSON.stringify(manifestVal.issues)).toBe(true);
    expect(manifestVal.manifest?.packId).toBe("toy-game");
    expect(packOrigins(manifestVal.manifest!)).toEqual(["https://tabletop.cv"]);

    const catRef = manifestVal.manifest!.catalog;
    const bankRef = manifestVal.manifest!.banks[0]!;
    expect(bankRef.dim).toBe(256);
    const fetchedCat = await fetchVerifiedPackBytes(catRef.url!, "catalog", {
      maxBytes: PACK_LIMITS.catalogBytes,
      expectedBytes: catRef.bytes,
      expectedSha256: catRef.sha256,
      requireCorsWildcard: true,
      fetchFn: workerFetch,
    });
    expect(fetchedCat.ok).toBe(true);
    if (!fetchedCat.ok) throw new Error(fetchedCat.issue.message);
    const catCheck = await validatePackCatalog(fetchedCat.bytes, catRef);
    expect(catCheck.issues).toEqual([]);
    const toyCatalogCards = (JSON.parse(readFileSync(join(toy, "release", "catalog.json"), "utf-8")) as { cards: Array<{ id: string }> }).cards;
    expect(catCheck.cardIds).toEqual(toyCatalogCards.map((c) => c.id));

    const fetchedBank = await fetchVerifiedPackBytes(bankRef.url!, "bank", {
      maxBytes: PACK_LIMITS.bankBytes,
      expectedBytes: bankRef.bytes,
      expectedSha256: bankRef.sha256,
      requireCorsWildcard: true,
      fetchFn: workerFetch,
    });
    expect(fetchedBank.ok).toBe(true);
    if (!fetchedBank.ok) throw new Error(fetchedBank.issue.message);
    const bankIssues = await validatePackBankBytes(fetchedBank.bytes, bankRef, {
      catalogCardIds: catCheck.cardIds!,
    });
    expect(bankIssues).toEqual([]);
  }, 30_000);

  it("injects deploy-time real match stills, card thumbs, and reel via --media without committing binaries", async () => {
    const toy = join(work, "toy-media");
    const mediaDir = join(work, "media-in");
    const out = join(work, "dist-media");
    writeSyntheticToy(toy);

    const fiveGames = [
      { id: "riftbound", label: "Riftbound", cardId: "OGN-251", name: "Jinx, Loose Cannon" },
      { id: "onepiece", label: "One Piece", cardId: "OP01-025", name: "Roronoa Zoro" },
      { id: "yugioh", label: "Yu-Gi-Oh!", cardId: "LOB-005", name: "Dark Magician" },
      { id: "pokemon", label: "Pokémon", cardId: "PAL-063", name: "Pikachu ex" },
      { id: "vanguard", label: "Vanguard", cardId: "DZ-BT01-001", name: "Varga Dragres" },
    ];
    for (const g of fiveGames) {
      mkdirSync(join(mediaDir, "games", g.id, "thumbs"), { recursive: true });
      writeFileSync(join(mediaDir, "games", g.id, "still.webp"), Buffer.from(`webp-still-${g.id}`));
      writeFileSync(join(mediaDir, "games", g.id, "thumbs", `${g.cardId}.webp`), Buffer.from(`webp-thumb-${g.id}`));
    }
    writeFileSync(join(mediaDir, "reel-web.mp4"), Buffer.from("mp4-demo"));
    writeFileSync(join(mediaDir, "reel-poster.webp"), Buffer.from("webp-poster"));
    writeFileSync(join(mediaDir, "walkthrough-web.mp4"), Buffer.from("mp4-walkthrough"));
    writeFileSync(join(mediaDir, "walkthrough-poster.webp"), Buffer.from("webp-walkthrough-poster"));
    writeFileSync(
      join(mediaDir, "manifest.json"),
      JSON.stringify({
        reel: "reel-web.mp4",
        reelPoster: "reel-poster.webp",
        walkthrough: "walkthrough-web.mp4",
        walkthroughPoster: "walkthrough-poster.webp",
        defaultGame: "riftbound",
        games: fiveGames.map((g, i) => ({
          id: g.id,
          label: g.label,
          still: `games/${g.id}/still.webp`,
          width: 1920,
          height: 1080,
          defaultCard: 0,
          hands: i === 0 ? [{ quad: [[0.4, 0.5], [0.5, 0.5], [0.55, 0.9], [0.42, 0.9]] }] : [],
          cards: [
            {
              index: 1,
              name: g.name,
              cardId: g.cardId,
              state: "locked",
              angleDeg: 0,
              stateLabel: "Locked",
              thumb: `games/${g.id}/thumbs/${g.cardId}.webp`,
              quad: [[0.1, 0.2], [0.25, 0.2], [0.25, 0.55], [0.1, 0.55]],
              showTag: true,
            },
          ],
        })),
      }),
    );

    // @ts-expect-error: plain .mjs build script without declarations
    const { buildSite } = await import("../../site/build.mjs");
    await buildSite({ toy, media: mediaDir, out });

    expect(existsSync(join(out, "media", "manifest.json"))).toBe(true);
    expect(existsSync(join(out, "media", "reel-web.mp4"))).toBe(true);
    expect(existsSync(join(out, "media", "walkthrough-web.mp4"))).toBe(true);
    expect(existsSync(join(out, "media", "walkthrough-poster.webp"))).toBe(true);
    expect(existsSync(join(out, "demo", "sample-riftbound.webp"))).toBe(true);
    expect(existsSync(join(out, "demo", "sample-onepiece.webp"))).toBe(true);
    expect(existsSync(join(out, "demo", "sample-yugioh.webp"))).toBe(true);
    for (const g of fiveGames) {
      expect(existsSync(join(out, "media", "games", g.id, "still.webp"))).toBe(true);
      expect(existsSync(join(out, "media", "games", g.id, "thumbs", `${g.cardId}.webp`))).toBe(true);
    }

    const html = readFileSync(join(out, "index.html"), "utf-8");
    expect(html).toContain('<meta name="tabletopcv-media" content="/media/manifest.json">');
    expect(html).toContain('<div class="frame" id="stage-frame" data-has-media="true">');
    expect(html).toContain('src="/media/games/riftbound/still.webp"');
    expect(html).toContain('fetchpriority="high"');
    expect(html).toContain('src="/media/games/riftbound/thumbs/OGN-251.webp"');
    expect(html).toContain('src="/media/walkthrough-web.mp4"');
    expect(html).toContain('poster="/media/walkthrough-poster.webp"');

    const startHereHtml = readFileSync(join(out, "docs", "start-here", "index.html"), "utf-8");
    expect(startHereHtml).toContain('class="docs-walkthrough"');
    expect(startHereHtml).toContain('src="/media/walkthrough-web.mp4"');
    expect(startHereHtml).toContain('poster="/media/walkthrough-poster.webp"');

    const demoMediaHtml = readFileSync(join(out, "demo", "index.html"), "utf-8");
    expect(demoMediaHtml).toContain("sample-riftbound.webp");
    expect(demoMediaHtml).toContain("sample-onepiece.webp");
    expect(demoMediaHtml).toContain("sample-yugioh.webp");
    expect(demoMediaHtml).toContain("/media/games/riftbound/thumbs/OGN-251.webp");
    expect(demoMediaHtml).toContain("/media/games/onepiece/thumbs/OP01-025.webp");
    expect(demoMediaHtml).toContain("/media/games/yugioh/thumbs/LOB-005.webp");
    expect(demoMediaHtml).toContain("img-src 'self' blob: data:");

    const manifestOut = JSON.parse(readFileSync(join(out, "media", "manifest.json"), "utf-8")) as {
      reel: string;
      walkthrough: string;
      walkthroughPoster: string;
      games: Array<{ id: string; still: string; cards: Array<{ thumb: string }> }>;
    };
    expect(manifestOut.reel).toBe("/media/reel-web.mp4");
    expect(manifestOut.walkthrough).toBe("/media/walkthrough-web.mp4");
    expect(manifestOut.walkthroughPoster).toBe("/media/walkthrough-poster.webp");
    expect(manifestOut.games.map((g) => g.id)).toEqual(["riftbound", "onepiece", "yugioh", "pokemon", "vanguard"]);
    expect(manifestOut.games[0]!.still).toBe("/media/games/riftbound/still.webp");
    expect(manifestOut.games[0]!.cards[0]!.thumb).toBe("/media/games/riftbound/thumbs/OGN-251.webp");
    expect(manifestOut.games[4]!.still).toBe("/media/games/vanguard/still.webp");
  }, 30_000);

  it("strips nested tags and style elements to a fixed point in docs helpers", async () => {
    // @ts-expect-error: plain .mjs build script without declarations
    const { githubSlug, renderMermaidClean } = await import("../../site/docs-build.mjs");
    const { renderMermaidSVG } = await import("beautiful-mermaid");
    expect(githubSlug("Hello <scr<script>ipt>World")).toBe("hello-world");
    expect(githubSlug("Title <code>v1</code> & <span>v2</span>")).toBe("title-v1--v2");

    const cleaned = renderMermaidClean(
      (src: string) => {
        const raw = renderMermaidSVG(src);
        const openEnd = raw.indexOf(">");
        return `${raw.slice(0, openEnd + 1)}<sty<style>a{}</style>le>b{}</style>${raw.slice(openEnd + 1)}`;
      },
      "flowchart LR\n  A --> B",
      0,
    );
    expect(cleaned).not.toMatch(/<style/i);
    expect(cleaned).not.toMatch(/\sstyle=/i);
    expect(cleaned).toContain('viewBox="-24 0 ');
  });

  it("defines every CSS var(--*) referenced without a fallback across site/public/*.css", () => {
    const extractCssVarRefs = (css: string): Array<{ name: string; hasFallback: boolean }> => {
      const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
      const out: Array<{ name: string; hasFallback: boolean }> = [];
      let pos = 0;
      while (pos < stripped.length) {
        const idx = stripped.indexOf("var(", pos);
        if (idx < 0) break;
        // Walk balanced parentheses to split top-level comma (fallback) accurately, even for nested var().
        let depth = 1;
        let i = idx + 4;
        let commaAt = -1;
        while (i < stripped.length && depth > 0) {
          const ch = stripped[i];
          if (ch === "(") depth += 1;
          else if (ch === ")") depth -= 1;
          else if (ch === "," && depth === 1 && commaAt < 0) commaAt = i;
          i += 1;
        }
        const rawName = (commaAt >= 0 ? stripped.slice(idx + 4, commaAt) : stripped.slice(idx + 4, i - 1)).trim();
        if (/^--[A-Za-z0-9_-]+$/.test(rawName)) {
          out.push({ name: rawName, hasFallback: commaAt >= 0 });
        }
        pos = idx + 4; // Continue inside to catch nested var(--fallback) calls too.
      }
      return out;
    };

    const cssFiles = readdirSync(publicDir)
      .filter((f) => f.endsWith(".css"))
      .sort();
    expect(cssFiles.length).toBeGreaterThanOrEqual(3);

    const defined = new Set<string>();
    const allRefs: Array<{ file: string; name: string; hasFallback: boolean }> = [];
    for (const file of cssFiles) {
      const text = readFileSync(join(publicDir, file), "utf-8");
      const stripped = text.replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of stripped.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) {
        defined.add(m[1]!);
      }
      for (const ref of extractCssVarRefs(stripped)) {
        allRefs.push({ file, ...ref });
      }
    }

    expect(defined.size).toBeGreaterThan(40);
    expect(allRefs.length).toBeGreaterThan(200);
    const unresolved = allRefs.filter((r) => !r.hasFallback && !defined.has(r.name));
    expect(unresolved, `Undefined CSS custom properties: ${JSON.stringify(unresolved)}`).toEqual([]);

    // Sanity check: an undefined token without a fallback is caught cleanly.
    const probe = extractCssVarRefs(".demo { gap: var(--space-7); color: var(--fg, #000); }").filter(
      (r) => !r.hasFallback && !defined.has(r.name),
    );
    expect(probe.map((r) => r.name)).toEqual(["--space-7"]);
  });
});
