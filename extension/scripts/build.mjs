// SPDX-License-Identifier: Apache-2.0
// Build the TabletopCV Chrome Mode A v0.1 unpacked extension into extension/dist/ (gitignored).
//
// Usage:
//   node scripts/build.mjs --standin                     # offline dev/CI build (no 33 MB weight download)
//   node scripts/build.mjs --weights-dir DIR             # full build with real pinned v0.20.0 weights
//   node scripts/build.mjs --store [--weights-dir DIR]   # strict store build (refuses --standin)

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { build } from "esbuild";

import { buildRealWeightsAndToyPack, buildStandinAssets } from "./build-toy-pack.mjs";
import { generateIcons } from "./icons.mjs";

const extRoot = fileURLToPath(new URL("..", import.meta.url));
const browserRoot = resolve(extRoot, "../browser");
const browserDist = join(browserRoot, "dist");

export const ALLOWED_PERMISSIONS = new Set(["storage"]);
export const ALLOWED_HOST_PERMISSIONS = new Set(["https://www.youtube.com/*", "https://www.twitch.tv/*"]);
export const ALLOWED_EXTERNAL_MATCHES = new Set([
  "https://tabletop.cv/*",
  "https://palworldcenter.com/*",
  "https://www.palworldcenter.com/*",
]);

/** Validate a generated MV3 manifest against all locked Mode A v0.1 security invariants. */
export function verifyModeAManifest(manifest) {
  const errors = [];
  if (manifest.manifest_version !== 3) errors.push("manifest_version must be 3");
  const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  for (const p of perms) {
    if (!ALLOWED_PERMISSIONS.has(p)) errors.push(`forbidden permission ${JSON.stringify(p)}`);
  }
  if (!perms.includes("storage")) errors.push('missing required permission "storage"');
  if (manifest.optional_permissions?.length) errors.push("optional_permissions must be absent/empty");
  if (manifest.optional_host_permissions?.length) errors.push("optional_host_permissions must be absent/empty");

  const hosts = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];
  if (hosts.length !== ALLOWED_HOST_PERMISSIONS.size || !hosts.every((h) => ALLOWED_HOST_PERMISSIONS.has(h))) {
    errors.push(`host_permissions must be strictly youtube.com + twitch.tv HTTPS (got ${JSON.stringify(hosts)})`);
  }
  const extMatches = manifest.externally_connectable?.matches ?? [];
  if (extMatches.length === 0 || !extMatches.every((m) => ALLOWED_EXTERNAL_MATCHES.has(m))) {
    errors.push(`externally_connectable.matches must only contain pinned HTTPS origins (got ${JSON.stringify(extMatches)})`);
  }
  const csp = manifest.content_security_policy?.extension_pages ?? "";
  if (csp !== "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'") {
    errors.push(`unexpected extension_pages CSP: ${JSON.stringify(csp)}`);
  }
  if (manifest.sandbox) errors.push("sandbox pages are forbidden in Mode A v0.1");
  const serialized = JSON.stringify(manifest);
  if (/127\.0\.0\.1|localhost|<all_urls>|unlimitedStorage|offscreen|unsafe-eval(?!')/i.test(serialized)) {
    // Allow 'wasm-unsafe-eval' only; catch bare 'unsafe-eval' or forbidden tokens.
    const stripped = serialized.replace(/'wasm-unsafe-eval'/g, "");
    if (/127\.0\.0\.1|localhost|<all_urls>|unlimitedStorage|offscreen|unsafe-eval/i.test(stripped)) {
      errors.push("manifest contains a forbidden dev/permission token");
    }
  }
  return errors;
}

export async function runBuild(opts = {}) {
  const store = opts.store === true;
  const standin = opts.standin === true;
  if (store && standin) {
    throw new Error("--store refuses --standin: store builds must bundle verified pinned v0.20.0 ONNX weights");
  }
  const outDir = resolve(opts.out ?? join(extRoot, "dist"));
  const weightsDir = resolve(opts.weightsDir ?? join(extRoot, "dist-cache", "weights"));

  const neededBrowser = [
    "core.js",
    "host-content.js",
    "host-compute.js",
    "host-settings.js",
    "worker.js",
    "ort-wasm-simd-threaded.jsep.mjs",
    "ort-wasm-simd-threaded.jsep.wasm",
  ];
  const missingBrowser = neededBrowser.filter((f) => !existsSync(join(browserDist, f)));
  if (missingBrowser.length > 0) {
    throw new Error(`../browser/dist/ lacks ${missingBrowser.join(", ")}: run 'npm run build' in browser/ first`);
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const alias = {
    "@tabletopcv/pack": join(browserRoot, "src", "pack.ts"),
    "@tabletopcv/preprocess": join(browserRoot, "src", "preprocess.ts"),
    "@tabletopcv/providers": join(browserRoot, "src", "providers.ts"),
    "@tabletopcv/release": join(browserRoot, "src", "release.ts"),
    "@cardvision/host-content": join(browserDist, "host-content.js"),
    "@cardvision/host-compute": join(browserDist, "host-compute.js"),
    "@cardvision/host-settings": join(browserDist, "host-settings.js"),
  };

  const shared = {
    bundle: true,
    platform: "browser",
    target: "es2022",
    minify: store,
    sourcemap: false,
    logLevel: "warning",
    legalComments: "none",
    alias,
    define: {
      __STORE_BUILD__: JSON.stringify(store),
    },
  };

  const src = (f) => join(extRoot, "src", f);
  // Content script must be a single classic IIFE (no top-level ESM import in content_scripts).
  await build({ ...shared, format: "iife", entryPoints: { content: src("content.ts") }, outdir: outDir });
  await build({
    ...shared,
    format: "esm",
    entryPoints: {
      background: src("background.ts"),
      compute: src("compute.ts"),
      view: src("view.ts"),
      popup: src("popup.ts"),
      manager: src("manager.ts"),
      "toy-table": src("toy-table.ts"),
      "parse-worker": src("parse-worker.ts"),
    },
    outdir: outDir,
  });

  // Copy static HTML + CSS pages.
  for (const name of [
    "compute.html",
    "view.html",
    "view.css",
    "popup.html",
    "popup.css",
    "manager.html",
    "manager.css",
    "toy-table.html",
    "toy-table.css",
  ]) {
    copyFileSync(join(extRoot, "static", name), join(outDir, name));
  }

  // Copy worker + single ORT JSEP WASM pair + third-party notices.
  for (const name of [
    "worker.js",
    "worker.js.LEGAL.txt",
    "THIRD-PARTY-NOTICES.txt",
    "ort-wasm-simd-threaded.jsep.mjs",
    "ort-wasm-simd-threaded.jsep.wasm",
  ]) {
    const srcPath = join(browserDist, name);
    if (existsSync(srcPath)) copyFileSync(srcPath, join(outDir, name));
  }

  // Rasterize icons into dist/icons/ via @resvg/resvg-wasm (zero binary images committed in git).
  const icons = await generateIcons(join(outDir, "icons"));

  // Bundle weights + Toy Game pack.
  const assetsInfo = standin ? buildStandinAssets(outDir) : buildRealWeightsAndToyPack(outDir, weightsDir);

  // Emit & verify manifest.json.
  const manifest = JSON.parse(readFileSync(join(extRoot, "manifest.template.json"), "utf-8"));
  const manifestErrors = verifyModeAManifest(manifest);
  if (manifestErrors.length > 0) {
    throw new Error(`manifest verification failed:\n  - ${manifestErrors.join("\n  - ")}`);
  }
  writeFileSync(join(outDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const kb = (f) => `${(statSync(join(outDir, f)).size / 1024).toFixed(0)} KB`;
  console.log(
    `[extension build] ${outDir} (${store ? "store" : standin ? "standin" : "dev"}): ` +
      `content.js ${kb("content.js")}, compute.js ${kb("compute.js")}, manager.js ${kb("manager.js")}, ` +
      `parse-worker.js ${kb("parse-worker.js")}, ${icons.length} PNG icons, toyCards=${assetsInfo.toyCards}`,
  );
  return { outDir, manifest, assetsInfo };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      store: { type: "boolean", default: false },
      standin: { type: "boolean", default: false },
      out: { type: "string" },
      "weights-dir": { type: "string" },
    },
  });
  await runBuild({
    store: values.store,
    standin: values.standin,
    out: values.out,
    weightsDir: values["weights-dir"],
  });
}
