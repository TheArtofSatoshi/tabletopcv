// SPDX-License-Identifier: Apache-2.0
// Security, manifest, CSP, weight-pin parity, and bundle-purity guards:
//   - H5: zero innerHTML / outerHTML / insertAdjacentHTML / eval / new Function in src/
//   - H9: zero <img> in view.html (namesOnly, Twitch img-src CSP safe)
//   - Zero <input type="file"> in popup.html (folder picker strictly in manager.html)
//   - Manifest invariants (permissions: ["storage"] only, no unlimitedStorage/offscreen/127.0.0.1)
//   - Pinned v0.20.0 weight hashes match cardvision/release_assets.py verbatim
//   - Built dist/ bundles keep onnxruntime-web strictly confined to worker.js

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { validatePackManifest } from "@tabletopcv/pack";
import { describe, expect, it } from "vitest";

import { verifyModeAManifest } from "../scripts/build.mjs";
import { buildStandinAssets } from "../scripts/build-toy-pack.mjs";
import { WEIGHT_PINS } from "../scripts/fetch-weights.mjs";
import { PINNED_WEIGHTS, SUPPORTED_MODEL_PROFILE } from "../src/constants.js";

const extRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = resolve(extRoot, "..");

describe("security hygiene: H5 XSS, H9 namesOnly CSP, popup focus wall", () => {
  it("H5: zero innerHTML, outerHTML, insertAdjacentHTML, document.write, eval, or new Function in extension/src/", () => {
    const files = readdirSync(join(extRoot, "src")).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(5);
    const forbidden = /\.(?:innerHTML|outerHTML)\b|insertAdjacentHTML|document\.write\s*\(|\beval\s*\(|\bnew\s+Function\b/;
    for (const file of files) {
      const text = readFileSync(join(extRoot, "src", file), "utf-8");
      expect(forbidden.test(text), `${file} contains a forbidden DOM/eval sink`).toBe(false);
    }
  });

  it("H9: view.html has zero static <img> tags and view.ts gates optional art strictly through sanitizeTrustedHttpsUrl", () => {
    const viewHtml = readFileSync(join(extRoot, "static", "view.html"), "utf-8");
    const viewTs = readFileSync(join(extRoot, "src", "view.ts"), "utf-8");
    expect(/<img\b/i.test(viewHtml)).toBe(false);
    expect(viewTs).toContain("sanitizeTrustedHttpsUrl");
    expect(viewTs).toContain('referrerPolicy = "no-referrer"');
  });

  it("popup.html contains NO file input (directory picker lives strictly in full-tab manager.html)", () => {
    const popupHtml = readFileSync(join(extRoot, "static", "popup.html"), "utf-8");
    const managerHtml = readFileSync(join(extRoot, "static", "manager.html"), "utf-8");
    expect(/type\s*=\s*["']file["']|webkitdirectory/i.test(popupHtml)).toBe(false);
    expect(/webkitdirectory/i.test(managerHtml)).toBe(true);
  });

  it("all static HTML files have zero inline scripts or inline event handlers", () => {
    const htmlFiles = readdirSync(join(extRoot, "static")).filter((f) => f.endsWith(".html"));
    const allowedScriptLine = /^\s*<script\s+type="module"\s+src="[a-z0-9-]+\.js"><\/script>\s*$/;
    for (const file of htmlFiles) {
      const html = readFileSync(join(extRoot, "static", file), "utf-8");
      const lines = html.split(/\r?\n/);
      for (const line of lines) {
        if (line.toLowerCase().includes("<script")) {
          expect(line, `${file} must only load external module scripts on one line`).toMatch(allowedScriptLine);
        }
      }
      expect(/\son[a-z]+\s*=/i.test(html), `${file} has inline event handler`).toBe(false);
    }
  });
});

describe("manifest & weight pin invariants", () => {
  it("manifest.template.json passes verifyModeAManifest and rejects forbidden permissions/hosts", () => {
    const manifest = JSON.parse(readFileSync(join(extRoot, "manifest.template.json"), "utf-8")) as Record<string, unknown>;
    expect(verifyModeAManifest(manifest)).toEqual([]);

    expect(verifyModeAManifest({ ...manifest, permissions: ["storage", "unlimitedStorage"] }).length).toBeGreaterThan(0);
    expect(verifyModeAManifest({ ...manifest, permissions: ["storage", "offscreen"] }).length).toBeGreaterThan(0);
    expect(verifyModeAManifest({ ...manifest, optional_host_permissions: ["https://*/*"] }).length).toBeGreaterThan(0);
    expect(verifyModeAManifest({ ...manifest, host_permissions: ["http://127.0.0.1/*"] }).length).toBeGreaterThan(0);
    expect(
      verifyModeAManifest({ ...manifest, externally_connectable: { matches: ["https://evil.example.com/*"] } }).length,
    ).toBeGreaterThan(0);
  });

  it("v0.20.0 weight pins in constants.ts and fetch-weights.mjs match cardvision/release_assets.py verbatim", () => {
    const py = readFileSync(join(repoRoot, "cardvision", "release_assets.py"), "utf-8");
    const tsPins = [PINNED_WEIGHTS.recognizer, PINNED_WEIGHTS.detectorS, PINNED_WEIGHTS.detectorNano];
    expect(WEIGHT_PINS).toHaveLength(3);
    for (let i = 0; i < 3; i += 1) {
      const a = tsPins[i]!;
      const b = WEIGHT_PINS[i]!;
      expect(b.name).toBe(a.name);
      expect(b.bytes).toBe(a.bytes);
      expect(b.sha256).toBe(a.sha256);
      expect(py).toContain(a.name);
      expect(py).toContain(String(a.bytes));
      expect(py).toContain(a.sha256);
    }
  });

  it("stand-in Toy Game assets match the pinned universal recognizer dim (256)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "tabletopcv-ext-standin-dim-"));
    try {
      buildStandinAssets(tmp);
      const models = JSON.parse(readFileSync(join(tmp, "weights", "models.json"), "utf-8")) as {
        recognizer: { dim: number };
      };
      const pack = JSON.parse(readFileSync(join(tmp, "toy", "tabletopcv-pack.json"), "utf-8")) as {
        banks: Array<{ dim: number }>;
      };
      expect(models.recognizer.dim).toBe(256);
      expect(pack.banks[0]!.dim).toBe(256);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("built dist/ verification (bundle purity, icons, built-in Toy Game pack)", () => {
  const distDir = join(extRoot, "dist");

  it("keeps onnxruntime-web strictly inside worker.js (zero ORT bleed into other realms)", () => {
    if (!existsSync(join(distDir, "manifest.json"))) return;
    const pureBundles = [
      "background.js",
      "content.js",
      "compute.js",
      "view.js",
      "popup.js",
      "manager.js",
      "toy-table.js",
      "parse-worker.js",
    ];
    for (const file of pureBundles) {
      const js = readFileSync(join(distDir, file), "utf-8");
      expect(js, `${file} must not bundle onnxruntime-web`).not.toContain("ort-wasm-simd-threaded");
      expect(js, `${file} must not bundle InferenceSession`).not.toContain("InferenceSession");
    }
    const workerJs = readFileSync(join(distDir, "worker.js"), "utf-8");
    expect(workerJs).toContain("ort-wasm-simd-threaded.jsep.wasm");
  });

  it("emits valid PNG icons and a valid Pack v1 Toy Game manifest", () => {
    if (!existsSync(join(distDir, "manifest.json"))) return;
    const pngMagic = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (const size of [16, 32, 48, 128]) {
      const buf = readFileSync(join(distDir, "icons", `icon${size}.png`));
      expect(buf.byteLength).toBeGreaterThan(100);
      for (let i = 0; i < pngMagic.length; i += 1) {
        expect(buf[i]).toBe(pngMagic[i]);
      }
    }
    const toyManifest = JSON.parse(readFileSync(join(distDir, "toy", "tabletopcv-pack.json"), "utf-8")) as unknown;
    const res = validatePackManifest(toyManifest, {
      expectedMode: "local",
      modelProfile: SUPPORTED_MODEL_PROFILE,
      allowOptInArt: false,
    });
    expect(res.ok, JSON.stringify(res.issues)).toBe(true);
  });
});
