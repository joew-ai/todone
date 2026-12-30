# Field Companion Pixel-Art Pipeline

Status: working pipeline and generated starter assets. This supersedes the earlier layered-SVG
character-art direction in the Field Companion plans. The product rules in
[`../ux/field-companion-design-plan.md`](../ux/field-companion-design-plan.md) and
[`../architecture/field-companion-technical-plan.md`](../architecture/field-companion-technical-plan.md)
still apply.

Reference guide: [How to Make Real Pixel Art Games with AI](https://mopan.ai/blog/how-to-make-real-pixel-art-games-with-ai).
The rules below translate that guide into concrete numbers for Todone.

## What was generated

- **5 species:** Fox, Kaiju, Cat, Dog, Bison.
- **4 coats per species:** 20 color variants, all from one 48-color palette.
- **4 outfits per species:** Trail bandana, Camp beanie, Pine scarf, No outfit.
- **3 frame-by-frame animations:** `idle` (4 frames), `greet` (4 frames), `dance` (6 frames).
- **16 variants per species × 14 frames = 224 frames per species; 1,120 frames total.**
- **Native cell:** 72×72 pixels, containing a roughly 56–62 px tall character plus a 4 px safety
  margin on every side. This preserves the article's recommended 48–64 px character readability
  while leaving room for jump frames without clipping.
- **Palette:** `Field Companion 48`, a strict 48-color palette with hue-shifted ramps. No partial
  alpha, antialiasing, gradients, or off-palette pixels.

### Outputs

```
shared/pet/
  palette.json                         # 48 named colors and coat ramps
  rigs.json                            # saved proportion profile per species
  starterMetadata.json                 # starter pet names/greetings/stamps/dance
  uiColorTones.json                    # UI tonal ramps used by the mockup
  web-catalog.js                       # generated catalog of all starter + custom packs for the mockup
  packs/<species>/pixel/
    spritesheet.png                    # all 16 variants × 3 animation rows
    manifest.json                      # exact atlas coordinates, durations, variants, rig, loop flags
scripts/pets/
  generate_pixel_pets.py               # deterministic generator + validator + preview exporter
  pet_tuner.py                         # localhost-only tuning + studio server
  pet_tuner.html                       # proportion tuner UI (no external assets)
  pet_studio.html                      # declarative Character Studio + AI harness UI
  character_kit.py                     # declarative character schema/validator/renderer/exporter
  tuner_studio.py                      # OpenRouter harness + studio API helpers
shared/pet/characters/
  _template.json                       # editable starter template for new pets
docs/ux/references/pixel-pets/
  lineup.png                           # five default characters at 4×
  colors.png                           # per-species coat variants at 2×
  outfits.png                          # all species × outfits at 2×
  animations-idle.png
  animations-greet.png
  animations-dance.png
  <species>-<anim>.gif                 # loop previews, 4× nearest-neighbor
```

Atlas layout is deterministic: each variant occupies three rows (idle, greet, dance), with columns
matching frame order. The manifest carries every frame's pixel rectangle and duration; runtime code
should consume the manifest rather than hard-code offsets.

## The rules we enforced

From the article's eight principles:

1. **One grid.** Every character and frame is drawn on a 72×72 art-pixel cell. Nothing is
   antialiased or resampled. The UI must show sprites at whole-number scales only (1×, 2×, 3×, 4×)
   with nearest-neighbor rendering (`image-rendering: pixelated`). No rotated/stretched sprites.
2. **Crisp scaling.** The generator writes native pixels; preview PNGs/GIFs use exact integer
   scaling. Runtime must not use bilinear filtering or fractional CSS scale.
3. **One palette.** All art uses the 48 colors in `shared/pet/palette.json`. Shadows on each ramp
   lean toward plum/brown; lights lean toward warm yellow. No colors outside the palette.
4. **One light, top-left.** Shading is built from flat clusters, never gradients or pillow shading.
   Outlines are selective: lighter `ink2` on top/left edges, darker `ink0` on bottom/right edges.
5. **Depth from layers.** Sprites are hard-edged transparent assets; the host UI supplies the
   paper/perch background and optional hard pixel shadow separately. No background is baked in.
6. **Motion in whole pixels.** Animations are explicit drawings with per-frame durations. There is
   no tweening, scaling, rotation, or opacity fade. Key poses hold longer (for example the dance
   settle and apex frames) to give weight. The runtime swaps frames on timers.
7. **Generated art on the grid.** AI image output is never shipped directly. If image generation is
   used, it is for concept/reference sheets; production pixels are traced/redrawn onto the 72×72
   grid, snapped to the 48 palette, hardened to 0/255 alpha, and cleaned of stray pixels. Our
   current starter pack is generated entirely by the deterministic pixel rig in
   `scripts/pets/generate_pixel_pets.py`.
8. **Rules as numbers.** The brief below is the contract; adjectives like “pixel art” are not
   enough.

### Numeric brief

- Cell: **72×72 art pixels**; character height ~56–62 px, feet baseline y=64, 4 px minimum margin.
- Camera/presentation: whole-number nearest-neighbor scale; no blur; no mixels.
- Palette: **Field Companion 48** (see `shared/pet/palette.json`); no extra colors.
- Light: top-left; flat color clusters; selective two-tone outlines; no gradients.
- Character scale: 1× at 72 px, 2× at 144 px, 3× at 216 px, 4× at 288 px.
- Animation: frame-by-frame; durations stored in milliseconds in each manifest.
- Avoid: antialiasing, soft shadows, dither gradients, glow, mixed-resolution overlay art, painted
  text in sprites, flipped/rotated frames generated by transforms, and off-palette color.

## Motion design

Each species has a distinct dance personality:

- **Fox / Dog — hop:** wind-up crouch, takeoff, apex with tucked legs, descent, squash landing,
  settle.
- **Cat — sway:** side-to-side weight shift, light hop, paw gesture, return to crossed paws.
- **Kaiju / Bison — stomp:** crouch, lift, heavy arms-up apex, wide landing, rebound, settle.

`idle` is a breathing/blink loop; `greet` is a wave loop; `dance` plays once and settles. Frame
durations are explicit in the manifests:

- Idle: `520, 220, 460, 160 ms` (blink held briefly).
- Greet: `180, 180, 180, 220 ms`.
- Dance: 6 frames, 100–230 ms each, key landing/settle poses held longer.

A complete dance is about 0.8 seconds, matching the Field Companion completion feedback window.
Greeting/header playback should return to `idle`; the confirmed completion should play `dance` once
at the assignee's header while the card stamp animates.

## How the generator works

The current starter pets are drawn by a small pixel rig rather than an image model:

- `Sprite` rasterizes only whole-pixel polygons/ellipses/lines onto a 72×72 grid with no
  antialiasing. Shapes receive a selective outline (lit top-left vs shadow bottom-right).
- Each species has a drawing function with a shared pose vocabulary (body bob, head offset, arm
  poses, leg spread, tail offset, blink, open mouth). Frames are whole-pixel poses, not transforms.
- Coat variants are strict palette swaps of semantic `coat0..3` slots, so the same pixels produce
  every color variant without redrawing. Outfits are additional pixel layers drawn at the same
  anchors.
- Per-species proportions from `shared/pet/rigs.json` transform all drawing coordinates before
  rasterization: global width, height around the baseline, leg/feet stance, and head width.
- 16 variants × 14 frames per species are composed into one atlas and one JSON manifest.
- Every frame is validated: 72×72, hard alpha only, all opaque pixels present in the 48-color
  palette, and no content touching cell edges. The generator fails on violations.

Run from the repository root:

```sh
python3 scripts/pets/generate_pixel_pets.py
```

This regenerates the palette JSON, every species atlas/manifest, contact sheets, and GIFs. It has no
external dependencies beyond Python and Pillow (already available in this workspace).

### Tuning proportions locally

Proportions live in `shared/pet/rigs.json` and are baked into every atlas/manifest. The current
profiles slim the first-pass sprites (Fox/Cat/Dog narrower, Kaiju/Bison sturdy but less squat).

```sh
python3 scripts/pets/pet_tuner.py
# open http://127.0.0.1:8765/ — Ctrl+C to stop
```

The server binds only to `127.0.0.1` and provides two workspaces:
- `/` — proportion tuner for the five starter pets.
- `/studio` — **Character Studio** for data-driven custom pets (see
  [`character-studio.md`](character-studio.md)): create an animal from the template or with the
  OpenRouter harness, tune every parameter/color/emotion/outfit, preview animation frames, save
  `shared/pet/characters/<id>.json`, and regenerate its pack. The harness is server-side only and
  reads `OPENROUTER_API_KEY` from `.env.local`/environment; a valid key is optional for manual
  editing.

The starter proportion tuner provides:

- **Width:** narrows/widens the entire character around its center.
- **Height:** scales height around the feet baseline.
- **Stance width:** spreads/narrows just the legs and feet.
- **Head width:** widens/narrows the head/ears relative to the body.
- Saved vs. tuning previews side by side at 1×/2×/3×/4×, with coat/outfit previews.
- Frame scrubbing and frame-by-frame playback for `idle`, `greet`, and `dance`.
- **Save rig:** writes the profile to `shared/pet/rigs.json`.
- **Reset to saved / Use generator defaults:** revert drafts without touching saved values.
- **Regenerate atlases, sheets & GIFs:** runs the generator after saved changes; reload the mockup.

The tuner applies proportion transforms to vector coordinates *before* rasterizing to the 72×72
grid, so there is still no CSS scaling, fractional scaling, or mixing of pixel sizes. The saved
rig values are recorded in each `pixel/manifest.json` for auditability.

## Image-generation pipeline

Use image generation for exploration and reference sheets, not as the runtime source of truth. The
goal is consistency: one style sentence, the same approved first asset as a reference, and the same
cleanup pass for every new character.

### Stage 1 — Character concept sheet

1. Start from the numeric brief and reuse the exact style block in
   [`image-generation-prompts.md`](image-generation-prompts.md) word for word.
2. Attach the approved `docs/ux/references/pixel-pets/lineup.png` (and the relevant existing
   character sheet if a new outfit/pose is being explored) as a **style reference**.
3. Generate one character at a time. Ask for a neutral 3/4 standing view, clean silhouette, flat
   fills, top-left light, selective dark outline, and no text/background clutter. Do not ask the
   model to produce the final sprite sheet or 14 animation frames in one image.
4. Review candidates against the five starter pets for: head/face readability, eye/mouth language,
   proportion consistency, line weight, palette family, and overall detail restraint.
5. Pick one approval candidate and record the prompt/model/seed/reference in the pack brief.

### Stage 2 — Reference expansion

Using the approved character sheet as an image reference or image-to-image input (not a fresh
text-only prompt), generate:

- one pose/outfit reference per outfit, and
- a small neutral pose sheet for the required animations.

The model can suggest the jump/wave shapes, but the approved result is redrawn on the fixed 72×72
grid. If the image model cannot preserve character details, stop and keep the approved sheet; use
the generator rig to author the missing frames.

### Stage 3 — Snap, clean, and build the pixel master

AI images imitate chunky pixels with varying cell sizes and hundreds of colors. To make real pixel
art:

1. Identify the natural pixel density of the chosen image and map it to a 72×72 cell with consistent
   margins. Do not crush a detailed image into too small a character.
2. Quantize to the **48-color palette** (nearest palette color by value, not average across cells).
3. Use the most common color per grid cell, not the average, so edges stay crisp and no new colors
   are invented.
4. Make alpha binary (0 or 255); remove antialiased fringe and stray isolated pixels.
5. Clean the selective outline so the top-left side is lighter than the bottom-right side; unify
   eyes, nose/mouth, and line weight with the starter set.
6. Reproduce the approved character in the generator rig (or trace clean pixel layers) so every
   coat swap, outfit overlay, and animation frame stays editable and consistent. Do not use a
   raster AI image as the shipped sprite.
7. Run the generator and inspect contact sheets plus GIFs at 1×, 2×, and 4×. Check side-by-side with
   the starter lineup and in grayscale. Only approve when it reads clearly at 72 px and the
   silhouette/face survives at small sizes.

If a stronger image generator with reference-image/character consistency becomes available, use it
for stage 1–2; the runtime format and acceptance gates stay unchanged. No paid image-generation
service is required to run the current pipeline.

## Adding a new pet or theme

1. Open `/studio` and click **+ New pet** (or Import JSON). Edit identity/parameters/colors/
   emotions/outfits/animations manually, or use the OpenRouter harness for shape-level changes in
   natural language.
2. Ask for new tunable features explicitly, e.g. “add a `collar_fluff` parameter controlling the
   collar tufts”; the validator/renderer support safe arithmetic expressions and auto-generated
   sliders for any new parameter.
3. Preview idle/greet/dance frames and emotions; save the character JSON, then Regenerate pack.
4. For a fully code-defined special case (like the starter five), the legacy `draw_<species>` rig
   path still exists in `generate_pixel_pets.py`; new pets should normally use Character Studio
   JSON instead.
5. Review the pack at 1×/2×/4× and side-by-side with the starter lineup; check palettes/edge bounds
   and palette validity. Run the existing test/format checks.
6. Ship packs statically with the app; there is no runtime upload or external fetch.

A kid's drawing enters the same process: an adult/developer turns the approved sketch into a
reference, then into the pixel rig/pack and runs the validator.

## Runtime integration notes

- Render at whole-number scales with `image-rendering: pixelated` (or equivalent nearest-neighbor
  setting). Do not apply CSS transforms that scale/rotate sprites; step animation frames instead.
- Use the manifest's frame rectangles, durations, and loop flags. The runtime should hold each key
  frame for its duration, not run a uniform timer at a guessed FPS.
- Keep the UI shadow/background separate from sprite pixels. If a pixel shadow is wanted, draw it
  on the same 72×72 grid as a separate hard-edged asset or CSS step, never a blurred/translucent
  radial gradient over the sprite.
- The 72×72 cell intentionally includes safe padding for jump frames; do not crop atlas frames.
- Merged profile/pet color still uses the coat ramp mapping in `palette.json` and the pack
  manifests; `stone` is now the Cat default coat, and no separate profile-color picker is needed.
- The interactive mockup (`docs/ux/references/field-companion.html`) now consumes these atlases
  directly with manifest-timed frame stepping, 2× header/studio sprites, and 1× pixel head crops for
  avatars, card marks, and the species picker.
