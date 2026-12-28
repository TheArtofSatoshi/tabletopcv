// SPDX-License-Identifier: Apache-2.0
// Full-tab Pack Manager (`manager.html`).
//
// Strictly uses `document.createElement` + `textContent` (zero `innerHTML`).
// Handles:
//   - Load local folder (`<input type="file" webkitdirectory>`, safely in a full persistent tab)
//   - Add pack by HTTPS URL (manual paste OR `manager.html?install=<url>` from https://tabletop.cv/*)
//   - Consent Card before downloading remote binaries or committing local/updated packs
//   - Re-prompting Consent Card when an update changes any origin or Twitch matcher
//   - Atomic IndexedDB staging-then-swap updates (corrupt updates keep prior generation intact)
//   - Storage usage display, enable/disable toggle, and Remove button

import { PACK_LIMITS, type PackBankEntry, type PackIssue, type PackManifestV1, selectPackBank, validatePackManifest } from "@tabletopcv/pack";

import { sanitizeTrustedHttpsUrl } from "./card-details.js";
import {
  isPalworldPack,
  MODE_A_PARSE_CEILINGS,
  PALWORLD_BOARDCAST_URL,
  PALWORLD_HOSTED_PACK_URL,
  SUPPORTED_MODEL_PROFILE,
} from "./constants.js";
import { type InstalledPackRecord, openPackDb, type PackDatabase, type StagedBlobEntry } from "./db.js";
import {
  buildConsentSummary,
  type ConsentDiff,
  type ConsentSummary,
  diffConsent,
  downloadRemotePackAssets,
  getLocalAssetBlob,
  preflightRemotePack,
  resolveLocalPackFiles,
  safeHomepageHref,
  sha256Hex,
} from "./pack-verify.js";
import { parsePackInIsolatedWorker } from "./parse-client.js";

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing required element #${id}`);
  return el as T;
}

function clearEl(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function formatIssues(issues: readonly PackIssue[]): string {
  return issues.map((i) => `[${i.code}] ${i.path}: ${i.message}`).join(" | ");
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  opts: { className?: string; text?: string } = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (opts.className) node.className = opts.className;
  if (opts.text !== undefined) node.textContent = opts.text;
  return node;
}

interface PendingConsent {
  readonly summary: ConsentSummary;
  readonly diff: ConsentDiff | null;
  readonly isUpdate: boolean;
  readonly onConfirm: () => Promise<void>;
}

const urlInput = byId<HTMLInputElement>("pack-url-input");
const inspectUrlBtn = byId<HTMLButtonElement>("inspect-url-btn");
const installPalworldPresetBtn = byId<HTMLButtonElement>("install-palworld-preset-btn");
const folderInput = byId<HTMLInputElement>("local-folder-input");
const toyBtn = byId<HTMLButtonElement>("open-toy-btn");
const statusBanner = byId<HTMLElement>("status-banner");
const storageSummaryEl = byId<HTMLElement>("storage-summary");
const consentCard = byId<HTMLElement>("consent-card");
const consentBody = byId<HTMLElement>("consent-body");
const consentConfirmBtn = byId<HTMLButtonElement>("consent-confirm-btn");
const consentCancelBtn = byId<HTMLButtonElement>("consent-cancel-btn");
const packListEl = byId<HTMLElement>("pack-list");

let pendingConsent: PendingConsent | null = null;
let busy = false;

function setStatus(kind: "info" | "ok" | "error", text: string): void {
  statusBanner.hidden = false;
  statusBanner.className = `banner banner-${kind}`;
  statusBanner.textContent = text;
}

function clearStatus(): void {
  statusBanner.hidden = true;
  statusBanner.textContent = "";
}

function setBusy(next: boolean): void {
  busy = next;
  inspectUrlBtn.disabled = next;
  installPalworldPresetBtn.disabled = next;
  folderInput.disabled = next;
  consentConfirmBtn.disabled = next;
}

function hideConsent(): void {
  pendingConsent = null;
  consentCard.hidden = true;
  clearEl(consentBody);
}

function showConsent(pending: PendingConsent): void {
  pendingConsent = pending;
  clearEl(consentBody);

  const s = pending.summary;
  const heading = makeEl("h3", {
    className: "consent-title",
    text: pending.isUpdate ? `Approve Pack Update: ${s.displayName}` : `Install Pack: ${s.displayName}`,
  });
  consentBody.appendChild(heading);

  const metaList = makeEl("dl", { className: "meta-grid" });
  const addRow = (label: string, value: string): void => {
    metaList.appendChild(makeEl("dt", { text: label }));
    metaList.appendChild(makeEl("dd", { text: value }));
  };
  addRow("Pack ID", s.packId);
  addRow("Version", s.version);
  addRow("Source", s.source === "local" ? "Local folder (offline)" : s.canonicalUrl ?? "Remote HTTPS");
  addRow("Storage Key", s.packKey);
  addRow("Card Count", s.cardCount !== null ? String(s.cardCount) : "Verified on load");
  addRow("Declared Size", `${formatBytes(s.declaredTotalBytes)}${s.hasSpatial ? " (includes spatial index)" : ""}`);
  addRow("License", s.license);
  addRow("Art Mode", "namesOnly (optional tooltip art from trusted pack homepage when enabled)");
  addRow("Origins", s.origins.length > 0 ? s.origins.join(", ") : "None (local folder — zero network requests)");
  addRow(
    "Twitch Matchers",
    s.twitchCategories.length > 0 ? s.twitchCategories.join(", ") : "None (manual activation only)",
  );
  addRow("YouTube Activation", "Manual picker by default (optional title auto-match toggle in popup)");
  consentBody.appendChild(metaList);

  if (pending.diff?.changed) {
    const warn = makeEl("div", { className: "consent-diff" });
    warn.appendChild(makeEl("strong", { text: "Origins or stream matchers changed since your last approval:" }));
    if (pending.diff.addedOrigins.length > 0) {
      warn.appendChild(makeEl("p", { text: `Added origins: ${pending.diff.addedOrigins.join(", ")}` }));
    }
    if (pending.diff.removedOrigins.length > 0) {
      warn.appendChild(makeEl("p", { text: `Removed origins: ${pending.diff.removedOrigins.join(", ")}` }));
    }
    if (pending.diff.addedMatchers.length > 0) {
      warn.appendChild(makeEl("p", { text: `Added Twitch matchers: ${pending.diff.addedMatchers.join(", ")}` }));
    }
    if (pending.diff.removedMatchers.length > 0) {
      warn.appendChild(makeEl("p", { text: `Removed Twitch matchers: ${pending.diff.removedMatchers.join(", ")}` }));
    }
    consentBody.appendChild(warn);
  }

  consentConfirmBtn.textContent = pending.isUpdate ? "Approve & Update Pack" : "Approve & Install Pack";
  consentCard.hidden = false;
  consentCard.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

async function notifyPacksChanged(removedPackKey?: string): Promise<void> {
  try {
    await chrome.runtime.sendMessage({
      type: "packs-changed",
      ...(removedPackKey !== undefined ? { removedPackKey } : {}),
    });
  } catch {
    // ignore if background is waking
  }
}

async function stageAndCommitValidatedPack(
  db: PackDatabase,
  opts: {
    packKey: string;
    source: "remote" | "local";
    canonicalUrl: string | null;
    manifest: PackManifestV1;
    bank: PackBankEntry;
    cardCount: number;
    consentedOrigins: readonly string[];
    consentedMatchers: readonly string[];
    manifestBytes: Uint8Array;
    catalogBytes: Uint8Array;
    bankBytes: Uint8Array;
    spatialBytes: Uint8Array | null;
  },
): Promise<InstalledPackRecord> {
  const existing = await db.getPack(opts.packKey);
  const nextGen = (existing?.activeGen ?? 0) + 1;
  const manifestSha = await sha256Hex(opts.manifestBytes);

  const toStage: Omit<StagedBlobEntry, "packKey" | "gen">[] = [
    {
      fileName: "tabletopcv-pack.json",
      bytes: opts.manifestBytes.byteLength,
      sha256: manifestSha,
      blob: new Blob([opts.manifestBytes.slice().buffer], { type: "application/json" }),
    },
    {
      fileName: "catalog.json",
      bytes: opts.catalogBytes.byteLength,
      sha256: opts.manifest.catalog.sha256,
      blob: new Blob([opts.catalogBytes.slice().buffer], { type: "application/json" }),
    },
    {
      fileName: "bank.bin",
      bytes: opts.bankBytes.byteLength,
      sha256: opts.bank.sha256,
      blob: new Blob([opts.bankBytes.slice().buffer], { type: "application/octet-stream" }),
    },
  ];
  if (opts.spatialBytes && opts.bank.spatialSha256) {
    toStage.push({
      fileName: "spatial.bin",
      bytes: opts.spatialBytes.byteLength,
      sha256: opts.bank.spatialSha256,
      blob: new Blob([opts.spatialBytes.slice().buffer], { type: "application/octet-stream" }),
    });
  }

  await db.stagePackFiles(opts.packKey, nextGen, toStage);

  const now = Date.now();
  const totalBytes = toStage.reduce((sum, f) => sum + f.bytes, 0);
  const record: InstalledPackRecord = {
    packKey: opts.packKey,
    source: opts.source,
    canonicalUrl: opts.canonicalUrl,
    packId: opts.manifest.packId,
    displayName: opts.manifest.displayName,
    shortName: opts.manifest.shortName,
    version: opts.manifest.version,
    homepage: safeHomepageHref(opts.manifest.homepage),
    license: opts.manifest.license,
    cardCount: opts.cardCount,
    twitchCategories: [...opts.consentedMatchers],
    consentedOrigins: [...opts.consentedOrigins],
    consentedMatchers: [...opts.consentedMatchers],
    manifest: opts.manifest,
    bank: opts.bank,
    hasSpatial: opts.spatialBytes !== null,
    activeGen: nextGen,
    totalBytes,
    installedAt: existing?.installedAt ?? now,
    updatedAt: now,
    enabled: existing?.enabled ?? true,
  };

  await db.commitPack(record);
  await notifyPacksChanged();
  return record;
}

async function startRemoteInspect(rawUrl: string, existingForUpdate?: InstalledPackRecord): Promise<void> {
  if (busy) return;
  hideConsent();
  setBusy(true);
  setStatus("info", "Inspecting pack manifest over HTTPS (CORS)...");
  try {
    const pre = await preflightRemotePack(rawUrl);
    if (!pre.ok) {
      setStatus("error", `Pack rejected: ${formatIssues(pre.issues)}`);
      return;
    }

    const db = await openPackDb();
    let existing: InstalledPackRecord | null = existingForUpdate ?? null;
    try {
      if (!existing) existing = await db.getPack(pre.packKey);
    } finally {
      db.close();
    }

    const diff = existing
      ? diffConsent(
          { origins: existing.consentedOrigins, twitchCategories: existing.consentedMatchers },
          { origins: pre.consent.origins, twitchCategories: pre.consent.twitchCategories },
        )
      : null;

    const executeRemoteInstall = async (approvedOrigins: readonly string[]): Promise<void> => {
      setBusy(true);
      setStatus("info", "Downloading & SHA-256 verifying pack assets...");
      try {
        const dl = await downloadRemotePackAssets(pre.manifest, pre.bank, {
          onProgress: (stage) => setStatus("info", stage),
        });
        if (!dl.ok) {
          setStatus("error", `Download failed (existing pack unchanged): ${formatIssues(dl.issues)}`);
          return;
        }

        // If an HTTPS redirect resolved to a new origin not yet approved on the Consent Card, re-prompt!
        const redirectDiff = diffConsent(
          { origins: approvedOrigins, twitchCategories: pre.consent.twitchCategories },
          { origins: [...new Set([...approvedOrigins, ...dl.assets.finalOrigins])], twitchCategories: pre.consent.twitchCategories },
        );
        if (redirectDiff.addedOrigins.length > 0) {
          const updatedOrigins = [...new Set([...approvedOrigins, ...dl.assets.finalOrigins])].sort();
          const updatedSummary: ConsentSummary = { ...pre.consent, origins: updatedOrigins };
          setStatus("info", "Redirect resolved to an additional HTTPS origin — please approve before saving.");
          showConsent({
            summary: updatedSummary,
            diff: redirectDiff,
            isUpdate: existing !== null,
            onConfirm: async () => {
              await finalizeRemoteAssets(updatedOrigins, dl.assets);
            },
          });
          return;
        }

        await finalizeRemoteAssets(approvedOrigins, dl.assets);
      } finally {
        setBusy(false);
      }
    };

    const finalizeRemoteAssets = async (
      finalApprovedOrigins: readonly string[],
      assets: { catalogBytes: Uint8Array; bankBytes: Uint8Array; spatialBytes: Uint8Array | null },
    ): Promise<void> => {
      setStatus("info", "Validating binary bank & spatial headers in isolated worker...");
      const parsed = await parsePackInIsolatedWorker({
        expectedMode: "remote",
        manifestBytes: pre.manifestBytes,
        catalogBytes: assets.catalogBytes,
        bankBytes: assets.bankBytes,
        spatialBytes: assets.spatialBytes,
      });
      if (!parsed.ok) {
        setStatus("error", `Pack failed isolated validation (existing pack unchanged): ${formatIssues(parsed.issues)}`);
        return;
      }

      const dbCommit = await openPackDb();
      try {
        const rec = await stageAndCommitValidatedPack(dbCommit, {
          packKey: pre.packKey,
          source: "remote",
          canonicalUrl: pre.canonicalUrl,
          manifest: parsed.manifest,
          bank: parsed.bank,
          cardCount: parsed.cardCount,
          consentedOrigins: finalApprovedOrigins,
          consentedMatchers: pre.consent.twitchCategories,
          manifestBytes: pre.manifestBytes,
          catalogBytes: assets.catalogBytes,
          bankBytes: assets.bankBytes,
          spatialBytes: assets.spatialBytes,
        });
        hideConsent();
        setStatus("ok", `${existing ? "Updated" : "Installed"} "${rec.displayName}" (${rec.cardCount} cards, ${formatBytes(rec.totalBytes)}).`);
      } finally {
        dbCommit.close();
      }
      await renderAll();
    };

    // On an existing remote pack update where NO origin or matcher changed, we still allow the user
    // to confirm once, or if invoked via the Update button with zero origin/matcher changes proceed cleanly.
    if (existingForUpdate && diff && !diff.changed) {
      await executeRemoteInstall(pre.consent.origins);
      return;
    }

    clearStatus();
    showConsent({
      summary: pre.consent,
      diff,
      isUpdate: existing !== null,
      onConfirm: async () => {
        await executeRemoteInstall(pre.consent.origins);
      },
    });
  } finally {
    setBusy(false);
  }
}

async function handleLocalFolderSelected(files: FileList): Promise<void> {
  if (busy || files.length === 0) return;
  hideConsent();
  setBusy(true);
  setStatus("info", "Reading selected local pack folder...");
  try {
    // Map files by their relative path beneath the chosen root folder.
    const fileMap = new Map<string, Blob>();
    let totalPickedBytes = 0;
    for (let i = 0; i < files.length; i += 1) {
      const f = files.item(i);
      if (!f) continue;
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const parts = rel.split("/").filter(Boolean);
      const key = parts.length >= 2 ? parts.slice(1).join("/") : parts[0] ?? f.name;
      fileMap.set(key, f);
      totalPickedBytes += f.size;
    }
    if (totalPickedBytes > MODE_A_PARSE_CEILINGS.maxLocalFolderTotalBytes) {
      setStatus(
        "error",
        `Selected folder (${formatBytes(totalPickedBytes)}) exceeds maximum pack size (${formatBytes(MODE_A_PARSE_CEILINGS.maxLocalFolderTotalBytes)}).`,
      );
      return;
    }

    const foundManifest = resolveLocalPackFiles(fileMap);
    if (!foundManifest.ok) {
      setStatus("error", formatIssues([foundManifest.issue]));
      return;
    }

    const manifestBytes = new Uint8Array(await foundManifest.manifestBlob.arrayBuffer());
    let rawDoc: unknown;
    try {
      rawDoc = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
    } catch (err) {
      setStatus("error", `tabletopcv-pack.json is not valid UTF-8 JSON: ${String(err)}`);
      return;
    }

    const validated = validatePackManifest(rawDoc, {
      expectedMode: "local",
      modelProfile: SUPPORTED_MODEL_PROFILE,
      allowOptInArt: false,
    });
    if (!validated.ok || !validated.manifest) {
      setStatus("error", `Local pack manifest rejected: ${formatIssues(validated.issues)}`);
      return;
    }
    const bankRes = selectPackBank(validated.manifest, SUPPORTED_MODEL_PROFILE);
    if (!bankRes.ok) {
      setStatus("error", formatIssues([bankRes.issue]));
      return;
    }

    const catBlobRes = getLocalAssetBlob(fileMap, validated.manifest.catalog.path, "catalog.path", PACK_LIMITS.catalogBytes);
    if (!catBlobRes.ok) {
      setStatus("error", formatIssues([catBlobRes.issue]));
      return;
    }
    const bankBlobRes = getLocalAssetBlob(fileMap, bankRes.bank.path, "bank.path", PACK_LIMITS.bankBytes);
    if (!bankBlobRes.ok) {
      setStatus("error", formatIssues([bankBlobRes.issue]));
      return;
    }
    let spatialBytes: Uint8Array | null = null;
    if (bankRes.bank.spatialPath) {
      const spBlobRes = getLocalAssetBlob(fileMap, bankRes.bank.spatialPath, "bank.spatialPath", PACK_LIMITS.spatialBytes);
      if (!spBlobRes.ok) {
        setStatus("error", formatIssues([spBlobRes.issue]));
        return;
      }
      spatialBytes = new Uint8Array(await spBlobRes.blob.arrayBuffer());
    }

    const catalogBytes = new Uint8Array(await catBlobRes.blob.arrayBuffer());
    const bankBytes = new Uint8Array(await bankBlobRes.blob.arrayBuffer());

    setStatus("info", "Validating local pack binaries in isolated worker...");
    const parsed = await parsePackInIsolatedWorker({
      expectedMode: "local",
      manifestBytes,
      catalogBytes,
      bankBytes,
      spatialBytes,
    });
    if (!parsed.ok) {
      setStatus("error", `Local pack failed validation: ${formatIssues(parsed.issues)}`);
      return;
    }

    const packKey = `local:${crypto.randomUUID()}`;
    const summary = buildConsentSummary(parsed.manifest, parsed.bank, {
      packKey,
      source: "local",
      canonicalUrl: null,
    });

    clearStatus();
    showConsent({
      summary,
      diff: null,
      isUpdate: false,
      onConfirm: async () => {
        setBusy(true);
        try {
          const db = await openPackDb();
          try {
            const rec = await stageAndCommitValidatedPack(db, {
              packKey,
              source: "local",
              canonicalUrl: null,
              manifest: parsed.manifest,
              bank: parsed.bank,
              cardCount: parsed.cardCount,
              consentedOrigins: [],
              consentedMatchers: summary.twitchCategories,
              manifestBytes,
              catalogBytes,
              bankBytes,
              spatialBytes,
            });
            hideConsent();
            setStatus("ok", `Installed local pack "${rec.displayName}" (${rec.cardCount} cards, ${formatBytes(rec.totalBytes)}).`);
          } finally {
            db.close();
          }
          await renderAll();
        } finally {
          setBusy(false);
        }
      },
    });
  } finally {
    folderInput.value = "";
    setBusy(false);
  }
}

function renderPackCard(pack: InstalledPackRecord): HTMLElement {
  const card = makeEl("article", { className: "pack-card" });

  const top = makeEl("div", { className: "pack-card-top" });
  const titleWrap = makeEl("div");
  titleWrap.appendChild(makeEl("h3", { className: "pack-name", text: pack.displayName }));
  titleWrap.appendChild(
    makeEl("p", {
      className: "pack-sub",
      text: `${pack.packId} · v${pack.version} · ${pack.cardCount} cards · ${formatBytes(pack.totalBytes)} · ${pack.source === "local" ? "Local folder" : "HTTPS"}`,
    }),
  );
  top.appendChild(titleWrap);

  const badge = makeEl("span", {
    className: pack.enabled ? "pill pill-on" : "pill pill-off",
    text: pack.enabled ? "Enabled" : "Disabled",
  });
  top.appendChild(badge);
  card.appendChild(top);

  const details = makeEl("div", { className: "pack-details" });
  if (pack.consentedOrigins.length > 0) {
    details.appendChild(makeEl("p", { text: `Origins: ${pack.consentedOrigins.join(", ")}` }));
  }
  details.appendChild(
    makeEl("p", {
      text:
        pack.twitchCategories.length > 0
          ? `Twitch matchers: ${pack.twitchCategories.join(", ")}`
          : "Twitch matchers: none (manual pick only)",
    }),
  );
  const safeHome = safeHomepageHref(pack.homepage);
  if (safeHome) {
    const p = makeEl("p");
    p.appendChild(document.createTextNode("Homepage: "));
    const a = document.createElement("a");
    a.href = safeHome;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = safeHome;
    p.appendChild(a);
    details.appendChild(p);
  }
  card.appendChild(details);

  const actions = makeEl("div", { className: "pack-actions" });

  const toggleBtn = makeEl("button", {
    className: "btn btn-secondary",
    text: pack.enabled ? "Disable" : "Enable",
  });
  toggleBtn.type = "button";
  toggleBtn.addEventListener("click", () => {
    void (async () => {
      const db = await openPackDb();
      try {
        await db.setPackEnabled(pack.packKey, !pack.enabled);
      } finally {
        db.close();
      }
      await notifyPacksChanged();
      await renderAll();
    })();
  });
  actions.appendChild(toggleBtn);

  if (pack.source === "remote" && pack.canonicalUrl) {
    const updateBtn = makeEl("button", { className: "btn btn-secondary", text: "Check Update" });
    updateBtn.type = "button";
    updateBtn.addEventListener("click", () => {
      void startRemoteInspect(pack.canonicalUrl!, pack);
    });
    actions.appendChild(updateBtn);
  }

  if (isPalworldPack(pack)) {
    const boardcastHref = sanitizeTrustedHttpsUrl(PALWORLD_BOARDCAST_URL);
    if (boardcastHref) {
      const boardcastLink = document.createElement("a");
      boardcastLink.className = "btn btn-quiet-link";
      boardcastLink.href = boardcastHref;
      boardcastLink.target = "_blank";
      boardcastLink.rel = "noopener noreferrer";
      boardcastLink.textContent = "Boardcast Replays ↗";
      actions.appendChild(boardcastLink);
    }
  }

  const removeBtn = makeEl("button", { className: "btn btn-danger", text: "Remove" });
  removeBtn.type = "button";
  removeBtn.addEventListener("click", () => {
    void (async () => {
      const db = await openPackDb();
      try {
        await db.removePack(pack.packKey);
      } finally {
        db.close();
      }
      await notifyPacksChanged(pack.packKey);
      setStatus("ok", `Removed "${pack.displayName}".`);
      await renderAll();
    })();
  });
  actions.appendChild(removeBtn);

  card.appendChild(actions);
  return card;
}

async function renderAll(): Promise<void> {
  const db = await openPackDb();
  let packs: InstalledPackRecord[] = [];
  let usage: { packCount: number; totalPackBytes: number; quotaBytes: number | null; browserUsageBytes: number | null };
  try {
    packs = await db.listPacks();
    usage = await db.getStorageUsage();
  } finally {
    db.close();
  }

  const quotaText = usage.quotaBytes !== null ? ` / ${formatBytes(usage.quotaBytes)} browser quota` : "";
  storageSummaryEl.textContent = `${usage.packCount} user pack(s) · ${formatBytes(usage.totalPackBytes)} stored in IndexedDB${quotaText}`;

  clearEl(packListEl);

  // Always show built-in Toy Game card first.
  const toyCard = makeEl("article", { className: "pack-card pack-card-builtin" });
  const toyTop = makeEl("div", { className: "pack-card-top" });
  const toyTitleWrap = makeEl("div");
  toyTitleWrap.appendChild(makeEl("h3", { className: "pack-name", text: "Toy Card Game (Built-in Demo)" }));
  toyTitleWrap.appendChild(makeEl("p", { className: "pack-sub", text: "builtin:toy-game · 20 synthetic cards · Apache-2.0 · 100% offline" }));
  toyTop.appendChild(toyTitleWrap);
  toyTop.appendChild(makeEl("span", { className: "pill pill-builtin", text: "Built-in" }));
  toyCard.appendChild(toyTop);
  const toyActions = makeEl("div", { className: "pack-actions" });
  const openToy = makeEl("button", { className: "btn btn-primary", text: "Test on Toy Table" });
  openToy.type = "button";
  openToy.addEventListener("click", () => {
    void chrome.runtime.sendMessage({ type: "open-toy-table" });
  });
  toyActions.appendChild(openToy);
  toyCard.appendChild(toyActions);
  packListEl.appendChild(toyCard);

  if (packs.length === 0) {
    packListEl.appendChild(
      makeEl("p", {
        className: "empty-note",
        text: "No external packs installed yet. Paste an HTTPS pack URL above, browse tabletop.cv/packs, or load a local folder.",
      }),
    );
    return;
  }

  for (const pack of packs) {
    packListEl.appendChild(renderPackCard(pack));
  }
}

inspectUrlBtn.addEventListener("click", () => {
  void startRemoteInspect(urlInput.value);
});

installPalworldPresetBtn.addEventListener("click", () => {
  urlInput.value = PALWORLD_HOSTED_PACK_URL;
  void startRemoteInspect(PALWORLD_HOSTED_PACK_URL);
});

urlInput.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    void startRemoteInspect(urlInput.value);
  }
});

folderInput.addEventListener("change", () => {
  if (folderInput.files) {
    void handleLocalFolderSelected(folderInput.files);
  }
});

toyBtn.addEventListener("click", () => {
  void chrome.runtime.sendMessage({ type: "open-toy-table" });
});

consentConfirmBtn.addEventListener("click", () => {
  const current = pendingConsent;
  if (!current || busy) return;
  void current.onConfirm();
});

consentCancelBtn.addEventListener("click", () => {
  hideConsent();
  setStatus("info", "Installation cancelled.");
});

// Boot: sweep any interrupted staging blobs, render list, and inspect ?install= handoff if present.
void (async () => {
  const db = await openPackDb();
  try {
    await db.sweepOrphanBlobs();
  } finally {
    db.close();
  }
  await renderAll();

  const installParam = new URLSearchParams(window.location.search).get("install");
  if (installParam) {
    urlInput.value = installParam;
    await startRemoteInspect(installParam);
  }
})();
