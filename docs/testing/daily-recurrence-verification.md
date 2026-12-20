# Daily recurring rounds verification

Local implementation evidence, 2026-12-19. No deployment, authenticated Terraform plan/apply, AWS
credential access, paid monitoring provisioning, or live-provider verification occurred.

## Delivered contract

- Separate parent-managed daily `RecurrenceTemplate` records support create/edit/retire with
  household-local next-day activation, future-only edits/retirement, retained retired identity,
  and completed-receipt replay for creation. Template reads include household labels; children
  cannot read or mutate templates.
- Server-side reconciliation runs under the isolated `recurrence-service` principal and hourly
  EventBridge schedule, using the stored household IANA timezone. It creates at most one ordinary
  generated Todo per `(templateId, householdLocalDate)`, marks rollover-bound active rounds from
  elapsed local days as `MISSED`, never backfills elapsed dates, and deletes no prior history.
- Generated Todos are ordinary canonical Todos with `templateId`/`roundDate` provenance and
  optional detached marker. They support ordinary active edit/completion/label/deletion behavior,
  irreversible Archive-as-`SKIPPED` without reason, due-date detachment, completed-reopen/undo
  detachment, parent `MISSED`-to-`COMPLETE` correction recording parent/time, immutable historical
  missed/skipped metadata, and chronological member history with explicit status text plus a
  restrained red missed warning.
- Full child removal extends `childRemovalSteps` with recurrence template/round cleanup, including
  reassigned generated Todos, projections, rollover/scheduler indexes, creation receipts and
  restricted audit snapshots, before identity deletion and username release.
- Shared capability registry and central policy add `recurrence.template.read`,
  `recurrence.template.create`, `recurrence.template.manage`, contextual
  `recurrence.template.edit`/`retire`, parent `recurrence.missed.correct` and isolated service
  `recurrence.generate`. Matrix, API, data-model, threat-model, capability rollback and operations
  docs were updated. See `docs/ux/references/daily-recurring-rounds.html` for the accepted compact
  and wide reference states and `docs/operations/recurrence-operations.md` for low-cost diagnosis.

## Automated checks

| Check | Evidence |
| --- | --- |
| `npm run verify-local` | Passed format, lint, typecheck, 982 unit tests, 86 integration tests, production PWA build, 15 build-only Lambda artifacts including `recurrence`, and strict OpenSpec validation (12 passed) after PR review follow-up. |
| Full E2E browser suite | `npm run test:e2e` passed 380 tests across Chromium compact/medium/wide, Firefox wide and WebKit wide, including 25 recurrence browser cases (run before the final routine empty-state button placement polish). |
| Full accessibility suite | `npm run test:a11y` passed 100 tests, including 20 recurrence cases checking axe WCAG A/AA, 320-pixel reflow and 200-percent text enlargement (run before the final routine empty-state layout polish). |
| Targeted recurrence browser suite | `npx playwright test tests/e2e/recurrence.spec.ts tests/a11y/recurrence.spec.ts` passed 50 tests across all configured projects after PR review follow-up. |
| Terraform | `terraform fmt -check -diff terraform` and `terraform -chdir=terraform validate` passed after adding the recurrence artifact, routes and hourly EventBridge rule. No plan/apply/publication was run. |
| Unit/integration coverage | Covers next-day activation, DST local date conversion, idempotent repeated/concurrent generation, current-only multi-day reconciliation, template edit/retirement, Archive-as-skip, missed correction, due/reopen detachment, labels, deletion preserving template, child-removal purge, preserved reassigned rounds, template ceiling/count release, deterministic precondition skips, tenant isolation, scheduler service boundary/privacy-safe logs, endpoint role/lifecycle/stale-version/replay/denial-before-side-effect behavior. |
| Diff/scope | `git diff --check`; no dependency changes. |

## Accessibility, responsive and visual review

- `tests/a11y/recurrence.spec.ts` captures 105 implementation screenshots under ignored
  `test-results/` covering routine active/retired list, create/edit form, retire dialog, empty,
  loading/failure retry, current and detached generated Todos, and missed/skipped/completed
  chronological history at compact, medium, wide, 320-pixel reflow and 200-percent enlargement.
- Reviewed compact routine list, 320-pixel create form and compact missed/skipped/completed history
  captures directly: rows remain continuous full-width surfaces, schedule/label/assignee context is
  secondary text, forms reflow at 320 pixels, missed status uses explicit text plus a restrained
  red dot/left border, skipped status does not rely on color, and navigation/current route remains
  unambiguous. Medium/wide/Firefox/WebKit captures passed the same automated axe, keyboard,
  overflow and reflow assertions.
- Keyboard review covers parent routine create/edit/retire, retire/skip confirmation dialogs,
  parent missed correction, child read-only history, focus/heading return and accessible status
  announcements. Reduced-motion behavior reuses ordinary state feedback without celebratory motion
  for skips, retirement, correction or rollover.
- Limitations: screenshots and automated semantics do not certify a live screen-reader speech
  pass or physical iPhone/iPad behavior. No production deployment or live Cognito smoke was
  performed; local browser tests use the documented Vite webServer and synthetic HTTP boundaries.
  The local development stack does not run the production EventBridge scheduler; local evidence
  invokes the service/repository boundary directly and builds the deployable artifact.

## Rollback and operator handoff

- Pausing/removing the EventBridge schedule stops future generation without deleting templates,
  round markers or existing Todos; re-enabling reconciles only the current local day.
- Existing generated Todos remain ordinary current/history records if handlers are rolled back,
  but rollback must stop recurrence writes and retain recurrence-child-removal deletion support
  before accepting new writes. No data migration is required for one-off Todos or unlabeled Todos.
- Release publication, authenticated Terraform planning/apply and live smoke remain human
  release-owner responsibilities; only local verification evidence is supplied here.


## PR review follow-up

Review feedback was addressed without weakening the approved behavior:

- Child removal now preserves generated rounds reassigned to another active member; active rollover-bound preserved rounds are detached as ordinary work, round markers are batch-deleted, and the template/count/index/receipt cleanup remains fail-closed. Added repository coverage for reassigned active and completed rounds.
- Removed the unused `HouseholdRepository.getHousehold()` addition instead of maintaining dead interface code.
- Reconcile generation now treats deterministic inactive-assignee or missing-label preconditions as skips rather than perpetual `GenerationFailures`; added a deterministic-precondition test.
- Added a household ceiling of 100 retained templates with conditional creation/release during child removal, cached `Intl.DateTimeFormat` per timezone, batched round-marker deletion, and tests for the ceiling and capacity release.
- Updated the authorization matrix delete row; closed the retire dialog on denied responses with a focused recoverable alert test; made `parseGlobalRow` synchronous; shared the API failure shape/status mapping through `apiClient.ts`; removed the unreachable nullable-label create branch; and ordered contextual template capability checks before version conflicts.
- Full E2E (380) and accessibility (100) suites were run before this follow-up; after the follow-up, `verify-local` (982 unit, 86 integration), Terraform validation, and the targeted recurrence browser suite (50) passed.
