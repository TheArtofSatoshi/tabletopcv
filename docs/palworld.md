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

What this builds:

- **`catalog.json`** (`"identity": "printing"`): exports all EN + JP cards, links parallels
  (`SR`/`SP`/`TSR`/`TSP`/`OSR`/`SSP`/`SSS`), reprints, all Soul variants, and JP printings
  onto their canonical EN base cards while keeping mechanically distinct same-name cards separate.
  Marks `structure` cards as `kinds.landscape` and stores clean formatted rules text, Cost, Power,
  Durability, Strike, Elements, Work Suitability, Lucky/Quick flags, Japanese names, and
  PalworldCenter links in each card's `extra` object.
- **`release/`**: pinned universal `v0.20.0` quad detector + DINOv2-Small recognizer, compact
  binary `bank.bin` (`CVBANK\0\x01`), multi-scale `spatial.bin` (`CVSPAT\0\x02`), and calibrated
  Palworld accept thresholds (`tau: 0.60`, `delta: 0.06`, `rotationRetry: true`) to prevent
  sideways early exits on landscape Structure cards and false matches against Soul art variants.
- **`palworld-pack/`** & **`palworld-pack-hosted/`**: verified portable Game Pack v1
  (`tabletopcv-pack.json`) bundles with Palworld Twitch categories and YouTube title matchers.

Re-pinning thresholds or regenerating packs without re-embedding unchanged images takes a few
seconds with `--reuse-bank`:

```bash
tabletopcv palworld build-pack \
  --source /path/to/palworldcenter.com \
  --weights "$WEIGHTS" \
  --out "$PALWORLD" \
  --hosted-base-url https://palworldcenter.com/packs/palworld/ \
  --reuse-bank --overwrite
```

## 2. Benchmark & calibrate on Palworld scenes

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

## 3. Chrome Extension (`extension/`)

Build the unpacked Chrome MV3 extension with the universal `v0.20.0` weights:

```bash
(cd browser && npm ci && npm run build)
(cd extension && npm ci && node scripts/build.mjs --weights-dir "$WEIGHTS")
```

Load `extension/dist/` via `chrome://extensions` → **Developer mode** → **Load unpacked**, open
**Manage Packs**, and load `$PALWORLD/palworld-pack/` (or install by HTTPS URL from
`palworldcenter.com`).

Palworld enhancements in the extension:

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

## 4. Live Match & OBS Broadcast Tracker (`examples/palworld-tracker/`)

Start the live match tracker & OBS Browser Source overlay against your Palworld release:

```bash
node examples/palworld-tracker/serve.mjs \
  --release "$PALWORLD/release" \
  --images /path/to/palworldcenter.com/public/images/cards
```

Open `http://127.0.0.1:8766/` for the full operator desk (live camera/capture card, video/photo
input, P1/P2 Base Pals / Standing & Rested Souls / landscape Structures / Deck counters / Day &
Night toggle / decklist prior / Featured Card Spotlight / Play-by-Play feed / Timeline JSON
export), or add `http://127.0.0.1:8766/?transparent=1` as a transparent OBS Browser Source.
