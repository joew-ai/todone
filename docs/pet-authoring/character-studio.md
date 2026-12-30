# Character Studio & AI Harness

Character Studio is the permanent authoring path for new pets. A pet is a declarative JSON
document in `shared/pet/characters/<id>.json`; no Python drawing function is needed. The local
studio renders the definition live, exposes manual controls for every parameter/color/emotion/
outfit/animation, and includes an optional OpenRouter harness that edits the JSON from natural
language instructions.

## Run it locally

For the day-to-day quickstart, see [`README.md`](README.md). The full setup is:

```sh
cd /path/to/todone
python3 -m venv .venv-pets
source .venv-pets/bin/activate
python3 -m pip install pillow
python3 scripts/pets/pet_tuner.py
```

- `http://127.0.0.1:8765/` — Proportion Tuner for the five starter pets.
- `http://127.0.0.1:8765/studio` — Character Studio for editable custom pets.

The server binds only to `127.0.0.1`. Nothing is deployed.

## OpenRouter configuration

The harness is server-side only; the key is never sent to the browser, logged, or committed.
Put a valid key in the repo's gitignored `.env.local` (or your shell environment):

```sh
OPENROUTER_API_KEY=sk-or-...
OPENROUTER_MODEL=deepseek/deepseek-v4.1-flash-1214
# optional: output token budget (default 48000; auto-retries once up to 96000 on truncation)
# OPENROUTER_MAX_TOKENS=48000
# optional: reasoning effort (default low; set none to omit the reasoning hint)
# OPENROUTER_REASONING_EFFORT=low
# optional, defaults to https://openrouter.ai/api/v1
# OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
```

Restart `pet_tuner.py` after changing `.env.local`. The Character Studio AI card shows whether the
key is configured and which model will be used. If the key is missing or rejected, the UI reports
the error and the manual editor still works. The default model can be overridden to any
tool-capable OpenRouter model. The local server sends the current character JSON plus the
instruction, lowers reasoning effort by default, and asks the model to call a forced
`update_character` tool with the complete updated character and summary. That avoids relying on
free-form `message.content` JSON. If a provider rejects forced tools, the server falls back to plain
JSON mode, then bare chat output; it also reads tool-call arguments, content parts, and
reasoning-only responses, and retries once with a doubled token budget on `finish_reason=length`.
The result is validated before applying it to the draft. The user must explicitly Save character to
persist it, and Undo AI restores the previous draft.

## Character definition format

```jsonc
{
  "schemaVersion": 1,
  "id": "orangutan",
  "label": "Orangutan",
  "defaultName": "Ollie",
  "theme": { "id": "rainforest", "label": "Rainforest" },
  "greetings": ["..."],
  "defaultCoat": "ember",
  "defaultOutfit": "bandana",
  "parameters": {
    "width": { "label": "Width", "value": 0.88, "min": 0.68, "max": 1.12, "step": 0.01, "group": "Proportions" },
    "height": { "...": "required" },
    "stance": { "...": "required" },
    "head": { "...": "required" },
    "collar_fluff": { "label": "Collar fluff", "value": 0.6, "min": 0.0, "max": 1.5, "step": 0.05, "group": "Features" }
  },
  "palette": { "belly0": "#9a6c43", "hair2": "#8f4a29" },
  "coats": [
    { "id": "ember", "label": "Ember", "colors": { "coat0": "#6f2e26", "coat2": "#d46a30", "coat3": "#eda052" } }
  ],
  "outfits": [{ "id": "bandana", "label": "Trail bandana" }, { "id": "none", "label": "No outfit" }],
  "emotions": [{ "id": "neutral", "label": "Neutral" }, { "id": "happy", "label": "Happy" }],
  "shapes": [
    {
      "type": "ellipse",
      "bbox": ["18 - collar_fluff*3", "31 - collar_fluff*2", "25 + collar_fluff*2", "39 + collar_fluff*2"],
      "fill": "hair2",
      "outline": "selective",
      "part": "body",
      "when": { "emotion": ["neutral", "happy"], "outfit": ["bandana"], "blink": false }
    }
  ],
  "animations": {
    "idle": { "loop": true, "frames": [{ "durationMs": 520, "emotion": "neutral" }, { "durationMs": 160, "blink": true }] },
    "greet": { "loop": false, "frames": [{ "durationMs": 180, "emotion": "happy", "parts": { "arm_r": [3, -6] } }] },
    "dance": { "loop": false, "frames": [{ "durationMs": 120, "emotion": "happy", "offset": [0, -2] }] }
  }
}
```

### Shapes

- Ordered back-to-front. `fill` is a palette slot from the global 48 palette, the character
  `palette`, or coat `colors`.
- Types: `poly` (`points`), `ellipse` (`bbox`), `line` (`points`), `rect` (`x0,y0,x1,y1`).
- `outline`: `selective` (default top-left lit outline), `dark`, or `none` (detail/color clusters).
- `part`: `body`, `head`, `tail`, `arm_l`, `arm_r`, `leg_l`, `leg_r`, `extra` — used by animation
  `parts` offsets.
- `when`: optional `outfit`, `emotion`, and `blink` conditions (single value or list).
- Coordinates are numbers or safe arithmetic expressions using parameter names plus
  `+ - * /`, parentheses, `min`, `max`, `abs`, `round`, `clamp`. Design space is 64×64 with a 4px
  safety margin; feet baseline is around y=60.

This is what makes shape edits parameterized: add a parameter such as `collar_fluff`, reference it
in shape coordinates, and the studio automatically shows a slider for it. The harness is instructed
to follow that pattern.

### Parameters, colors, emotions, outfits, animations

- `width`, `height`, `stance`, `head` are required rig parameters. Every parameter in JSON gets a
  manual slider, grouped by `group`.
- Coat `colors` override the base palette per coat; `palette` holds shared slots; the Colors card
  edits both with color pickers.
- Emotions are previewed in the studio and can be referenced by face shapes via `when.emotion` and
  by animation frames via `emotion`.
- Outfits are previewed and referenced by shape `when.outfit`.
- `idle`, `greet`, `dance` are required; frames carry `durationMs` and optional `emotion`, `blink`,
  `offset` (whole sprite) and `parts` (per-part whole-pixel offsets). Max six frames per animation;
  no rotation/scaling/opacity tweening.

The starter template lives at `shared/pet/characters/_template.json` and is loaded when clicking
**+ New pet**. It includes a generic critter with collar/head fluff, ear size, arm length, tail
size, four coats, outfits, five emotions, and three animations. A typical AI prompt:

> Turn this into an orangutan: long shaggy orange hair, long arms, round face, no tail, calm
> expression. Add a `hair_volume` parameter that controls the mane and a `collar_fluff` parameter.

Every AI edit is applied to the draft only; preview it, tune the new sliders/colors manually, then
**Save character** and **Regenerate pack**.

## Saving & generating

- **Save character** writes `shared/pet/characters/<id>.json`.
- **Regenerate pack** runs `scripts/pets/generate_pixel_pets.py`, which now exports declarative
  characters to `shared/pet/packs/<id>/pixel/spritesheet.png` and `manifest.json` in addition to
  the five starter packs, and writes `shared/pet/web-catalog.js`. The Field Companion mockup reads
  that catalog, so new/edited characters automatically appear in its Companion editor (reload the
  mockup after regenerating).
- Declarative packs record `kind: "declarative"`, `characterFile`, `paletteOverrides`, the rig
  snapshot, coats with colors, outfits, emotions, animations, and every frame coordinate/duration.
- Export/Import JSON buttons allow moving a character definition between machines; the JSON editor
  exposes the full definition for manual edits/validation.
- Validation rejects invalid IDs, missing rig parameters, unknown palette slots, unsafe
  expressions, unknown outfits/emotions, out-of-range frame counts, and malformed shape conditions
  before anything is saved or generated.

## Included example: Capybara

The first saved custom character is **Capybara** (`critter-1`):

- Definition: `shared/pet/characters/critter-1.json`
- Baked pack: `shared/pet/packs/critter-1/pixel/spritesheet.png` + `manifest.json`

It demonstrates parameters beyond the starter rig (`body_girth`, `snout_length`,
`snout_thickness`, `ear_size`, `leg_length`, `leg_thickness`, `tail_size`) and all four coats,
four outfits, five emotions, and three animations. Select it in Character Studio to tune it or
ask the AI Harness for further changes.
