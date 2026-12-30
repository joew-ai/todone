# Field Companion v2 — Design Plan

Status: selected direction, incorporating owner review of the Field Companion mockup. This document
is the product/UX source of truth for the work; the companion technical plan is
[`../architecture/field-companion-technical-plan.md`](../architecture/field-companion-technical-plan.md).

## 1. Summary

**Field Companion** makes Todone feel inhabited without turning chores into a game. Each member has
a companion that lives in their header, knows their name and colors, greets them each day, and
celebrates confirmed completions with a small stamp and dance. Cards and color replace the v1 rows,
but the task list stays fast, quiet, and readable.

This is a deliberate revision of the current `visual-design-foundation` contract, which requires
continuous rows and forbids mascots. The replacement preserves the useful constraints: no points,
streaks, unlocks, rarity, currency, leaderboards, sound, vibration, or guilt mechanics.

### Owner changes folded into this plan

| Owner change | Design response |
| --- | --- |
| Todo color follows the label; unlabeled Todos use the profile/pet color | One card accent rule with explicit precedence: label color, then assignee identity color. Labels gain a curated color. |
| Profile color and pet color become merged | A member's identity color is the primary coat color of their companion. Choosing a coat changes their profile tone everywhere; there is no separate profile-color picker for pet owners. |
| Small stamp animation when finishing a Todo | A pet-specific ink stamp presses onto the card after server confirmation, replacing the generic leaf/ray burst. |
| Small “dance” for the header pet when finishing a Todo | The assignee's header pet performs a short, species-personality bounce/sway/stomp at its header while the card settles. |
| Rotating, pet-specific daily greetings | Every pet pack carries its own greeting deck. One line rotates deterministically each household-local day in the header. |
| Repeatable process for new pets and entirely new themes | Pet packs become self-contained character + theme kits (art, palette, items, stamp, greetings, motion personality), produced through a style-anchored reference-to-vector pipeline and validated against the starter set. |

## 2. Experience principles

1. **The task comes first.** The pet and card color should make the list feel warmer, never slower to
   scan or harder to act on. No interaction is required to “care for” a pet.
2. **The companion is a relationship, not a reward economy.** Pets are happy to see you and
   celebrate real completions. They are never sad, hungry, sick, disappointed, or owed anything.
   There are no points, levels, unlock tables, rare drops, or streaks.
3. **Color explains the card.** A colored card cap answers “whose work is this?” (unlabeled) or
   “what kind of work is this?” (label). Color is always paired with visible text.
4. **Celebration is local and confirmed.** Nothing stamps, dances, or moves until the server has
   confirmed the completion. Failure, conflict, and already-completed states do not celebrate.
5. **Every pet feels authored, not generated at random.** A consistent art style, character sheet,
   palette system, stamp motif, greeting voice, and motion personality make a new pet feel like it
   belongs beside the first five.
6. **The identity layer is portable.** The companion contract and pack runtime are app-neutral so
   other family apps can use the same characters later without depending on Todone's task model.

## 3. Color, labels, and merged identity

### One color catalog

Field Companion uses a single authored **Todone color catalog** across profile identity, pet coats,
and label colors. A color token includes a strong card-cap color, an accessible on-cap text color, a
soft wash, a deep ink color, and focus/contrast-validated pairings. Existing profile colors remain
valid; new pet coat families join the same catalog as they are authored.

Labels choose from a curated label-safe subset of that catalog, not arbitrary hex values. Pet packs
choose coat and secondary colors from catalog tokens, with optional pet-facing names (for example
“Ember” on a fox) displayed only in that pet's picker. The underlying color and contrast ramp stay
shared.

### Profile color is pet color

- For a member with a companion, their **primary coat color is their profile color**. It drives
  the profile tone, avatar/perch accent, account chip, unlabeled Todo card cap, and default member
  identity everywhere.
- There is no separate profile color picker once a companion exists. My profile shows a compact
  “Your color comes from Ember's coat” link to the companion editor.
- Changing the primary coat updates the profile color and all unlabeled task cards on the next
  render. Changing secondary pet colors (belly, markings, outfit) does not change the profile color.
- Existing members keep their current profile color as a fallback until they choose a companion.
  Choosing one replaces the fallback with the coat color. New profiles are encouraged to choose a
  companion during setup; skipping uses a neutral fallback color and a persistent “Choose your
  companion” prompt in My profile.
- Pet selection remains self-only for every role, matching profile ownership. A parent does not
  edit another member's pet appearance.

### Todo card color precedence

1. **Labeled Todo:** the card cap uses the assigned label's color. This applies to active Todos and
   to completed/archived history cards. Changing a label's color updates all cards using that label;
   Todo records do not store a color snapshot.
2. **Unlabeled Todo:** the card cap uses the assignee's current profile/pet color.
3. **Legacy or unavailable color:** use a deterministic label fallback for old labels, or the
   assignee color if no valid label color can be resolved. Never fall back to a random color or a
   semantic red/green.

The **strong color** lives in the card's top cap; the body remains neutral paper for readable
titles and metadata. The cap carries due/label chips and the pet mark. Overdue, error, success, and
focus states keep their stable semantic tokens regardless of label or pet color.

### Label color controls

- **Create a label:** after “Create ‘School’” is chosen in the label combobox, a compact inline
  step shows the proposed name, a curated swatch row (radio semantics with named colors), and
  Create/Cancel. A sensible default is preselected. This keeps the combobox itself simple and
  keyboard-safe.
- **Existing labels:** swatches appear in suggestions, the selected label chip, and the label
  filter control. Color never replaces the label name.
- **Recolor a label:** parents with label-management permission can open a small color popover from
  the selected label chip or filter. The popover explains that the color updates every Todo using
  that label. Save is explicit; conflict/error states preserve the current label and let the parent
  reload. Children can see label colors but cannot change them.
- **Legacy labels:** old labels receive a deterministic, stable swatch on first view without a data
  migration. Recoloring persists the chosen color.

### Label palette rules

- Curated swatches only, each with a stable ID and accessible name; no free color picker.
- Swatches must remain distinguishable when placed beside each other and readable at the small
  chip size.
- The label name is always visible in chips, filters, suggestions, and accessibility labels.
- Color selection is not a security boundary; server validation enforces catalog membership.

## 4. Cards and app surfaces

### Card grammar

- **Compact:** single column of full-width cards with 10–12px gaps and small page insets. Cards
  are the content surface, not a card nested inside another card.
- **Wide:** two-column card grids for personal lists and within Family member sections. Family view
  keeps member sections because “whose work” remains the primary sweep.
- **Anatomy:** colored cap (due/label chips + small pet mark) → neutral paper body (title,
  recurrence hint) → forest Done pill with check icon and ellipsis Actions button. The Done area
  keeps fixed width and 44px targets so confirmation never shifts layout.
- **Completion settle:** after confirmation the card dims, its cap reduces to a small resting cue,
  the pet stamp presses in, and the card stays in place for about 1.6 seconds before removal.
- **History:** the same card language applies with explicit status text. Completed overdue items
  keep the danger text/indicator; label and assignee colors stay supplementary.

### Desktop Family view

The top app navigation remains the deep-forest identity bar. Main content has a page heading with a
compact current-member companion greeting, then member sections. Each member section has a header
with their pet portrait, name, and count, followed by cards colored by label or by that member's
profile/pet color. Completing any card triggers the assignee's pet in that member header; the card
itself gets the stamp.

### Personal My Todos view

The current member's page header includes the **companion perch**: a slim, softly tinted ledge with
the pet resting on it, the pet's name, and the daily greeting. It should feel integrated into the
page header, not like a promotional banner. The mockup approved by the owner is the visual north
star: warm cream/peach perch, a pixel-art fox sprite, two short lines of copy, and comfortable empty
space to the right where the pet sits.

On Routines and History, the current member's companion may collapse to a compact header version
with the same greeting so the app still feels inhabited; no new vertical stack is added above lists.
On forms, security, activation, sign-in, dialogs, and destructive confirmations, pets are absent.

## 5. Companions, greetings, and customization

### What a member chooses

From My profile or profile setup, a member chooses:

- **Species/theme pack:** initially Fox, Kaiju, Cat, Dog, Bison.
- **Name:** 1–24 characters, trimmed, rendered as text only.
- **Primary coat:** curated swatches; this becomes the profile color.
- **Secondary palette:** belly/marking colors from that pack.
- **Outfit and accessory:** one each from the pack's theme kit.
- **Preview and save:** live preview is local; save is explicit, versioned, and server-confirmed.
  Failure preserves the draft and never changes confirmed pet state.

One active companion per member at launch. There is no collection, wardrobe of saved looks, rare
variant, unlock progression, or in-app image upload. Changing species or coat is always available.

### Companion presence map

| Surface | Presence | Behavior |
| --- | --- | --- |
| Personal Todo header/perch | Current member's pet, name, daily greeting | Hero companion experience; idles subtly, dances on confirmed completion |
| Family member headers | Each member's pet portrait and name | Identity and celebration anchor; assignee's pet dances on their confirmed completions |
| Family/personal card | Small pet mark in the colored cap and a pet-specific stamp on completion | Ties identity and celebration to the task card |
| Profile / companion studio | Large preview on a soft pet spot | Where customization happens |
| Account menu | Small pet portrait with member name | Persistent identity touch, including when away from Todos |
| Empty / loading / error | Napping or attentive neutral pose; matching reserved silhouette while loading | Warmth without fake state, blame, or layout shift |
| Trust/focus surfaces | Absent | Sign-in, activation, security, forms, destructive dialogs |

### Daily greetings

Each pet pack carries a greeting deck of short, original lines written in that character's voice
(working target: 12–24 lines, each one short sentence or two, roughly 8–60 characters). One line is
shown in the member's companion header each day.

- **Rotation:** deterministic and sequential through the deck by household-local calendar date,
  with a stable per-member/per-pet offset. Every day moves to the next line; no two members are
  synchronized to the same line by accident. Reloading or navigating during the same day returns
  the same line. Nothing is stored or fetched; the greeting rotates after the household-local
  midnight.
- **Voice:** pet-specific, warm, brief, and never guilt-inducing. No “I missed you,” “You haven't
  done your chores,” time-of-day claims, streaks, or task counts. The member's name and pet name
  are displayed separately, so greetings do not need placeholders.
- **Examples:**
  - **Fox — Ember:** “I saved you the sunny spot.” / “One thing at a time. I'll wait.” / “Let's
    take the scenic route today.”
  - **Kaiju — Mossback:** “Small steps still make big stomps.” / “I brought my bravest face.” /
    “We can do the next thing together.”
  - **Cat — Mochi:** “I'll supervise from here.” / “A slow start is still a start.” / “One small
    thing, then a stretch.”
  - **Dog — Biscuit:** “Tail's already wagging.” / “I'm right here. Let's go.” / “One task, then
    a little trot.”
  - **Bison — Bramble:** “Steady and sturdy today.” / “No rush. We'll get there.” / “A calm start
    makes a good day.”
- **Accessibility:** the greeting is ordinary visible text, not a live region on page load. Reserve
  header space for two lines so rotation never causes layout shift. The header pet art is
  decorative; the visible name and greeting carry the meaning.

## 6. Completion choreography

Trigger only after the server confirms a fresh completion. Already-completed responses, conflicts,
failures, archive/reopen, and edits do not trigger the celebration.

1. **Card settles in place.** The existing Done confirmation state remains; the card stays visible
   for about 1.6 seconds before removal, with no layout collapse.
2. **Pet stamp presses onto the card.** A small monochrome stamp mark from the assignee's pet pack
   appears in a reserved overlay area of the card (no text or controls move). It animates like a
   quick ink press: about 180–240ms of scale/rotation/opacity, with a slight deterministic tilt
   derived from the Todo ID so cards do not look mechanically identical. It remains visible while
   the card settles. The generic leaf/ray burst is retired so the stamp and pet dance are the
   coherent celebration.
3. **Assignee's header pet dances.** The pet belonging to the Todo's assignee performs a short
   dance (`hop`, `sway`, or `stomp` according to its pack's motion personality) for about
   650–900ms at its header: a bounce with small head/tail/arm accents where the art supports them.
   On personal views that is the companion perch; on Family view it is that member's header. The
   dance stays within a clipped/reserved area and never shifts nearby controls. Rapid consecutive
   completions restart the dance cleanly rather than stacking animations.
4. **Existing outcome semantics remain.** The live region announces the completed Todo, focus moves
   to the next useful Done control or heading, and the card removes on the existing timer. Pet
   feedback adds no new live-region noise.

**Reduced motion:** no stamp scale/rotation and no pet dance. The static stamp mark and settled
card still appear, the same announcement/focus/removal timing applies, and the pet remains at rest.

**Failure/conflict/already complete:** no stamp, no dance, no new visual celebration; existing error
or already-changed copy and retry behavior remain.

## 7. New pets and entirely new themes

The owner's goal is a repeatable creative pipeline, not a one-off set of five drawings. A **pet
pack** is a self-contained character and theme kit. Adding a new pet with a new world/theme should
mean designing art, writing greetings and a manifest, running validation/preview, and shipping the
pack — not editing task components or animation code.

### Every theme pack contains

- Character identity and silhouette: name, species/concept, theme name, body proportions, signature
  features, and a consistent pixel-art style.
- Palette slots mapped to the shared color catalog: four primary coat ramps (the chosen coat is the
  profile color), plus shared belly/eye/marking colors.
- A small outfit set drawn for that theme (the starter set has Trail bandana, Camp beanie, Pine
  scarf, and No outfit).
- A one-color stamp mark (paw, footprint, leaf, crest, etc.) that reads at about 18–24px.
- A pet-specific greeting deck.
- A motion personality from the runtime vocabulary (`hop`, `sway`, `stomp`), expressed as
  frame-by-frame pixel poses.
- Pixel sprite atlases and manifests with every coat × outfit × animation frame, validated at build
  time.

### Shared visual style

All companions share one authored pixel-art style, not just a loose “cute” prompt. The attached
owner reference establishes the final feel: full-body anthropomorphic pixel avatars with distinct
silhouettes and personalities.

- Flat pixel clusters on a strict 72×72 art-pixel cell (roughly 56–62px tall character plus a 4px
  safety margin), readable at native 1× and whole-number scales 2×/3×/4×.
- One 48-color hue-shifted palette (`Field Companion 48`): dark shadows lean plum/brown, lights lean
  warm yellow. Coat variants are strict palette swaps, not separate drawings.
- One top-left light, clean cluster shading, no gradients, no antialiasing, no pillow shading, and
  selective two-tone outlines (lighter on the lit side, darker on the shadow side).
- Distinct, warm personalities: fox confident/playful, kaiju sturdy/friendly, cat dry/wry, dog
  joyful, bison calm/steady. Nature-camp warmth and craft, appealing to kids and adults.
- No glossy 3D, anime, emoji, text, logos, watermark, baked-in scene, or inaccessible color-only
  detail.

### Reference-to-production pipeline

Image generators are useful for the **concept and reference stages**, especially with a model that
supports reference images and character consistency. Production runtime assets are 72×72 pixel
atlases drawn by the deterministic generator (`scripts/pets/generate_pixel_pets.py`) so colors,
outfits, and frames stay consistent. The full numeric brief and prompt templates live in
[`../pet-authoring/pixel-art-pipeline.md`](../pet-authoring/pixel-art-pipeline.md) and
[`../pet-authoring/image-generation-prompts.md`](../pet-authoring/image-generation-prompts.md).

1. **Brief:** fill a short theme brief — species/concept, personality, silhouette, signature
   features, coat ramps, outfit idea, stamp motif, greeting voice, and motion personality.
2. **Style anchor + character sheet:** generate one character at a time using the locked style block
   and the golden lineup reference. Approve the character identity before producing more poses.
3. **Theme kit references:** using the approved character reference (image-to-image/reference
   editing, not a fresh prompt), explore outfit and pose guides. Review each at small size.
4. **Pixel production:** snap the approved reference to the 72×72 grid and 48-color palette (most
   common color per cell, hard alpha, stray-pixel cleanup), then redraw/reproduce it in the pixel
   rig with named coat slots, outfit layers, and frame poses. No AI raster is shipped directly.
5. **Pack authoring:** generate atlases/manifests, greeting deck, stamp, and contact sheets; run
   validation and review against the golden five.
6. **Release:** packs are bundled with the app; no runtime upload, external asset fetch, or new
   service. A kid's sketch or concept enters the same pipeline with an adult/developer running the
   tools and reviewing the pack.

### Consistency gates

A new pack is accepted only when it passes:

- Automated checks: exact 48-color palette, hard alpha, 72×72 bounds with safe margins, all 4 coats
  × 4 outfits × every frame present, manifest/sheet parity, allowed animation durations.
- Visual checks: side-by-side contact sheet with the five starter packs at 1×, 2×, and 4×; matching
  line weight, face language, proportions, detail density, palette discipline, silhouette
  readability at 72px, and grayscale value separation.
- Motion checks: frame-by-frame poses read as retro frame jumps, key poses hold appropriately, no
  scaling/rotation/tweening, dance completes in about 0.8s, reduced motion freezes to a static
  frame.
- Product checks: greeting voice is pet-specific and non-guilt; stamp reads clearly; no generated
  text or artifacts.

## 8. Accessibility, motion, and content rules

- All existing WCAG 2.2 AA expectations remain: 44px targets, keyboard/focus parity, 320px reflow,
  200% zoom, no color-only information, reduced-motion parity, and visible focus.
- Card caps and ink stamps must meet contrast requirements for their role; pet art is decorative
  unless it is the visible pet name/preview in the studio.
- Greetings are static visible text; completion announcements remain separate and concise.
- Animations are transform/opacity only, short, local, and non-blocking; they never delay focus or
  removal. No sound, vibration, flashing, or continuous list animation.
- Pet content is household-visible only, never in URLs or logs. No uploads, public sharing, or
  external image fetching.
- Specs to amend before implementation: `visual-design-foundation` (cards, color, pets),
  `todo-label-organization` (label colors/recolor), `family-todo-completion` (color precedence,
  stamp/dance), and a new pet companion/pack capability; authorization and data-model docs must
  reflect label update and profile-owned pet data.

## 9. Delivery shape

1. **Foundation:** shared color catalog, card grammar, label colors/recolor, profile-pet color merge,
   and the updated visual reference.
2. **Companions:** pack contract/validator, five starter packs, profile companion studio, header
   companion, Family member pets, and daily greetings.
3. **Moments:** pet-specific card stamp and header dance with reduced-motion/error parity.
4. **Authoring system:** prompt templates, style anchor, contact-sheet tooling, authoring guide,
   and an example theme pack / kid-friendly contribution workflow.

The technical plan breaks these into concrete file, API, test, and rollout slices.
