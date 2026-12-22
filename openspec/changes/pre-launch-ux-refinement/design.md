## Context

The app already has a shared visual token layer, capability-driven navigation, server-confirmed completion effects, and routine management. Pre-launch feedback requests a consistency sweep rather than new product domains.

## Goals / Non-Goals

**Goals:** Reduce visual clutter in forms and header, make completion and routine scheduling clearer and more pleasant, align all page surfaces and modal treatment, remove dead controls, and give children read-only visibility into their own routines.

**Non-Goals:** New roles, routine management for children, arbitrary recurrence rules, calendar dashboards, notifications, swipe-only completion, or new dependencies.

## Decisions

- Introduce `PageSurface` with shared compact full-bleed and medium/wide bordered-rounded paper styling; apply it to every signed-in page. Remove profile-color Todo canvas tinting and use a neutral warm-gray modal backdrop.
- Build a reusable accessible label combobox (`TodoLabelField`) with `role="combobox"`, listbox options, keyboard navigation, inline create option, selected-label chip, debounce, and existing error/retry states.
- Build `MemberSelect` wrapping a native select with an optional selected-member color swatch; use it for Todo and routine assignees. Use native selects for routine repeat and weekday.
- Add optional `startsOn` to recurrence template create/edit contracts. Resolve it through shared `resolveRecurrenceStartDate` to the next legal cadence boundary on or after the later of the requested date and the next boundary after today; unchanged/omitted edit values preserve existing dates and never backfill already-started periods.
- Move profile/settings/Sign out into `AccountMenu` in the header using an accessible disclosure with Escape/outside-click close. Keep recovery-surface sign-out only where the signed-in header is unavailable.
- Allow active children to call `recurrence.template.read` and filter the response server-side to their own active assigned templates with empty contextual actions. Add a Routines tab on My Todos linking to the read-only routine page.
- Replace the completion circle with a labelled Done pill sharing the existing server-confirmed pop/bloom/collapse behavior. Record four toggleable options in `docs/ux/references/completion-controls.html`.

## Visual and UX Direction

- Shared surface hierarchy follows Family Management and the visual foundation: compact continuous full-width rows, bordered/rounded paper on wider layouts, consistent headings/actions/metrics, and accessible focus rings.
- Todo rows keep title/meta hierarchy with a trailing explicit Done pill and overflow actions. Compact rows avoid cramped multi-column layouts and retain 44px targets.
- Routine form helper copy is short and conversational; the start date helper shows the resolved first Todo date. Weekly/monthly start dates explain Sunday/first-of-month behavior plainly.
- Child My Todos and Routines use the same readable paper treatment as parent pages; no profile-colored content background.
- Header navigation keeps only primary role destinations; account actions live in the avatar menu.

## Risks / Trade-offs

- Custom combobox keyboard/focus behavior needs component and browser coverage; native assignee/repeat selects minimize risk.
- Child routine reads broaden an existing capability from parent-only; server-side filtering by assignee and active status plus security-negative tests is mandatory.
- Start date normalization may move a chosen date to the next legal cadence boundary; visible helper text communicates the resolved date.

## Migration Plan

- `startsOn` is additive in create/edit payloads; omitted values keep existing default behavior and existing template records require no backfill.
- Child template reads reuse the existing route and add server filtering; old clients are unaffected.
- Rollback can restore the previous UI components without data migration; templates with user-selected `startsOn` remain valid date-only values.
