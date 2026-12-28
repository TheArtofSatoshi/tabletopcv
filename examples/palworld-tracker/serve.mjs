// SPDX-License-Identifier: Apache-2.0
// Local static server + esbuild bundler for the Palworld TCG OBS Broadcast & Match Tracker.
//
// Usage:
//   node examples/palworld-tracker/serve.mjs --release ~/Downloads/palworld-tcg/release \
//     --images ~/CascadeProjects/palworldcenter.com/public/images/cards [--file match.mp4] [--port 8766]

import { createReadStream, existsSync, statSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { basename, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const trackerDir = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(trackerDir, "../..");
const browserRoot = join(repoRoot, "browser");
const browserDist = join(browserRoot, "dist");

const requireFromBrowser = createRequire(join(browserRoot, "package.json"));
const esbuild = requireFromBrowser("esbuild");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".bin": "application/octet-stream",
  ".onnx": "application/octet-stream",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function safeJoin(root, relPath) {
  const clean = decodeURIComponent(relPath).replace(/^\/+/, "");
  const full = resolve(root, clean);
  if (!full.startsWith(resolve(root))) return null;
  return full;
}

function sendFile(req, res, filePath) {
  if (!filePath || !existsSync(filePath) || !statSync(filePath).isFile()) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }
  const st = statSync(filePath);
  const type = MIME[extname(filePath).toLowerCase()] ?? "application/octet-stream";
  const headers = {
    "Content-Type": type,
    "Accept-Ranges": "bytes",
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };
  const range = req.headers.range;
  if (range && range.startsWith("bytes=")) {
    const [s, e] = range.slice(6).split("-");
    const start = Number.parseInt(s, 10) || 0;
    const end = e ? Math.min(st.size - 1, Number.parseInt(e, 10)) : st.size - 1;
    res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
    createReadStream(filePath, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { ...headers, "Content-Length": st.size });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
}

const { values } = parseArgs({
  options: {
    release: { type: "string" },
    images: { type: "string" },
    file: { type: "string" },
    port: { type: "string", default: "8766" },
  },
});

if (!values.release) {
  console.error("Usage: node examples/palworld-tracker/serve.mjs --release DIR [--images DIR] [--file VIDEO] [--port 8766]");
  process.exit(2);
}

const releaseDir = resolve(values.release);
const imagesDir = values.images ? resolve(values.images) : null;
const mediaFile = values.file ? resolve(values.file) : null;
const port = Number.parseInt(values.port, 10) || 8766;

const built = await esbuild.build({
  entryPoints: [join(trackerDir, "overlay.ts")],
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
  alias: {
    "@tabletopcv/core": join(browserRoot, "src", "core-entry.ts"),
    "@tabletopcv/core/experimental": join(browserRoot, "src", "core-experimental-entry.ts"),
  },
});
const overlayJs = built.outputFiles[0].text;

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  const p = url.pathname;
  if (p === "/" || p === "/overlay.html") {
    sendFile(req, res, join(trackerDir, "overlay.html"));
    return;
  }
  if (p === "/overlay.css") {
    sendFile(req, res, join(trackerDir, "overlay.css"));
    return;
  }
  if (p === "/overlay.js") {
    res.writeHead(200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    });
    res.end(overlayJs);
    return;
  }
  if (p.startsWith("/release/")) {
    sendFile(req, res, safeJoin(releaseDir, p.slice("/release/".length)));
    return;
  }
  if (p.startsWith("/ort/")) {
    sendFile(req, res, safeJoin(browserDist, p.slice("/ort/".length)));
    return;
  }
  if (p.startsWith("/images/") && imagesDir) {
    sendFile(req, res, safeJoin(imagesDir, p.slice("/images/".length)));
    return;
  }
  if ((p === "/media" || (mediaFile && p === `/media/${encodeURIComponent(basename(mediaFile))}`)) && mediaFile) {
    sendFile(req, res, mediaFile);
    return;
  }
  res.writeHead(404);
  res.end("Not found");
});

server.listen(port, "127.0.0.1", () => {
  const base = `http://127.0.0.1:${port}/`;
  const mediaPath = mediaFile ? `/media/${encodeURIComponent(basename(mediaFile))}` : "";
  const fileSuffix = mediaPath ? `?file=${mediaPath}` : "";
  console.log(`Palworld TCG Tracker: ${base}${fileSuffix}`);
  console.log(`OBS Transparent HUD:  ${base}?transparent=1${mediaPath ? `&file=${mediaPath}` : ""}`);
});
