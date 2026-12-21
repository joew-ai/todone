# Weekly and monthly recurring rounds verification

Local implementation evidence, 2026-12-21. No deployment, authenticated Terraform plan/apply, AWS
credential access, paid monitoring provisioning, or live-provider smoke occurred.

## Prerequisite gate status

Daily recurrence is implemented, archived, and locally verified as recorded in
[daily-recurrence-verification.md](daily-recurrence-verification.md). The approved production
deployment smoke and human acceptance required by task 1.1 remain externally blocked: this
credential-free workspace cannot verify a human-owned production smoke. Local weekly/monthly
implementation was applied at the project owner's explicit request and is not evidence of a
successful production deployment.

## Delivered contract

- Recurrence templates support `frequency` (`DAILY`/`WEEKLY`/`MONTHLY`), weekly `weekday` (0 Sunday
  through 6 Saturday) and monthly `dayOfMonth` (1–31), with frequency-specific validation rejecting
  missing, out-of-range, or cross-cadence fields before target reads or writes. Existing templates
  and generated Todos without a frequency field read as `DAILY` and persist normalized daily
  values on their next write.
- New templates wait for the next cadence boundary: next household-local date for daily, next
  Sunday for weekly (including creation on Sunday), and next month's first day for monthly.
  Future-only edits preserve generated Todos; frequency changes move `startsOn` to the next
  boundary of the new cadence.
- Server reconciliation creates one ordinary generated Todo per `(templateId, cadence round key)`:
  weekly Sunday start dates with the selected due weekday and monthly `YYYY-MM` keys generated on
  the first with due days clamped independently to each month's last day. Repeated/concurrent runs
  converge through the conditional round marker; current-period-only reconciliation never
  backfills elapsed days, weeks, or months.
- Rollover marks incomplete active rounds `MISSED` only after their cadence period ends (local day,
  Saturday end for weekly rounds, calendar month end for monthly rounds). Archive-as-irreversible
  `SKIPPED`, due-date and completed-reopen detachment, parent missed correction, deletion preserving
  the template, chronological history, tenant isolation, and child-removal purge cover every
  cadence. `reconcileDailyRecurrence` remains a compatibility alias for the cadence-aware
  `reconcileRecurrence`.
- Routine management adds progressive daily/weekly/monthly frequency controls, weekly due-weekday
  selection, monthly due-day input with short-month clamping explanation, next-boundary and
  future-only copy, and cadence-specific active/history context without cadence-specific themes or
  calendar dashboards. Accepted states are recorded in
  [docs/ux/references/weekly-monthly-rounds.html](../ux/references/weekly-monthly-rounds.html).
- Weekly/monthly reuse the existing central `recurrence.template.*`, `recurrence.missed.correct`
  and isolated `recurrence.generate` capability boundaries; no feature-local authorization or new
  grant is introduced. Invalid cadence combinations and cross-household/role denials are covered
  before side effects, and creation replay stays caller-bound.

## Automated checks

| Check | Evidence |
| --- | --- |
| `npm run verify-local` | Passed format, lint, typecheck, 999 unit tests, 88 integration tests, production PWA build, 15 build-only Lambda artifacts including `recurrence` and `todos`, and strict OpenSpec validation (12 passed). |
| Full E2E browser suite | `npm run test:e2e` passed 395 tests across Chromium compact/medium/wide, Firefox wide and WebKit wide, including cadence create/edit/clamping, weekly/monthly generated context, daily regressions and child read-only history. |
| Full accessibility suite | `npm run test:a11y` passed 105 tests including weekly/monthly list/edit controls, axe WCAG A/AA, 320-pixel reflow and 200-percent text enlargement under ignored `test-results/`. |
| Terraform | `terraform fmt -check -diff terraform` and `terraform -chdir=terraform validate` passed. No plan/apply/publication was run. |
| Unit/integration coverage | Covers Sunday/weekly keys, year-month keys, mid-period creation, frequency and schedule edits, retirement, current-only reconciliation, month lengths, February clamp reset, leap years, DST date boundaries, repeated/concurrent idempotency, tenant isolation, Archive-as-skip, due/reopen detachment, missed correction, deletion, legacy daily read compatibility, child-removal cascade for non-daily templates, and history access plus handler validation/denial-before-side-effect checks. |
| Diff/scope | `git diff --check`; no dependency changes. |

## Accessibility, responsive and visual review

- `tests/a11y/recurrence.spec.ts` captures ignored implementation screenshots for routine
  list/create/edit/retire, weekly/monthly controls, current and detached generated Todos, and
  missed/skipped/completed history at compact, medium, wide, 320-pixel reflow and 200-percent
  enlargement.
- Reviewed compact routine list (`Weekly · due Wednesday`, clamped monthly summary) and compact
  monthly edit screenshots directly: rows stay continuous full-width surfaces, cadence summaries
  remain secondary text, frequency controls are progressive and keyboard reachable, monthly
  clamping and next-boundary/future-only explanations are plain text, focus remains visible, and
  there is no horizontal overflow. Wide composition keeps the same routine hierarchy without
  cadence-specific color or calendar decoration.
- Keyboard review covers frequency selection, weekday/month-day entry, validation, save/cancel,
  retire/skip confirmation, correction and child read-only history. Reduced-motion behavior reuses
  ordinary state feedback without new animation.
- Limitations: automated screenshots and semantics do not certify a live screen-reader speech pass
  or physical iPhone/iPad behavior. No production deployment or live provider smoke was performed.

## Migration, rollback and operator handoff

- Existing daily templates and generated Todos require no backfill; missing `frequency` reads as
  `DAILY`, and daily round markers retain their existing `YYYY-MM-DD` key shape.
- Staged rollout order: deploy cadence-compatible Todo/template handlers first, then enable the
  cadence-aware recurrence scheduler, then release the frontend controls. Rollback disables new
  cadence editing/scheduling while preserving daily behavior and generated Todo history: roll back
  the frontend and stop future generation, but retain cadence-aware handlers and child-removal
  cleanup while non-daily round keys, metadata, or history exist. An older handler cannot validate
  monthly `YYYY-MM` round keys or preserve cadence fields on edit.
- Release publication, authenticated Terraform planning/apply and live smoke remain human
  release-owner responsibilities; only local verification evidence is supplied here.
