# Verification — organize-todos-with-labels

Local evidence, 2026-12-15. No deployment, authenticated Terraform plan/apply, AWS credential
access or live-provider check occurred.

- `npm run verify-local`: format, lint, typecheck, 898 unit tests, 80 integration tests, production
  build, 13 build-only Lambda artifacts and strict OpenSpec validation passed.
- Review follow-up: capped households at 100 labels with conditional `LABEL_COUNT` updates, limited
  suggestions to 20 rows, replaced full-history usage scans with bounded per-label projection probes,
  skipped label-option recomputation on continuation pages, and debounced/aborted label searches.
  Added cap/limit and debounce/cancellation coverage.
- `npx playwright test tests/e2e/todo-labels.spec.ts tests/a11y/todo-labels.spec.ts`: 25 passed
  across Chromium compact/medium/wide, Firefox wide and WebKit wide.
- Full Chromium compact `tests/e2e tests/a11y`: 87 passed after additive label fixture updates.
- Label a11y captures: 10 passed, including axe WCAG A/AA, 320-pixel reflow and 200-percent
  enlargement for suggestion, selected, create and filtered-empty states.
- Manual visual review: compact label create/no-match/create form and child filtered-empty/320-pixel
  states reviewed. Labels remain secondary text; create versus select is explicit; filters stack
  without overflow and clear-filter focus returns to the select.

- Remaining review notes also addressed: read client helpers use named option objects instead of
  positional `send`/`labelId` arguments, and Terraform now validates with the `todos` Lambda and
  all twelve JWT-protected Todo routes, including label endpoints, registered.

Detailed evidence and limitations: `docs/testing/todo-labels-verification.md`.
