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
    "obs-only": { type: "boolean", default: false },
    port: { type: "string", default: "8766" },
  },
});

const boardcastInputs = (values.boardcast ?? []).map((f) => resolve(f)).filter((f) => existsSync(f));

if (!values.release && boardcastInputs.length === 0 && !values["obs-only"]) {
  console.error(
    "Usage: node examples/palworld-tracker/serve.mjs [--release DIR] [--images DIR] [--file VIDEO] [--boardcast FILE.json ...] [--obs-only] [--port 8766]",
  );
  process.exit(2);
}

const releaseDir = values.release ? resolve(values.release) : null;
const imagesDir = values.images ? resolve(values.images) : null;
const mediaFile = values.file ? resolve(values.file) : null;
const boardcastFile = boardcastInputs[0] ?? null;
const parsedPort = Number.parseInt(values.port, 10);
const port = Number.isInteger(parsedPort) && parsedPort >= 0 ? parsedPort : 8766;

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

// In-memory OBS Browser Source state relay (shared across Chrome operator tab and OBS CEF process).
const OBS_STATE_MAX_BYTES = 262144;
let obsStateSeq = 0;
let obsStateUpdatedAt = 0;
let obsLatestState = null;
const obsSseClients = new Set();

function broadcastObsSse(envelopeJson) {
  const frame = `event: state\ndata: ${envelopeJson}\n\n`;
  for (const client of obsSseClients) {
    try {
      client.write(frame);
    } catch {
      obsSseClients.delete(client);
    }
  }
}

function handleObsStateEndpoint(req, res, url) {
  const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cross-Origin-Resource-Policy": "cross-origin",
  };
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders);
    res.end();
    return;
  }
  if (req.method === "GET") {
    const wantsStream =
      url.searchParams.get("stream") === "1" ||
      String(req.headers.accept ?? "").includes("text/event-stream");
    if (wantsStream) {
      res.writeHead(200, {
        ...corsHeaders,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      });
      res.write(": connected\n\n");
      if (obsLatestState !== null) {
        const envelope = JSON.stringify({
          ok: true,
          seq: obsStateSeq,
          updatedAt: obsStateUpdatedAt,
          state: obsLatestState,
        });
        res.write(`event: state\ndata: ${envelope}\n\n`);
      }
      obsSseClients.add(res);
      const keepalive = setInterval(() => {
        try {
          res.write(": keepalive\n\n");
        } catch {
          clearInterval(keepalive);
          obsSseClients.delete(res);
        }
      }, 20000);
      req.on("close", () => {
        clearInterval(keepalive);
        obsSseClients.delete(res);
      });
      return;
    }
    const body = JSON.stringify({
      ok: true,
      seq: obsStateSeq,
      updatedAt: obsStateUpdatedAt,
      state: obsLatestState,
    });
    res.writeHead(200, {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(body);
    return;
  }
  if (req.method === "POST") {
    const chunks = [];
    let totalBytes = 0;
    let aborted = false;
    req.on("data", (chunk) => {
      if (aborted) return;
      totalBytes += chunk.length;
      if (totalBytes > OBS_STATE_MAX_BYTES) {
        aborted = true;
        res.writeHead(413, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Payload too large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
      } catch {
        res.writeHead(400, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
        return;
      }
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        res.writeHead(400, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: false, error: "JSON object required" }));
        return;
      }
      obsStateSeq += 1;
      obsStateUpdatedAt = Date.now();
      obsLatestState = { ...parsed, updatedAt: parsed.updatedAt ?? obsStateUpdatedAt };
      const envelope = JSON.stringify({
        ok: true,
        seq: obsStateSeq,
        updatedAt: obsStateUpdatedAt,
        state: obsLatestState,
      });
      broadcastObsSse(envelope);
      res.writeHead(200, {
        ...corsHeaders,
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify({ ok: true, seq: obsStateSeq, updatedAt: obsStateUpdatedAt }));
    });
    return;
  }
  res.writeHead(405, { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  const p = url.pathname;
  if (p === "/api/obs-state") {
    handleObsStateEndpoint(req, res, url);
    return;
  }
  if (p === "/caster" || p === "/caster/" || p === "/caster.html") {
    sendFile(req, res, join(trackerDir, "caster.html"), { coopCoep: false });
    return;
  }
  if (p === "/caster.css") {
    sendFile(req, res, join(trackerDir, "caster.css"), { coopCoep: false });
    return;
  }
  if (p === "/caster.js") {
    sendFile(req, res, join(trackerDir, "caster.js"), { coopCoep: false });
    return;
  }
  if (p === "/obs" || p === "/obs/" || p === "/obs.html" || p === "/overlay" || p === "/overlay/") {
    sendFile(req, res, join(trackerDir, "obs.html"), { coopCoep: false });
    return;
  }
  if (p === "/obs.css") {
    sendFile(req, res, join(trackerDir, "obs.css"), { coopCoep: false });
    return;
  }
  if (p === "/obs.js") {
    sendFile(req, res, join(trackerDir, "obs.js"), { coopCoep: false });
    return;
  }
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
  if (p === "/release/catalog.json" && releaseDir) {
    let target = safeJoin(releaseDir, "catalog.json");
    if (!target || !existsSync(target)) {
      const relPath = safeJoin(releaseDir, "release.json");
      if (relPath && existsSync(relPath)) {
        try {
          const relDoc = JSON.parse(readFileSync(relPath, "utf-8"));
          const catRel = relDoc?.catalog?.path;
          if (typeof catRel === "string" && catRel.trim()) {
            target = safeJoin(releaseDir, catRel.trim());
          }
        } catch {
          // Fall through to 404 via sendFile.
        }
      }
    }
    sendFile(req, res, target, { coopCoep: false });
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
  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;
  const base = `http://127.0.0.1:${actualPort}/`;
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
  console.log(`OBS Browser Source:   ${base}obs`);
  console.log(`OBS Caster Deck:      ${base}caster`);
});
