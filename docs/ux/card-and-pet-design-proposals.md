# Todone v2: Cards, Color, and Pets — Three Design Proposals

Status: exploratory proposals for owner decision. Field Companion was selected; its current
product and technical plans are
[`field-companion-design-plan.md`](field-companion-design-plan.md) and
[`../architecture/field-companion-technical-plan.md`](../architecture/field-companion-technical-plan.md).
Nothing in this document is implemented or approved.

The current `visual-design-foundation` spec explicitly requires continuous rows and forbids
mascots and animals. Every proposal below intentionally reverses those two choices. That needs an
owner-approved OpenSpec change; it should not be slipped in as a styling tweak. The rest of the
existing visual contract should stay: light nature-inspired identity, system typography, no
points/streaks/rarity/sound/vibration, server-confirmed feedback, and WCAG 2.2 AA behavior.

These proposals share a foundation so the comparison is about product direction, not plumbing.
All three are meant to make the app feel inhabited without turning chores into a game.

## Common Foundation

### Shared guardrails

- **Cards replace rows, not information.** Cards keep the same title, due date, label, recurrence,
  completion, and parent-action semantics. Compact is one full-width column; medium/wide can use a
  grid. Do not nest cards inside cards.
- **Color is structural and generous.** Member and zone colors move into card bands, washes,
  stamps, and headings. Long text stays on contrast-checked surfaces. Semantic colors for overdue,
  error, success, and focus never change with profile or pet color. Color is never the only signal.
- **Pets are companions, not rewards.** Pets never get hungry, sad, sick, or disappointed. Missed
  chores never hurt a pet. There are no points, coins, levels, unlocks, rarity, variable rewards,
  leaderboards, or obligation to "keep" a pet alive.
- **Pets react only to confirmed state.** A failed completion or failed save never celebrates. A
  pet reaction never delays focus movement, the completion announcement, or list updates.
- **One active pet per member at launch.** The member chooses and owns it. Customization is through
  curated palettes and items, not uploads or free-form drawing.
- **Motion is bounded.** Ambient motion is limited to the nook/profile or one subtle idle loop;
  no continuous animation over task lists. `prefers-reduced-motion` swaps poses/state instantly.
  A "Calm companions" preference can hide reactions even without an OS reduced-motion setting.
- **Pets stay out of trust and focus surfaces.** No pet on sign-in, registration, security,
  activation, destructive dialogs, or error copy. Loading states use labelled reservations, not a
  fake pet story.

### Shared pet pack model

A pet type is a folder of data and static SVG, not a new Vue component. The three proposals can
share one pack format; each direction only adds the hooks it needs.

```text
shared/pet/
  packs/
    _template/
    fox/
      pet.json
      parts/*.svg
      items/*.svg
    kaiju/
    cat/
    dog/
    bison/
  registry.ts
  validate.ts
  renderer/
```

Core manifest (schema sketch, not final field names):

```jsonc
{
  "schemaVersion": 1,
  "id": "fox",
  "label": "Fox",
  "status": "current",
  "viewBox": "0 0 128 128",
  "paletteSlots": {
    "coat": ["ember", "snow", "dusk", "charcoal"],
    "belly": ["cream", "sand"]
  },
  "layers": [
    { "id": "tail", "src": "parts/tail.svg", "tint": "coat" },
    { "id": "body", "src": "parts/body.svg", "tint": "coat" },
    { "id": "belly", "src": "parts/belly.svg", "tint": "belly" }
  ],
  "markings": ["none", "socks", "blaze"],
  "itemSlots": {
    "outfit": ["trail-bandana", "camp-beanie", "pine-scarf"],
    "accessory": ["leaf-pin", "round-glasses"]
  },
  "anchors": { "head": [64, 28], "neck": [64, 74] },
  "poses": ["idle", "happy", "sleepy", "attentive"],
  "reactions": ["pounce", "hop", "tail-flick"]
}
```

- **Asset rules:** local SVG layers only; fixed viewBox; no scripts, event attributes, external
  URLs, embedded fonts/rasters, or `foreignObject`; bounded layer count and pack size. Colors are
  named swatches so the renderer can tint without generating new art.
- **Runtime owns behavior:** allowed pose/reaction names, timing, placement, trigger rules,
  accessibility, persistence, and copy stay in runtime code. A pack cannot add JavaScript, CSS,
  network calls, or layout.
- **Validation and fallback:** a build/test script checks schema, IDs, referenced assets, allowed
  anchors/slots, SVG hygiene, and renders every starter combination. Unknown packs/items fall back
  to the built-in silhouette or omit the item. IDs are additive; retired items still resolve for
  saved looks.
- **Authoring path:** copy `_template/`, draw named SVG layers, edit `pet.json`, run
  `npm run pets:check` and a local preview route. A developer-assisted owner or motivated kid can
  add a pet in a normal reviewed change without touching app code. Runtime upload is out of scope.
- **Shared items:** a common item library can fit all starter pets through shared anchors. If a
  species needs a special item shape, the pack declares compatibility; validation catches broken
  combinations.

### Portability boundary

In this repository, `family-paas` owns infrastructure, while shared product code travels through
`family-app`. The reusable pet asset is therefore a `family-app`/internal module, not a new
`family-paas` database.

Keep three pieces app-neutral from day one:

1. **`PetAppearance` value object** — pack ID, pack schema version, name, palette choices, and
   selected item IDs. No Todone types, Todo IDs, or rendered SVG.
2. **Pack runtime and renderer** — registry, validator, sprite/portrait rendering, and motion
   vocabulary. No household or auth imports.
3. **Storage adapter** — a small `PetProfileStore` interface. Launch stores can be
   household-scoped. A future shared implementation could key by Cognito `sub` so pets follow a
   person across family apps; that is a deliberate migration, not a claim we make now.

Each proposal below chooses a different first storage shape and extraction emphasis. All keep the
same seam, so picking a visual direction does not lock the portability story.

## Proposal A — Field Companion (Relationship-First)

> A buddy at the edge of your day who notices, celebrates, and never keeps score.

### Why this direction

Todone already has the three ingredients a companion needs: member identity by profile color, a
persistent header, and one confirmed completion moment. Field Companion attaches the pet to those
existing rhythms instead of inventing a virtual world. The pet is primarily an emotional presence
during the task loop: it waits with you, notices a finished task, and reacts. Customization is
present but secondary to the feeling of doing the day alongside a friend.

This is the lowest-clutter way to make the app feel inhabited. It has the smallest surface area
and the clearest boundary between "task card" and "companion moment."

### Visual system

**Card grammar — two-tone field cards.** Each Todo becomes a full-width card with a strong colored
cap and a neutral paper body:

- **Color cap:** a 32–40px band in the assignee's saturated profile tone. It holds the due/label
  chips in a high-contrast treatment and a small pet mark. The cap is the main color moment and
  replaces the current row's quiet metadata strip.
- **Paper body:** title, recurrence hint, Done pill, and Actions menu. The Done pill keeps its
  established action styling; overdue uses the danger token plus "Overdue" text.
- **Layout:** compact is a single column with 10–12px gaps and edge insets, so cards read as real
  cards without nested containers. Wide personal views use two columns; Family view groups cards
  under member headings and can use two columns inside each member group.
- **Completion settle:** the card dims and its color cap reduces to a small dot for about 1.6s
  before removal. Fixed Done width prevents jumping.

**Color strategy.** Keep the forest/paper base, but make existing profile colors bolder on card
caps and add three higher-chroma tonal families (working names: **berry**, **harbor**, **heather**)
to the profile palette. Zone tags carry their own small saturated stamps: Today/marigold,
Routines/fern, History/lake. No gradients on reading surfaces; no colors behind long body text
without an accessibility check. Pet coats use a separate curated palette so pet color and member
color do not have to match.

**Shape, type, motion.** Existing system sans; heavier 700 display for page/member titles and 600
for card titles. Cards use a 16px radius with a light press response. Motion is local: 160ms card
settle, 600–900ms pet reaction, idle blink/breath no more than once every 6–10 seconds and only
inside the companion area. Reduced motion keeps the static pose and completion state.

```text
My Todos — compact

┌──────────────────────────────┐
│ ◆ Todone   Todos   (Maya ▾)  │
│ My Todos              + New  │
│ ┌──────────────────────────┐ │
│ │ (fox) Ember is ready     │ │ ← tinted companion perch
│ └──────────────────────────┘ │
│ ┌──────────────────────────┐ │
│ │ TODAY · Fri     #home    │ │ ← saturated color cap
│ │ Take out recycling       │ │
│ │                          │ │
│ │                  [✓ Done] ⋯│
│ └──────────────────────────┘ │
│ ┌──────────────────────────┐ │
│ │ ROUTINES · Daily         │ │
│ │ Practice piano           │ │
│ │                  [✓ Done] ⋯│
│ └──────────────────────────┘ │
└──────────────────────────────┘
```

**Completion moment (after server confirmation):**

```text
┌──────────────────────────────┐
│ (fox)  ✦  Ember pounces  ✦   │
│ ┌──────────────────────────┐ │
│ │ Take out recycling  ✓ Done│ │ ← card settles, stays in place
│ │ (dimmed cap, ~1.6s)        │ │
│ └──────────────────────────┘ │
│ sr-only: "Take out recycling │
│          completed."         │
│ focus → next Done control    │
└──────────────────────────────┘
```

### Pet experience

**Meet your companion.** An optional step after profile setup, always available from My profile:
pick one of the five creatures, pick a name (1–24 characters), choose coat/belly colors, an
optional marking, and one outfit plus one accessory. Live preview updates in place; save is
explicit and versioned. Skip is allowed; the app never blocks on a pet.

**Where the pet lives.**

| Surface | Presence | Why |
| --- | --- | --- |
| My Todos | A slim tinted "perch" above the cards with a 56–64px pet and one short status line | A friend at the edge of your list; not a second header |
| Family | Pet mark on each member's heading and a small portrait in the group header | Makes ownership and personality visible without clutter |
| Completion | Species reaction at the perch plus a small echo/stamp on the settled card | The emotional payoff stays local to the action |
| Empty / all done | Curled-up pose on the empty state with one plain sentence | Turns a void into a small moment |
| Loading | Static silhouette matching final size; labelled progress text remains | No fake activity or layout shift |
| Error / conflict | Steady, attentive neutral pose; normal error/retry copy does the work | Presence without blame |
| Account menu | Tiny pet glyph beside the member identity | Persistent personal touch |
| Sign-in, security, activation, forms, dialogs | Absent | Focus and trust surfaces stay calm |

**Behavior contract.** The pet reacts only after a confirmed completion, selected deterministically
from the Todo ID and the pet's allowed reaction list. There is no random "rare" outcome, no sound,
no vibration, no overlay blocking the next action, and no sad reaction for missed work. Idle
behavior pauses when the tab is hidden or while a write is submitting. The existing live-region
message and focus move stay authoritative.

**Starter recipes.**

| Pet | Default look | Outfit / accessory examples | Confirmed reaction |
| --- | --- | --- | --- |
| Fox — "Ember" | Ember orange, cream bib, dark socks | Trail bandana, camp beanie, leaf pin | Pounce + tail flick |
| Kaiju — "Mossback" | Sage scales, cream belly, rounded plates | Tiny raincoat, flower crown, pebble pack | Happy stomp + little puff |
| Cat — "Mochi" | Warm gray/cream, curled tail | Pocket scarf, round glasses, sunhat | Slow blink + curl |
| Dog — "Biscuit" | Honey coat, floppy ear, tongue | Trail bandana, field cap, rope toy | Tail wag + hop |
| Bison — "Bramble" | Cedar shaggy mane, cream horns | Knit scarf, flower behind ear, trail vest | Gentle head bob |

Customization depth for launch: 4–5 coat palettes per pet, one marking slot, one outfit and one
accessory slot from a shared item library, plus name. That is enough self-expression without
multiplying art combinations beyond what can be visually checked.

### Extensibility and portability

Packs emphasize **poses and reactions**: each starter pet needs an idle, attentive, sleepy, happy
pose and a small reaction set from the shared vocabulary (`pounce`, `hop`, `stomp`, `wag`,
`nod`, `tail-flick`). A new pet needs art and a manifest, not a Todone component.

**First storage shape:** a separate member-owned `PET#<memberId>` record in the household
partition, with its own version and conditional write. Self endpoints `GET/PUT /api/v1/pets/me`
keep pet edits independent of display-name/color edits. A bounded pet summary can be returned with
family directory/member data so cards render without extra requests. New capabilities follow the
central authorization registry. The record is child-associated and must be added to
`childRemovalSteps` with cascade tests.

**Extraction path:** ship contract + renderer + validator as an app-neutral module; move that
module into `family-app` when a second app needs it; later swap `PetProfileStore` to an
account-scoped, `sub`-keyed store if pets should follow people across apps. This separate record
is the cleanest extraction story of the three, at the cost of one new record/route and cascade
work.

### Effort and risks

**Effort: medium.** Card/token system and visual reference first; separate pet record/API next;
pack renderer/art and studio after that; placement and motion last. The art pipeline is the main
schedule uncertainty, not the backend.

**Risks:** a companion strip can become decorative furniture if it is not tightly tied to the
completion moment; cards still need enough density for a parent with many Todos; bolder profile
colors need contrast testing in every state.

**Choose this if:** the heart of the feature is "my pet is happy when I finish something," you
want the task list to stay calm, and you prefer the cleanest separate pet record for future reuse.

## Proposal B — Paper Menagerie (Identity-First)

> Every member gets a paper-cut companion they can name and dress — an artifact that lives on
> their profile, their cards, and the family shelf.

### Why this direction

This direction treats the pet as a **personal possession and expression of identity**, not just a
reaction to tasks. Kids get a studio where they can make the creature theirs, parents get a
legible task board with member-colored cards, and the Family page becomes a small shelf of
everyone's buddies. The emotional reward is ownership and being seen by the family, without
points or unlocks.

It is the most direct fit for "pets tied to profiles" and the easiest direction to explain as a
future shared profile feature.

### Visual system

**Card grammar — collectible field cards.** Each task is a paper card with a light member-tone
wash, a strong binding edge, and a die-cut pet stamp:

- **Card body:** a light tonal wash from the member's palette (for example `profile-light`), with
  normal bark text. The wash is contrast-checked and never used for semantic states.
- **Edition binding:** a 6–8px left strip in the member's deep tone, plus a small member/pet
  identity line. Color and name pair together.
- **Pet stamp:** a 36–44px paper-cut portrait with a light outline, anchored in a fixed corner.
  It is decorative (`aria-hidden`) and paired with visible member text in Family views.
- **Action area:** existing Done pill and Actions button, 44px targets. On confirmation the stamp
  hops once and the card receives a "stamped" state before removal.
- **Layout:** compact is one column. Wide personal views use a two-column card grid; Family view
  has a horizontal member shelf across the top, then member sections of cards.

**Color strategy.** The eight existing profile colors become "editions" with a stronger identity
in cards, shelf tiles, and the studio. Add a curated pet-coat palette separate from UI tokens:
ember, cream, moss, lake, dusk, berry, marigold, charcoal. The studio preview card and family
shelf carry the boldest color; task text stays on a controlled light wash. Buttons and status
colors stay global and stable. Add a small sticker-neutral border/outline language so pet art
reads as cut paper, not generic emoji.

**Shape, type, motion.** Paper radius stays around 14–16px for cards and 10px for controls.
Typography remains the system stack; pet and member names get heavier weight, not a new font.
Tactile press at ~180ms; confirmed completion uses a 600–900ms stamp-hop and ink-stamp settle.
Idle blink is limited to the studio and shelf. Reduced motion uses a static "stamped" badge.

```text
My Todos — compact

┌──────────────────────────────┐
│ My Todos         [fox] Maya ▾│
├──────────────────────────────┤
│ FAMILY SHELF            →    │
│ ┌──────┐ ┌──────┐ ┌──────┐   │
│ │ fox  │ │kaiju │ │ cat  │   │
│ │ Maya │ │ Leo  │ │ Ada  │   │
│ └──────┘ └──────┘ └──────┘   │
├──────────────────────────────┤
│ ┌──────────────────────────┐ │
│ │▎Make bed        [fox]    │ │ ← light member wash
│ │▎Today · Routines         │ │
│ │▎                  [Done] ⋯│ │
│ └──────────────────────────┘ │
│ ┌──────────────────────────┐ │
│ │▎Pack backpack   [fox]    │ │
│ │▎Tomorrow                 │ │
│ │▎                  [Done] ⋯│ │
│ └──────────────────────────┘ │
│  No more cards — buddy is napping
└──────────────────────────────┘
```

```text
Pet Studio — compact

┌──────────────────────────────┐
│ ← My buddy          [ Save ] │
│ ┌──────────────────────────┐ │
│ │      [ large pet ]       │ │
│ │      "Bandit"            │ │
│ └──────────────────────────┘ │
│ Name: [ Bandit____________ ] │
│ PET     [ Fox ] [ Kaiju ] …  │
│ COAT    ●rust ●cream ●moss   │
│ OUTFIT  ●bandana ●beanie …   │
│ EXTRA   ●glasses ●scarf ●none│
│ [ Randomize preview ]        │
└──────────────────────────────┘
```

### Pet experience

**Choosing and naming.** Pet setup is offered as an optional "Create your buddy" step during
profile setup and is always reachable from My profile. Pick a species, name it (1–24 characters),
then adjust coat, marking, outfit, accessory, and a simple card backdrop. Preview updates live,
while saved state changes only on explicit save.

**Customization.** Slots are curated: coat and belly palette, marking, one outfit, one accessory,
and a studio backdrop. Items are compatible through shared anchors, so the same beanie or bandana
fits all five starter species. "Randomize" only changes the local preview; it is not a loot roll.
Launch stores one active look rather than a wardrobe of saved looks, keeping the studio and asset
matrix manageable. No rarity, unlocks, or ownership economy.

**Where the pet lives.**

| Surface | Presence | Why |
| --- | --- | --- |
| Header account trigger | Pet portrait in place of initials | Identity is always visible, including the account menu |
| Personal and Family cards | Small pet stamp on each card | Makes each task feel personally owned and quickly identifies whose it is |
| Family shelf | Member cards with pet portrait, name, role, and active count | The kid-facing "show off" surface; household-only |
| Profile / Pet Studio | Large preview and customization controls | Where the pet becomes yours |
| Completion | Confirmed stamp-hop and in-card "stamped" state | Celebration happens on the object you finished |
| Empty / loading / error | Napping pet on empty card; matching silhouette while loading; neutral attentive pose on error | Consistent presence without fake state or blame |
| Sign-in, security, activation, forms, dialogs | Absent | Focus surfaces stay clean |

The shelf is household-only. No public links, image uploads, export service, or cross-household
visibility in v2. A client-side printable card could be a later nice-to-have without backend work.

**Starter recipes.**

| Pet | Look | Outfit / accessory examples |
| --- | --- | --- |
| Fox — "Bandit" | Rust coat, cream bib, sharp paper-cut ears | Trail bandana, camp beanie, pine scarf, leaf pin |
| Kaiju — "Pebble" | Moss/lake scales, rounded plates, cream belly | Tiny hoodie, rain boots, flower crown, pebble pack |
| Cat — "Miso" | Dusk coat, cream chest, curled tail | Round glasses, pocket scarf, berry beanie |
| Dog — "Biscuit" | Cedar/tan coat, floppy ear, tongue | Field cap, trail bandana, backpack, rope toy |
| Bison — "Bramble" | Bark/amber coat, shaggy fringe, horns | Knit cap, wool scarf, bell, flower behind ear |

### Extensibility and portability

Packs emphasize **slots, anchors, and item compatibility**. Each pet declares its base layers,
palette slots, item anchors, and which shared items it accepts. Items declare a slot, anchor,
layer, and optional tint slot. A validator renders every pet × every compatible starter item and
fails on overflow, missing anchors, duplicate IDs, or unsafe SVG. A kid can copy the template,
draw the base parts, pick from the shared item library, and run the validator.

**First storage shape:** an optional bounded `pet` object on the existing self Profile record,
updated through the existing versioned `PUT /api/v1/profiles/me`. It reuses `profileSelfRead` /
`profileSelfUpdate`, conflict behavior, authorization, and the existing child-removal cascade
(deleting the Profile deletes the pet). Compact pet appearance can be returned in family
directory/member responses so cards and the shelf render without extra requests. Existing
profiles remain valid because the field is optional.

This is the lowest-cost integration of the three: no new route, Lambda, capability family, or
Terraform wiring. The tradeoff is that pet edits share the Profile version and future cross-app
storage will need a deliberate extraction/migration.

**Extraction path:** keep `PetAppearance`, pack registry, validator, and the portrait/studio
components app-neutral under a `shared/pet` module. Move that module to `family-app` when another
app wants the same profile/avatar experience. If pets should follow someone across apps, add a
shared identity-scoped store keyed by Cognito `sub` and migrate the nested appearance out of
Profile; `PetProfileStore` abstracts the swap.

### Effort and risks

**Effort: medium.** Backend/infrastructure is small because the profile endpoint is reused. The
largest work is a consistent cut-paper art set, item compatibility validation, and the studio.

**Risks:** pets can become merely decorative if completion behavior is not strong enough; card
washes and sticker art need contrast/legibility review; item combinations can proliferate without
a strict validator and review sheet. It also changes the current rule against profile-tinted
content surfaces, so that must be explicitly accepted in the spec revision.

**Choose this if:** kid customization, personal identity, and a clean path to a reusable profile
module matter most, and you want the lowest-risk backend integration.

## Proposal C — The Clearing (Habitat-First)

> A shared family camp that happens to hold your to-dos — with a nook for every member and their
> pet already living there.

### Why this direction

This direction treats the app as a **place**: a warm family camp with zones for Today, Family,
Routines, History, and each member's Nook. Pets inhabit those zones instead of appearing as
banners or badges. A member's pet sits on their zone sign, perches on their cabin header in Family
view, and lives large in their Nook. The goal is the strongest "designed with pets in mind"
feeling: the UI has architectural spots where pets belong.

It is the boldest visual reinvention and the highest-ceiling direction. It is still a task app
with perches and short reactions — not a virtual world or a tamagotchi.

### Visual system

**Card grammar — camp cards in colored zones.** The page is organized into labeled zone frames,
each with its own tonal family; task cards sit inside them.

- **Zone frame:** a colored zone band/header with text (`TODAY`, `FAMILY`, `ROUTINES`,
  `HISTORY`, `NOOK`) and a light tinted frame. On compact, zones are full-width and not wrapped
  in another floating card.
- **Camp card:** a paper card with a 6px top band in the zone color, a 4px assignee-color notch on
  the left, title, single-line meta, and the action rail. A subtle 1px ink edge and 2px offset
  shadow make it feel tactile, like paper on a board.
- **Layout:** compact one column. Wide uses a two-column grid inside zones; Family groups by
  member with each pet on the member's cabin header. The Family page opens with a camp strip of
  member nooks so the household's pets are visible together.
- **Completion settle:** card moves into a "stamped" state and pet performs its species reaction
  at the nearest zone perch before the card leaves. No blocking overlay.

**Color strategy.** Color is organized by place rather than only by person:

| Zone | Tonal anchor | Where color appears |
| --- | --- | --- |
| Today | Marigold | Zone header, card top bands, count sign |
| Family | Clay / cedar | Camp strip, member cabin headers, card bands |
| Routines | Fern / moss | Routine zone header and card bands |
| History | Lake | Trail-journal header and history cards |
| Nook | Pine | Profile habitat frame and customization panel |

The existing member profile colors remain identity accents (notch, Nook mat, pet perch backdrop)
and are always paired with the member name. Keep body text on paper; zone colors live in bands,
headers, frames, and small surfaces. Add a warm cream/canvas base rather than changing the whole
app to a saturated background. Zone text labels ensure color is never the only zone signal.

**Shape, type, motion.** System sans remains; zone labels use confident small caps, titles heavier
weight. Shapes are a little more physical than v1: 12–16px card radii, pill controls, offset
shadows instead of blur-heavy elevation. Motion is a short confirmed species reaction (≤600ms)
at the card/perch; ambient idle is allowed only on the Nook and at most one zone perch, paused
offscreen/hidden and removed under reduced motion. No new animation library or fonts.

```text
My Todos — compact

┌──────────────────────────────┐
│ ▲ Todone  My Todos  (Maya ▾) │
│ ╭─ TODAY · Marigold ─────────╮│
│ │ [fox]  Today · 3 to go     ││ ← pet perches on the sign
│ ╰────────────────────────────╯│
│ ┌▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔┐ │
│ │▌Trash out       [✓ Done] ⋯│ │
│ │▌Due Fri · #home            │ │
│ └───────────────────────────┘ │
│ ┌▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔┐ │
│ │▌Math packet     [✓ Done] ⋯│ │
│ │▌Every day                  │ │
│ └───────────────────────────┘ │
│ ┌─ nap spot ──────────────────┐│
│ │  (cat asleep)   All clear  ││
│ └────────────────────────────┘│
└──────────────────────────────┘
```

```text
Family Camp + completion — compact

┌──────────────────────────────┐      ┌──────────────────────────────┐
│ Family Camp         [+ Todo] │      │ Family Camp                  │
│ ┌─[fox] Maya ──────────────┐ │      │ ┌▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔┐│
│ │▌Trash out      [✓ Done] ⋯│ │      │ │▌Math packet          ✓ Done ││
│ └──────────────────────────┘ │ ==>  │ │▌   ✦  [fox hops]  ✦        ││
│ ┌─[kaiju] Leo ─────────────┐ │      │ └───────────────────────────┘│
│ │▌Feed cat       [✓ Done] ⋯│ │      │ sr-only: "Math packet done"  │
│ └──────────────────────────┘ │      │ focus → next Done control    │
└──────────────────────────────┘      └──────────────────────────────┘
```

### Pet experience

**Choose, name, and nest.** My profile gains a **Nook**: a large habitat card where the pet
lives. Choose one of five species, name it, pick coat/belly colors, a marking, an outfit, an
accessory, and a curated Nook mat/backdrop. Live preview; explicit save; optional skip. A member
can change their pet later from the Nook. The Nook is the showcase; it is not a separate economy
or room-decorating game.

**Where pets live.**

| Surface | Presence | Why |
| --- | --- | --- |
| Today / My Todos | Perches on the Today zone sign; 56–64px pet, no extra content row | The companion belongs to the day without costing a banner |
| Family | One pet per member on their cabin header; Family opens with a camp strip of member Nooks | Household pets visibly inhabit the shared camp |
| Routines | Sits by the routine zone sign; no pet on every routine card | Presence without implying extra obligation |
| History | Small silhouette stamp on member headings and a journal mark on completed cards | Keeps identity in the record without noise |
| Completion | Confirmed species reaction at the card/perch; card settles; existing leaf/ray effect becomes subtle | The camp reacts where the work happened |
| Family "campfire" moment | Pets gather/glow near the camp strip based only on recent confirmed household completions | A gentle shared-lift moment, not a streak or score |
| Empty / loading / error | Napping pet on a nap-spot card; static shelter silhouette while loading; attentive neutral pose on error | Fits the place, never guilt-trips or fakes state |
| Sign-in, security, activation, forms, dialogs | Absent | Trust and focus surfaces stay clear |

**Derived liveliness, not pet maintenance.** There is no stored hunger, mood, health, or streak.
"Camp liveliness" is derived client-side from confirmed completion timestamps already returned by
the API (for example, recent household completions make the camp strip lively for a while, then
settle). A quiet day simply shows a calm camp; it never triggers sad pets or loss. Reloading is
safe because it recomputes from confirmed data, and no extra write or background job is added.

**Starter recipes.**

| Pet | Look | Outfit / accessories | Favorite spots |
| --- | --- | --- | --- |
| Fox — "Ember" | Ember orange, cream bib, dark socks | Trail bandana, camp beanie, leaf pin | Today sign, Nook, campfire |
| Kaiju — "Mossback" | Sage/plum scales, rounded dorsal plates, cream belly | Raincoat, flower crown, pebble pack | Garden, campfire, Nook |
| Cat — "Mochi" | Tabby/cream/charcoal, curled tail | Collar, bell, leaf pin | Today sign, Nook, nap spot |
| Dog — "Biscuit" | Honey/white/russet, floppy ear | Bandana, field cap, rope toy | Cabin door, Today sign, Nook |
| Bison — "Bramble" | Cedar/slate/cream shaggy mane, horns | Knit scarf, flower behind ear, trail vest | Campfire, Family camp, Nook |

### Extensibility and portability

Packs emphasize **allowed places and poses**. Each pack declares which runtime spots it supports
from a fixed vocabulary — `nook`, `todaySign`, `cabin`, `routineSign`, `napSpot`, `campfire` — plus
its layers, palette slots, items, poses, and reactions. Placement logic picks a supported spot per
surface; if a pack lacks one, it falls back to the Nook or silhouette. Packs cannot position
themselves outside those slots or add new surfaces without runtime work.

A kid can contribute a new creature by supplying layers, colors, poses, a few items, and allowed
spots, then running the validator and preview. The surface slots belong to the host app, so the
same pack can appear in another family app that exposes different pet surfaces.

**First storage shape:** a separate `PET#<memberId>` record with its own version, plus self-only
`GET/PUT /api/v1/pets/me` routes, pet capabilities, directory summaries, and `childRemovalSteps`
coverage. Because the Nook placement/mat and pet identity are a distinct domain from base profile
fields, this keeps the contract ready to lift out. It costs one new route/Lambda wiring and
cascade work.

**Extraction path:** this is the most formal shared-module story. Build `family-pet` with three
pieces: `PetProfileStore` adapter, pack runtime/renderer, and a **PetSurface** placement API that
host apps mount (`<PetSurface name="header">`, `<PetSurface name="profile">`, etc.). Move it into
`family-app` when a second app adopts it. A future shared identity service keyed by `sub` can
replace the storage adapter without changing packs, placement, or renderer. `family-paas` remains
infrastructure-only.

### Effort and risks

**Effort: high.** The zone color system touches every list and page; the separate pet record/API
adds backend and cascade work; the Nook and placement slots add more UI than A or B. Art still
needs the same five starter packs, plus a nook mat/backdrop treatment.

**Risks:** colored zones can overwhelm the task content if applied too widely; pets can add
clutter if perches expand into multiple animations per page; "habitat" can slide into a virtual
world if scope is not fenced. Keep the camp within the real UI: zone headers, cards, Nook, and
one reaction at a time. Measure vertical density at 390px and 200% zoom.

**Choose this if:** "inhabited by your best buddy" is the highest priority, you want the most
distinctive visual break from v1, and you are willing to invest in the zone system and placement
model. It has the highest ceiling and the highest design/implementation risk.

## Comparison

| Dimension | A — Field Companion | B — Paper Menagerie | C — The Clearing |
| --- | --- | --- | --- |
| Primary feeling | Companionship in the moment | Self-expression and ownership | Pets inhabiting a family place |
| Card language | Two-tone field cards with strong color caps | Light member-wash collectible cards with sticker stamps | Zone-banded camp cards on a physical board |
| Main color source | Bold member caps + zone stamps | Member washes, editions, pet palette, shelf | Zone families + member notches + Nook |
| Pet's home | Companion perch above the list | Profile, cards, family shelf, studio | Nook, zone signs, member cabins, camp strip |
| Completion moment | Perch reaction + card settle | Stamp hop + stamped card | Species reaction in the zone + card settle + optional camp liveliness |
| Customization emphasis | Palette + a few outfits; relationship first | Deepest studio: coat, marking, outfit, accessory, backdrop | Slots + Nook backdrop/mat and favorite spots |
| Backend/infra cost | New pet record, route, capabilities, cascade | Optional field on existing Profile; no new route | New record/route/capabilities/cascade + placement contract |
| Portability seam | Separate store + shared renderer | Shared renderer + Profile field; migrate later | Shared store + renderer + app-mounted surface slots |
| Relative effort | Medium | Medium (low backend, high art/studio) | High (visual system + habitat + backend) |
| Biggest risk | Perch feels decorative if reactions are weak | Customization feels like profile decoration, not presence | Clutter, density, and scope creep |
| Best fit | Emotional companion with calm task UI | Kids' customization + simplest profile reuse | Bold, signature "inhabited" experience |

## Recommendation

If choosing one direction to build first, **Paper Menagerie (B)** is the safest complete bet: it
answers the two style requests strongly, makes the pet an owned part of the profile, gives kids the
deepest customization surface, and reuses the existing versioned Profile endpoint and cleanup
cascade instead of adding infrastructure. Its main gap is "liveliness," which can be covered by
adopting Field Companion's confirmed perch/completion behavior without changing its storage model.

If the emotional relationship is more important than the customization studio, **Field Companion
(A)** is the cleanest expression of "my buddy is happy when I finish." If you want the boldest
visual reinvention and are willing to invest accordingly, **The Clearing (C)** has the highest
ceiling and the most explicit design for pets around the UI.

Whichever direction wins, build the shared pack format, validator, and app-neutral renderer first.
That keeps the five starter pets, future kid-designed pets, and eventual `family-app` extraction
independent of the chosen card layout.

## Decisions Needed

1. **Direction:** pick A, B, or C — or a named hybrid (for example, B's studio and Profile storage
   with A's companion moment).
2. **Portability timing:** is household-scoped enough for v2, with a later `sub`-keyed shared
   store? Or should pets follow a person across apps immediately? (Doing it later is much cheaper
   and still preserves the seam.)
3. **Ownership and permissions:** self-only customization for everyone, including children?
   Should a parent be able to pick a starter pet when creating a child account, or only the child
   edits it?
4. **Customization depth:** palette + one marking + one outfit + one accessory for launch, or a
   larger wardrobe/favorite-spot system?
5. **One active pet vs collection:** confirm one active pet per member at launch with no unlocks
   or collection meta.
6. **Art production:** who creates/reviews the five starter packs and shared item library, and
   what quality bar/visual template is required for contributions?
7. **Spec revision:** confirm the intentional replacement of "continuous rows" and "no mascots"
   in `visual-design-foundation`, while keeping the no-points/no-streaks/no-gamification guardrails
   and the existing accessibility/completion contracts.

Next design step after a direction is chosen: one standalone HTML reference covering compact and
wide My Todos/Family, the pet setup/customization surface, completion, empty, loading, error, and
reduced-motion states, as required by the current design-review workflow.
