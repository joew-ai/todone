## 1. Shared Foundation

- [x] 1.1 Add shared `PageSurface`, header `AccountMenu`, and reusable `MemberSelect` components plus updated design tokens/styles.
- [x] 1.2 Apply consistent page surfaces across Family, Todos, Routines, profile, security, child, and onboarding screens; remove profile-tinted Todo canvas and use a neutral modal backdrop.
- [x] 1.3 Move My profile, Security settings, and Sign out into the persistent header account menu; remove page-level Sign out and dedicated Refresh buttons.

## 2. Forms and Scheduling

- [x] 2.1 Replace label buttons with an accessible GitHub-style autocomplete combobox with create/select listbox options and selected chip.
- [x] 2.2 Replace assignee and Repeat radio lists with dropdown selects for Todos and routines.
- [x] 2.3 Add routine Start date date picker with optional API/client `startsOn`, future-only boundary resolution, and plain-language routine copy.
- [x] 2.4 Write shorter, friendly routine helper and retirement copy.

## 3. Completion and Child Routines

- [x] 3.1 Replace the ambiguous completion circle with an explicit Done pill while preserving server-confirmed celebration, focus, and reduced-motion behavior.
- [x] 3.2 Record four toggleable completion-control options in `docs/ux/references/completion-controls.html` for owner selection.
- [x] 3.3 Add a Routines tab on child My Todos and server-side read-only scoping to each child's own active assigned routines.

## 4. Verification

- [x] 4.1 Add/update unit and integration tests for routine start dates, child template scoping, combobox keyboard behavior, and updated form/account-menu flows.
- [x] 4.2 Update Playwright and accessibility tests for labels, assignees, schedules, header account menu, child routines, and removed Refresh buttons.
- [x] 4.3 Run format check, lint, typecheck, unit tests, integration tests, build, Playwright E2E, accessibility checks, and review representative screenshots.
- [x] 4.4 Update product/UX/security/architecture/verification documentation and reconcile this OpenSpec change.

## 5. Pre-Launch Follow-Up

- [x] 5.1 Remove separate no-match and duplicate-existing label messages above the combobox options.
- [x] 5.2 Preserve the trailing action area during completion so the Done control stays in place, and move completion status feedback to a visually hidden live region.
- [x] 5.3 Hide the Routines link in the child header while keeping the My Todos Routines tab.
- [x] 5.4 Sort active Todo lists by due date descending with undated Todos last; sort child and parent history by completion date descending.
- [x] 5.5 Show original due dates in history and a red overdue indication for completed-past-due Todos.
- [x] 5.6 Add unit, E2E, and accessibility coverage and rerun required verification.

## 6. Final Header and Brand Polish

- [x] 6.1 Create five visual logo concept options in `docs/ux/references/logo-options.html` for owner selection, including clipboard/checks, carved tree stump, leaf check, summit trail flag, and topographic check.
- [x] 6.2 Add a repeat-loop icon to the Routines header link and move Create Todo into the right-justified header action group beside the profile menu.
- [x] 6.3 Add layout/reflow coverage and rerun required verification.

## 7. Selected Brand Mark

- [x] 7.1 Refine the summit trail flag concept into a clean single-peak, solid-pennant mark that stays legible at 22px and apply it to the app and fallback headers.
- [x] 7.2 Record the accepted/refined concept in the logo reference and documentation, then rerun verification.

