# Pre-launch UX refinement verification

Local verification on 2026-12-22. No production deployment, authenticated Terraform plan/apply,
AWS credentials, or live-provider checks were run.

## Scope delivered

- Shared `PageSurface` applied across signed-in and onboarding pages, compact continuous surfaces,
  bordered/rounded paper on wider layouts, neutral warm-gray modal backdrops, and no profile-tinted
  child Todo content background.
- Persistent header `AccountMenu` with identity, My profile, Security settings, and Sign out;
  page-level Sign out removed from Family, My Todos, and profile surfaces where the header is
  available. Escape/outside-click close behavior and accessible disclosure state are covered.
- GitHub-style label autocomplete combobox with debounced prefix search, listbox keyboard
  navigation, inline Create option, selected-label chip and clear control, reused on Todo creation,
  edit, and routine forms.
- `MemberSelect` dropdowns with selected profile-color swatch for Todo and routine assignment;
  native selects for routine Repeat and weekday; routine Start date with shared future-only boundary
  resolution and friendly copy.
- Explicit labelled Done pill completion control with existing server-confirmed pop/bloom/collapse,
  focus movement, announcement, reduced-motion behavior, and conflict Reload list action. Four
  toggleable completion options are retained in `docs/ux/references/completion-controls.html` for
  owner selection; the implemented default is the Done pill.
- Removed dedicated Refresh buttons; read failures and conflicts expose Try again/Reload list.
- Child read-only Routines tab on My Todos backed by server-scoped `recurrence.template.read` (own
  active assigned templates only, empty management actions).

## Automated checks

| Check | Result |
| --- | --- |
| `npm run verify-local` | Passed format check, lint, typecheck, 1009 unit tests, 91 integration tests, production PWA build, 15 build-only Lambda artifacts, and strict OpenSpec validation (13 passed). |
| `npx playwright test tests/e2e --reporter=line` | 415 passed across Chromium compact/medium/wide, Firefox wide, and WebKit wide. |
| `npx playwright test tests/a11y --reporter=line` | 105 passed including axe WCAG A/AA, 320px reflow, 200% text zoom, account-menu open state, label combobox states, routine forms, and child Todo styling. |
| Diff/scope | `git diff --check` and Prettier checks clean; no dependency or infrastructure changes. |

## Visual, interaction and accessibility review

- Reviewed implementation screenshots from the ignored Playwright output for compact routine
  creation (dropdowns, date picker, plain-language helper copy), label suggestions/selected chip,
  active Todo rows with the Done pill, and routine lists.
- Verified account-menu open/close, Escape focus return, profile/security navigation, sign-out
  clearing, and no page-level Sign out/Refresh controls on child Todo pages.
- Verified My Todos uses the shared paper surface (`rgb(255, 252, 246)`) regardless of profile
  color and that routine form controls stay within 320px reflow/200% zoom in WebKit.
- Completion effects were not changed from the existing server-confirmed deterministic behavior;
  automated reduced-motion checks still pass. The four-option completion reference is standalone
  and not wired to production data.

## Limitations and owner decisions

- Physical iPhone/iPad touch behavior, a named screen-reader speech pass, and live local-auth smoke
  were not rerun in this pass; automated keyboard, axe, reflow/zoom, and browser-engine coverage are
  the local evidence.
- Owner should preview `docs/ux/references/completion-controls.html` and confirm whether the Done
  pill stays the default or another option should be swapped in.
- Routine start dates follow the existing next-boundary rule: a chosen date is resolved forward to
  the next legal cadence boundary (Sunday for weekly, first-of-month for monthly) and an
  already-started period is never generated.
- Child Routines shows only active routines assigned to that child; retired and sibling routines
  remain hidden server-side.
