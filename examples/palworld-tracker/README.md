<!-- SPDX-License-Identifier: Apache-2.0 -->

# Palworld TCG Live Match & Broadcast Tracker (`@tabletopcv/core`)

Live OBS broadcast overlay, tabletop match state tracker, and offline VOD timeline extractor
purpose-built for the **Palworld Official Card Game** on top of `@tabletopcv/core` and
`@tabletopcv/core/experimental` (`BoardGraph` + `CardAppearanceScanner`).

## What it tracks

- **Two-player Palworld tabletop zones (`zones.ts`):** Base (Pals up to 5 + landscape Structures
  + Gears), Soul Area, Graveyard, and Deck piles for Player 1 & Player 2, generating soft
  `ZonePrior[]` hints directly for `BoardGraph`.
- **Standing vs. Rested orientation:** Automatically distinguishes Standing vs. Rested Pals,
  landscape Structures (horizontally upright, vertically rested), and **Standing (ready) vs.
  Rested (spent) Soul economy**.
- **Structure assignment:** Spatially links Pals positioned beside/on a landscape Structure.
- **Featured Card Spotlight & OBS HUD (`overlay.html` / `overlay.ts`):** Live card art, Cost,
  Power/Durability, Strike, Elements, Work Suitability, Lucky ☆ / Quick ⚡ badges, formatted rules
  text, PalworldCenter link, Day/Night toggle, Deck remaining counters, and `?transparent=1`
  transparent OBS Browser Source mode.
- **Decklist soft prior (`parsePalworldDecklist`):** Paste a 50-card Main + 10-card Soul decklist
  to boost recognition under sleeves, glare, and occlusion without blocking off-list cards.
- **Offline VOD Match Timeline (`vod-timeline.ts`):** Uses `BoardGraph.consolidateBidirectional()`
  to backfill occluded frames and export `FrameEvidenceV1` + reconstructed Palworld play-by-play
  events (`pal_deployed`, `structure_built`, `gear_played`, `event_cast`, `card_rested`,
  `card_stood`, `soul_economy_changed`, `card_left_board`).

## Quick run

Build the Palworld bilingual release first:

```bash
tabletopcv palworld build-pack \
  --source /path/to/palworldcenter.com \
  --weights "$HOME/Downloads/cardvision-weights" \
  --out "$HOME/Downloads/palworld-tcg"
```

Then start the live overlay / OBS Browser Source server:

```bash
node examples/palworld-tracker/serve.mjs \
  --release "$HOME/Downloads/palworld-tcg/release" \
  --images /path/to/palworldcenter.com/public/images/cards
```

Open `http://127.0.0.1:8766/` in Chrome or add `http://127.0.0.1:8766/?transparent=1` as an OBS
Browser Source.
