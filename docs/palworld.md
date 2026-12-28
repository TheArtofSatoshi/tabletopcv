<!-- SPDX-License-Identifier: Apache-2.0 -->

# Palworld Official Card Game Support

This fork extends TabletopCV with first-class support for the **Palworld Official Card Game**
(English + Japanese bilingual recognition, landscape Structure handling, rich Chrome extension
tooltips with PalworldCenter links, and a live OBS broadcast & match tracker).

## 1. Export the bilingual catalog & build a verified Game Pack

Point `tabletopcv palworld build-pack` at your local PalworldCenter seed data and card images
plus the pinned universal `v0.20.0` ONNX weights (all generated files stay outside git):

```bash
export WEIGHTS="$HOME/Downloads/cardvision-weights"
export PALWORLD="$HOME/Downloads/palworld-tcg"

tabletopcv fetch-weights "$WEIGHTS"

tabletopcv palworld build-pack \
  --source /path/to/palworldcenter.com \
  --weights "$WEIGHTS" \
  --out "$PALWORLD" \
  --hosted-base-url https://palworldcenter.com/packs/palworld/ \
  --overwrite
```

For public tournament/broadcast packs where watermarked `"NOT FOR TOURNAMENT USAGE"` demo cards
(`PROMO-NFS-*`) should not appear in tooltips, pass `--no-prototypes` (`ESOUL-001` covers the
basic vortex Soul card with 0.998 cosine identity).

What this builds:

- **`catalog.json`** (`"identity": "printing"`): exports all EN + JP cards, links parallels
  (`SR`/`SP`/`TSR`/`TSP`/`OSR`/`SSP`/`SSS`), reprints, all Soul variants, matching demo
  prototypes, and all JP printings (including `PR2026-JP` promos via two-pass JP base matching)
  onto their canonical EN base cards while keeping mechanically distinct same-name cards separate.
  Marks `structure` cards as `kinds.landscape` and stores clean formatted rules text, Cost, Power,
  Durability, Strike, Elements, Work Suitability, Lucky/Quick flags, Japanese names, and
  PalworldCenter links in each card's `extra` object.
- **`release/`**: pinned universal `v0.20.0` quad detector + DINOv2-Small recognizer, compact
  binary `bank.bin` (`CVBANK\0\x01`), multi-scale `spatial.bin` (`CVSPAT\0\x02`), and calibrated
  Palworld accept thresholds (`tau: 0.68`, `delta: 0.06`, `rotationRetry: true`) tuned jointly on
  synthetic tabletop scenes and real YouTube tournament footage to prevent sideways early exits on
  landscape Structure cards, upside-down `look=0` false early exits, and dark-rectangle matches
  against dark promo Soul cards.
- **`palworld-pack/`** & **`palworld-pack-hosted/`**: verified portable Game Pack v1
  (`tabletopcv-pack.json`) bundles with Palworld Twitch categories and YouTube title matchers.

Re-pinning thresholds, updating catalog identity links, or subsetting (`--no-prototypes`,
`--region en`) without re-embedding unchanged images takes a few seconds with `--reuse-bank`:

```bash
tabletopcv palworld build-pack \
  --source /path/to/palworldcenter.com \
  --weights "$WEIGHTS" \
  --out "$PALWORLD" \
  --hosted-base-url https://palworldcenter.com/packs/palworld/ \
  --reuse-bank --overwrite
```

## 2. Hosting the pack on `palworldcenter.com`

Copy `$PALWORLD/palworld-pack-hosted/` into `palworldcenter.com/public/packs/palworld/` so the
manifest is served at `https://palworldcenter.com/packs/palworld/tabletopcv-pack.json`.

The extension fetches remote packs in CORS mode (`mode: "cors"`, `credentials: "omit"`) and
requires `Access-Control-Allow-Origin: *` on the manifest and asset files. In a Next.js
standalone deployment (`next.config.ts` + `src/middleware.ts`):

1. Add CORS + caching rules in `next.config.ts` `headers()`:
   ```ts
   {
     source: "/packs/:path*",
     headers: [
       { key: "Access-Control-Allow-Origin", value: "*" },
       { key: "Cache-Control", value: "public, max-age=300, stale-while-revalidate=86400" },
     ],
   },
   {
     source: "/packs/:game/:file(.*\\.(?:bin|json))",
     headers: [
       { key: "Access-Control-Allow-Origin", value: "*" },
       { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
     ],
   },
   ```
   *(Serve `tabletopcv-pack.json` with a short TTL like `max-age=300` so pack updates roll out
   quickly, while content-addressed or versioned `bank.bin` / `spatial.bin` can use longer caching.)*
2. Exclude `packs/` from `src/middleware.ts`'s `config.matcher` negative lookahead (alongside
   `_next/static` and `_next/image`) so `.bin` and `.json` pack downloads bypass app middleware.
3. Whenever new sets (e.g. `EBP03`, `ETD05`, promos) land in `src/db/seeds/`, rerun
   `tabletopcv palworld build-pack --no-prototypes --hosted-base-url https://palworldcenter.com/packs/palworld/ --overwrite`
   and copy the updated `palworld-pack-hosted/` folder into `public/packs/palworld/`.

## 3. Benchmark & calibrate on Palworld scenes

Generate synthetic Palworld tabletop scenes (landscape Structures, rested Souls, Pals with dice,
foils, EN + JP cards) and run the per-kind/language benchmark and `tau`/`delta` calibration:

```bash
tabletopcv make-composites --catalog "$PALWORLD/catalog.json" \
  --art /path/to/palworldcenter.com/public/images/cards \
  --out "$PALWORLD/scenes" --n 24 --seed 42 --split val --closeups 0.15

tabletopcv palworld benchmark \
  --release "$PALWORLD/release/release.json" \
  --spatial "$PALWORLD/release/spatial.json" \
  --scenes "$PALWORLD/scenes" --max-wrong 0.01
```

Reference measurements at calibrated `tau=0.68, delta=0.06` (universal `v0.20.0`, 1-view DINOv2
bank + `spatial.bin` v2):

- **Synthetic 24-scene val set (180 events):** global `60.56%` named right / `0.91%` wrong of
  shown; `+spatial.bin` `67.22%` named right / `1.63%` wrong of shown.
- **Real YouTube gameplay (40 frames across two 720p matches, 421 detected faces):**
  - `49VOLfzLulo` (195 faces): `72.3%` named global, `77.4%` named `+spatial` (upside-down
    opponent cards rescued via `look=2` at `0.85+`; `0` dark-rectangle false positives).
  - `CwfKePkDAHA` (226 faces): `83.6%` named global, `86.3%` named `+spatial` (`0` `SOUL-000`
    false positives; landscape `Wooden Wall` recognized at `0.82–0.87`; `94.6%` named with `11/11`
    canonically stable tracks on a 20 s 1 fps `--board-graph --bidirectional` clip).

## 4. Chrome Extension (`extension/`)

Build the unpacked Chrome MV3 extension with the universal `v0.20.0` weights:

```bash
(cd browser && npm ci && npm run build)
(cd extension && npm ci && node scripts/build.mjs --weights-dir "$WEIGHTS")
```

Load `extension/dist/` via `chrome://extensions` → **Developer mode** → **Load unpacked**. Click
**Install Palworld TCG Pack** in the toolbar popup (or the `palworldcenter.com` preset in **Manage
Packs**) to inspect and approve the hosted pack through the Consent Card, or load
`$PALWORLD/palworld-pack/` offline from disk.

Palworld enhancements in the extension:

- **One-click hosted pack install:** popup & Pack Manager quick-install buttons route
  `https://palworldcenter.com/packs/palworld/tabletopcv-pack.json` through the standard HTTPS +
  SHA-256 + Consent Card flow (zero silent installs, strict YouTube/Twitch-only `host_permissions`).
- **Rich Card Inspector tooltip:** color-coded accent bar, optional HTTPS-allowlisted card art
  preview (landscape aspect for Structures, portrait for Pals/Gears/Events/Souls), Cost/Power/
  Durability/Strike/Lucky/Quick pills, Elements, Work Suitability, JP subtitle, and formatted rules
  text (100% safe DOM construction, zero `innerHTML`).
- **PalworldCenter.com links:** the toolbar popup records recently hovered cards with direct
  links to their PalworldCenter card pages and supports 1-click pack install handoffs from
  `https://palworldcenter.com/*`.
- **Stream matching:** automatic activation on Twitch (`Palworld Official Card Game`, `Palworld`),
  1-click YouTube title suggestion banner (`Palworld TCG`, `パルワールド カードゲーム`), and an
  opt-in YouTube title auto-activation toggle.

## 5. Live Match & OBS Broadcast Tracker (`examples/palworld-tracker/`)

Start the live match tracker & OBS Browser Source overlay against your Palworld release:

```bash
node examples/palworld-tracker/serve.mjs \
  --release "$PALWORLD/release" \
  --images /path/to/palworldcenter.com/public/images/cards
```

Open `http://127.0.0.1:8766/` for the full operator desk (live camera/capture card, video/photo
input, quad-aware P1/P2 Standing & Rested Soul and Pal tracking, landscape Structures, Deck
counters, Day/Night toggle, live per-player inferred decklists with **Copy Text** and one-click
**PalworldCenter `PWC.` Deck Builder** import links, Featured Card Spotlight, clickable
Play-by-Play VOD seeking, and Timeline JSON export), or add `http://127.0.0.1:8766/?transparent=1`
as a transparent OBS Browser Source.

## 6. Palworld Boardcast — Synchronized Replays & Fork-to-Play

Turn any recorded Palworld match video into a synchronized **Boardcast** replay dashboard
(side-by-side YouTube/MP4 stream + interactive digital mirror board + clickable Turn scrubber +
per-turn **`Fork Turn → Play vs Bot`** links into `palworldcenter.com/play/local?fork=PWCF...`):

```bash
# 1. Run bidirectional BoardGraph tracking on sampled match frames
tabletopcv infer match-frames/ \
  --release "$PALWORLD/release/release.json" \
  --spatial "$PALWORLD/release/spatial.json" \
  --board-graph --bidirectional > match.jsonl

# 2. Segment turns and encode per-turn PWCF. fork codes + PWC. inferred decklists
tabletopcv palworld boardcast \
  --jsonl match.jsonl \
  --catalog "$PALWORLD/release/catalog.json" \
  --out "$PALWORLD/boardcast.json" \
  --youtube-id CwfKePkDAHA \
  --title "Palworld OCG Feature Match" \
  --split horizontal

# 3. Preview locally in the standalone Boardcast Replay Dashboard (/boardcast)
node examples/palworld-tracker/serve.mjs \
  --release "$PALWORLD/release" \
  --images /path/to/palworldcenter.com/public/images/cards \
  --boardcast "$PALWORLD/boardcast.json"
```

Open `http://127.0.0.1:8766/boardcast` (or upload `boardcast.json` directly on
`https://palworldcenter.com/play/boardcast`) to flip between turns, inspect cards on the digital
mirror board, and click **Fork Turn as P1 / P2** to take over any tournament turn against
PalworldCenter's AI bot.
