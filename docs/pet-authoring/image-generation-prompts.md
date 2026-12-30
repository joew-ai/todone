# Pixel Pet Image-Generation Prompts

Use these prompts only for concept/reference exploration. Approved results must be snapped to the
72×72 grid and redrawn/cleaned in the pixel rig before shipping. Reuse the **style block** and the
golden lineup reference exactly; do not re-describe the style loosely for each pet.

## Locked style block

```text
Pixel art character for a warm family-friendly nature-camp game. One single full-body
anthropomorphic animal, standing upright in a relaxed three-quarter view, centered on a plain
warm cream background. Flat vector-like pixel clusters on a strict 72×72 art-pixel grid, chunky
readable silhouette, face readable at 72 pixels tall, ~56–62 pixels tall with generous margin.
Selective two-tone outline: warm lighter plum on the top-left lit edges, dark plum-brown on the
shadow edges. Light from the top left only; flat color fills and a few clean shadow/highlight
clusters, no gradients, no anti-aliasing, no soft shading, no pillow shading, no dithering.
Strict 48-color palette: warm cream/paper, deep plum ink, ember orange, fern green, harbor blue,
dusk purple, cedar brown, marigold gold, berry pink, teal/rust/saffron outfit accents. No text,
no logo, no watermark, no ground scene, no UI, no extra characters. Retro 16-bit RPG sprite
energy, handmade and intentional, not glossy 3D, not anime, not generic emoji, not photorealistic,
not high-resolution chibi illustration.
```

Important: image models usually imitate pixel-art *look* with inconsistent cell sizes and too many
colors. The numeric brief and reference image improve consistency, but the output is still a
reference. Never skip the grid/palette/alpha cleanup.

## Character concept sheet

Replace the bracketed fields; keep the style block at the top word for word.

```text
[LOCKED STYLE BLOCK]

Character: [SPECIES], [THEME] theme. Personality: [two or three words, e.g. steady and gentle].
Silhouette: [key readable shape features]. Face: [eyes/expression/mouth]. Signature detail:
[stamp motif or small accessory]. Default coat: [color ramp name]. Outfit idea: [one outfit].
Composition: single character centered, full body, neutral standing pose, no crop, no ground
shadow, no other objects. Generate one character only. The exact palette must come from the
attached reference.
```

Attach `docs/ux/references/pixel-pets/lineup.png` (and, when refining an existing character, its
approved sheet) as a style/character reference. Generate several candidates; choose one for the
pack brief. Do not generate the final spritesheet in one request.

## Pose / expression reference

Use the approved character image as an input reference (image-to-image/reference edit), not a fresh
text-only prompt.

```text
[LOCKED STYLE BLOCK]

Use the attached approved [SPECIES] character sheet as the exact character reference. Keep the
same silhouette, face, proportions, palette, outline, and top-left light. Redraw this character in
[POSE: idle / wave / hop / crouch / jump / landing / stomp / sway]. Single full-body character,
centered, same scale as the reference, plain cream background, no text, no extra props.
```

Generate one pose per request. If the reference model drifts, throw the result away and use the
approved sheet plus the pixel rig instead.

## Outfit / theme reference

```text
[LOCKED STYLE BLOCK]

Use the attached approved [SPECIES] character sheet as the exact character reference. Show the same
character wearing [OUTFIT NAME] in the [THEME] theme. Keep the outfit readable at 72 pixels tall:
[specific shapes, anchor positions, and one accent color]. Same pose, scale, palette, outline, and
top-left light as the reference. No text, no extra props, no change to the character's body or face.
```

## Post-generation cleanup checklist

1. Measure the image's real pixel density and map it to a 72×72 cell; do not shrink a detailed
   picture below readability.
2. Take the most common color in each grid cell (never an average), then snap every color to
   `shared/pet/palette.json`.
3. Hard alpha only: every pixel is fully opaque or fully transparent. Remove antialiased fringe.
4. Remove stray single pixels, pillow-shaded rings, and parallel banding lines. Confirm one light
   direction from top-left and a selective outline.
5. Redraw in the pixel rig / layered atlas so coat swaps, outfits, and frame-by-frame animations
   remain consistent. No AI raster is shipped as the final character sprite.
6. Run `python3 scripts/pets/generate_pixel_pets.py`, then review the contact sheets and GIFs at
   native and whole-number scaled sizes, side-by-side with the starter five. Check grayscale value
   separation and readability at 72 px.

## Negative prompt / reject list

- Fake pixel grid, mixels, blurred edges, antialiasing, varying pixel sizes, painterly noise
- Hundreds of colors, gradients, glow, soft shading, transparent fades, dithering
- Rotated or stretched sprite frames, motion blur, tweened animation
- Text, logo, watermark, UI, frame border, extra characters, background scene
- Glossy 3D, anime, cartoon network, emoji, hyper-detailed illustration, generic clip art
- Sad, hungry, scolded, or distressed pet expressions
- New outfit shapes that do not fit the pack anchors, or colors outside the approved palette
