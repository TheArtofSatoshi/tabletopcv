// SPDX-License-Identifier: Apache-2.0
// Local static server + esbuild bundler for the Palworld TCG OBS Broadcast & Match Tracker.
//
// Usage:
//   node examples/palworld-tracker/serve.mjs --release ~/Downloads/palworld-tcg/release \
//     --images ~/CascadeProjects/palworldcenter.com/public/images/cards \
//     [--file match.mp4] [--boardcast boardcast.json] [--port 8766]

import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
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

function sendFile(req, res, filePath, { coopCoep = true } = {}) {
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
    "Cross-Origin-Resource-Policy": "cross-origin",
    ...(coopCoep
      ? {
          "Cross-Origin-Opener-Policy": "same-origin",
          "Cross-Origin-Embedder-Policy": "require-corp",
        }
      : {}),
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
    boardcast: { type: "string", multiple: true },
    port: { type: "string", default: "8766" },
  },
});

const boardcastInputs = (values.boardcast ?? []).map((f) => resolve(f)).filter((f) => existsSync(f));

if (!values.release && boardcastInputs.length === 0) {
  console.error(
    "Usage: node examples/palworld-tracker/serve.mjs [--release DIR] [--images DIR] [--file VIDEO] [--boardcast FILE.json ...] [--port 8766]",
  );
  process.exit(2);
}

const releaseDir = values.release ? resolve(values.release) : null;
const imagesDir = values.images ? resolve(values.images) : null;
const mediaFile = values.file ? resolve(values.file) : null;
const boardcastFile = boardcastInputs[0] ?? null;
const port = Number.parseInt(values.port, 10) || 8766;

// Build in-memory multi-match replay library index from all `--boardcast` files.
const boardcastLibrary = [];
const boardcastBySlug = new Map();
for (let idx = 0; idx < boardcastInputs.length; idx += 1) {
  const fp = boardcastInputs[idx];
  try {
    const parsed = JSON.parse(readFileSync(fp, "utf-8"));
    const rawSlug = typeof parsed.id === "string" && parsed.id.trim() ? parsed.id.trim() : `match-${idx + 1}`;
    const slug = rawSlug.replace(/[^A-Za-z0-9_-]/g, "-") || `match-${idx + 1}`;
    boardcastBySlug.set(slug, fp);
    const featured = [];
    for (const t of Array.isArray(parsed.turns) ? parsed.turns : []) {
      for (const cid of Array.isArray(t.featuredCardIds) ? t.featuredCardIds : []) {
        if (!featured.includes(cid) && featured.length < 4) featured.push(cid);
      }
      if (featured.length >= 4) break;
    }
    boardcastLibrary.push({
      id: slug,
      title: parsed.title || basename(fp),
      event: parsed.event || null,
      players: parsed.players || { p1: "Player 1", p2: "Player 2" },
      turns: Array.isArray(parsed.turns) ? parsed.turns.length : 0,
      events: Array.isArray(parsed.events) ? parsed.events.length : 0,
      youtubeId: parsed.source?.youtubeId || null,
      featuredCardIds: featured,
      dataUrl: `/boardcast-data/${encodeURIComponent(slug)}.json`,
    });
  } catch {
    // Skip unreadable files cleanly.
  }
}

const esbuildAlias = {
  "@tabletopcv/core": join(browserRoot, "src", "core-entry.ts"),
  "@tabletopcv/core/experimental": join(browserRoot, "src", "core-experimental-entry.ts"),
};

const [overlayBuilt, boardcastBuilt] = await Promise.all([
  esbuild.build({
    entryPoints: [join(trackerDir, "overlay.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    alias: esbuildAlias,
  }),
  esbuild.build({
    entryPoints: [join(trackerDir, "boardcast-app.ts")],
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "es2022",
    alias: esbuildAlias,
  }),
]);
const overlayJs = overlayBuilt.outputFiles[0].text;
const boardcastJs = boardcastBuilt.outputFiles[0].text;

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  const p = url.pathname;
  if (p === "/" || p === "/overlay.html") {
    sendFile(req, res, join(trackerDir, "overlay.html"), { coopCoep: true });
    return;
  }
  if (p === "/overlay.css") {
    sendFile(req, res, join(trackerDir, "overlay.css"), { coopCoep: true });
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
  // Serve /boardcast assets WITHOUT COEP: require-corp so YouTube IFrame embeds are never blocked.
  if (p === "/boardcast" || p === "/boardcast/" || p === "/boardcast.html") {
    sendFile(req, res, join(trackerDir, "boardcast.html"), { coopCoep: false });
    return;
  }
  if (p === "/boardcast.css") {
    sendFile(req, res, join(trackerDir, "boardcast.css"), { coopCoep: false });
    return;
  }
  if (p === "/boardcast.js") {
    res.writeHead(200, {
      "Content-Type": "application/javascript; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
    res.end(boardcastJs);
    return;
  }
  if (p === "/boardcast-library.json") {
    const body = JSON.stringify({ matches: boardcastLibrary });
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
    });
    res.end(body);
    return;
  }
  if (p.startsWith("/boardcast-data/") && p.endsWith(".json")) {
    const slug = decodeURIComponent(p.slice("/boardcast-data/".length, -".json".length));
    const targetFile = boardcastBySlug.get(slug);
    if (targetFile) {
      sendFile(req, res, targetFile, { coopCoep: false });
    } else {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Boardcast match not found");
    }
    return;
  }
  if (p === "/boardcast-data.json") {
    if (boardcastFile) {
      sendFile(req, res, boardcastFile, { coopCoep: false });
    } else {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("No --boardcast file configured");
    }
    return;
  }
  if (p.startsWith("/release/") && releaseDir) {
    sendFile(req, res, safeJoin(releaseDir, p.slice("/release/".length)), { coopCoep: true });
    return;
  }
  if (p.startsWith("/ort/")) {
    sendFile(req, res, safeJoin(browserDist, p.slice("/ort/".length)), { coopCoep: true });
    return;
  }
  if (p.startsWith("/images/") && imagesDir) {
    sendFile(req, res, safeJoin(imagesDir, p.slice("/images/".length)), { coopCoep: false });
    return;
  }
  if ((p === "/media" || (mediaFile && p === `/media/${encodeURIComponent(basename(mediaFile))}`)) && mediaFile) {
    sendFile(req, res, mediaFile, { coopCoep: false });
    return;
  }
  res.writeHead(404);
  res.end("Not found");
});

server.listen(port, "127.0.0.1", () => {
  const base = `http://127.0.0.1:${port}/`;
  const mediaPath = mediaFile ? `/media/${encodeURIComponent(basename(mediaFile))}` : "";
  const fileSuffix = mediaPath ? `?file=${mediaPath}` : "";
  const videoSuffix = mediaPath ? `?video=${mediaPath}` : "";
  if (releaseDir) {
    console.log(`Palworld TCG Tracker: ${base}${fileSuffix}`);
    console.log(`OBS Transparent HUD:  ${base}?transparent=1${mediaPath ? `&file=${mediaPath}` : ""}`);
  }
  console.log(
    `Palworld Boardcast:   ${base}boardcast${videoSuffix}${boardcastFile ? ` (${basename(boardcastFile)})` : ""}`,
  );
});
