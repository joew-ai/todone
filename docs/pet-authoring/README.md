# Pet Authoring Quickstart

Start here when you want to create, edit, or re-bake a pet.

## One-time setup on your Mac

```sh
cd /path/to/todone
python3 -m venv .venv-pets
source .venv-pets/bin/activate
python3 -m pip install pillow
```

Create a local `.env.local` in the repo root with your OpenRouter key (this file is gitignored;
never commit it or paste the key into chat):

```sh
OPENROUTER_API_KEY=sk-or-...
OPENROUTER_MODEL=deepseek/deepseek-v4.1-flash-1214
# optional overrides:
# OPENROUTER_MAX_TOKENS=48000
# OPENROUTER_REASONING_EFFORT=low
# OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
```

## Every session

```sh
cd /path/to/todone
source .venv-pets/bin/activate
python3 scripts/pets/pet_tuner.py
```

Open in your browser:

- **Character Studio:** `http://127.0.0.1:8765/studio`
- **Starter proportion tuner:** `http://127.0.0.1:8765/`

`Ctrl+C` stops the local server. It binds to `127.0.0.1` only and never deploys anything.

## Make or edit a pet

1. Open `/studio`.
2. Pick a saved character (for example **Capybara**) or click **+ New pet**.
3. Use **AI Harness** for shape/anatomy changes in plain language (e.g. “Add more fluff around
   its collar and make that a parameter I can tune”), or use the manual parameter sliders, color
   pickers, outfits, and emotion preview.
4. Preview `Idle`, `Greet`, and `Dance` frames with the frame scrubber.
5. Click **Save character** — writes `shared/pet/characters/<id>.json`.
6. Click **Regenerate pack** — writes `shared/pet/packs/<id>/pixel/spritesheet.png` and
   `manifest.json`.
7. Use **Export JSON** / **Import JSON** to move a character between machines.

If the AI card says OpenRouter is not configured, add/check `OPENROUTER_API_KEY` in `.env.local`
and restart `pet_tuner.py`.

## Where things live

| Thing | Path |
| --- | --- |
| Saved character definitions | `shared/pet/characters/<id>.json` |
| New-pet starter template | `shared/pet/characters/_template.json` |
| Generated pet packs | `shared/pet/packs/<id>/pixel/` |
| Shared pixel palette | `shared/pet/palette.json` |
| Starter rig proportions | `shared/pet/rigs.json` |
| Generator script | `scripts/pets/generate_pixel_pets.py` |
| Local tuner/studio server | `scripts/pets/pet_tuner.py` |
| Interactive Field Companion mockup | `docs/ux/references/field-companion.html` |
| Starter pixel previews | `docs/ux/references/pixel-pets/` |

## Updating the Field Companion mockup

Running `python3 scripts/pets/generate_pixel_pets.py` (or clicking **Regenerate pack** in Character
Studio) also writes `shared/pet/web-catalog.js`. The Field Companion mockup
(`docs/ux/references/field-companion.html`) reads that catalog, so saved custom characters — like
Capybara — appear automatically in its Companion editor with their own coats, outfits, greetings,
crop regions, and animation timings. Reload the mockup after regenerating.

## Included custom character

**Capybara** (`critter-1`) is saved at `shared/pet/characters/critter-1.json` and baked to
`shared/pet/packs/critter-1/pixel/`. Open Character Studio and select it to tune or ask the
harness for changes.

## More detail

- [`character-studio.md`](character-studio.md) — schema, parameters, expressions, emotions,
  animations, OpenRouter harness details
- [`pixel-art-pipeline.md`](pixel-art-pipeline.md) — pixel grid, palette, spritesheet/manifest
  pipeline, starter-pet workflow
- [`image-generation-prompts.md`](image-generation-prompts.md) — concept/reference image prompts
