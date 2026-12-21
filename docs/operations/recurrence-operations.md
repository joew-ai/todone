# Recurring round operations

Daily, weekly, and monthly recurrence use the existing Todone table, Lambda runtime role,
CloudWatch Logs, and CloudWatch Embedded Metric Format. It adds no paid monitoring, alerting, queues, or additional
datastores.

## Schedule and service boundary

- `lambdas/recurrence/index.ts` runs as the `recurrence` Lambda on the EventBridge rule
  `cron(5 * * * ? *)` (hourly at 5 minutes past the hour). Hourly execution covers every
  household-local day boundary and DST transition without per-household timers.
- The handler authorizes only the separate `recurrence-service` principal with
  `recurrence.generate`. It accepts no HTTP request or caller identity and cannot inherit parent or
  child capabilities.
- Each run queries only the active-template and rollover indexes, reads stored household
  timezones, marks rollover-bound active rounds `MISSED` after their local cadence period ends
  (day, Sunday-Saturday week, or calendar month), and creates at most the current period's Todo
  for eligible daily, weekly, or monthly templates. It never backfills elapsed periods.

## Privacy-safe diagnosis

1. Filter the `recurrence` Lambda log group for stable route `recurrence.daily` (retained for existing log filters and covering all cadences). Success emits one
   structured request record with status `200`, duration, and outcome `success`.
2. Partial or total failures emit status `500`, outcome `error`, and error code
   `RECURRENCE_GENERATION_FAILED`, plus the same counter metrics. No titles, names, household or
   member identifiers, tokens, or raw dependency messages are logged.
3. Inspect free embedded metrics in namespace `Todone/Api`, dimension `Job=daily-recurrence` (stable existing metric dimension covering all cadences):
   `RoundsGenerated`, `RoundsMissed`, and `GenerationFailures`. A non-zero
   `GenerationFailures` count on a run indicates at least one template/household could not be
   reconciled; the next hourly run retries safely because round creation is conditioned on one
   marker per `(templateId, cadence round key)`. Deterministic preconditions (an inactive or
   removed assignee member record, or a missing label) are skipped without incrementing
   `GenerationFailures`; active household template records are capped at 100.
4. For persistent failures, check generic Lambda health (invocation errors, throttles, table
   availability) and confirm the configured table environment variable exists. Do not add Todo,
   template, or member identifiers to log filters or tickets; use the request ID and aggregate
   counters.
5. A completed/skipped/missed round is never recreated. Product deletion leaves the round marker
   so a retry cannot resurrect deleted work. If an operator needs to verify current state, use
   authorized read-only table queries scoped to the household and avoid exporting user content.

## Recovery, migration, and rollback

- No manual backfill is supported or needed. If the schedule is late or fails for several days,
  weeks, or months, the next run creates only the current period's round; elapsed missing periods
  remain absent by design.
- Pausing or removing the EventBridge rule stops future generation without deleting templates,
  round markers, or already-generated Todos. Re-enabling reconciles only the current period.
- Existing daily templates need no data rewrite: records without a `frequency` field read as
  `DAILY`, and responses/writes normalize them to `DAILY` as they are edited. For staged rollout,
  deploy the Todo/template read-write handlers first (accepting cadence fields while treating
  omitted frequency as daily), then enable the recurrence scheduler paths, then release the
  frontend cadence controls. Never run an old scheduler build against a table containing
  non-daily templates.
- For rollback that preserves existing generated Todo history, first disable cadence editing by
  rolling back the frontend (or stopping recurrence mutation traffic) and stop the scheduler from
  generating further rounds. Keep the cadence-aware Todo/template handlers and child-removal
  cascade deployed while non-daily templates, round markers, or history exist; an older handler
  cannot validate monthly `YYYY-MM` round keys or preserve cadence fields on edit. Daily templates
  and Todos remain readable and generated history remains ordinary current/history work. Only
  retire or remove non-daily templates after their history is intentionally preserved or exported
  under the approved operator procedure.
- Generation never requires a user login. A local development stack is not a production
  scheduler; local verification invokes the repository/service boundary directly or builds the
  Lambda artifact.
