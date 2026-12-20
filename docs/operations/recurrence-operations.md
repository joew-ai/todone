# Daily recurrence operations

Daily recurrence uses the existing Todone table, Lambda runtime role, CloudWatch Logs, and
CloudWatch Embedded Metric Format. It adds no paid monitoring, alerting, queues, or additional
datastores.

## Schedule and service boundary

- `lambdas/recurrence/index.ts` runs as the `recurrence` Lambda on the EventBridge rule
  `cron(5 * * * ? *)` (hourly at 5 minutes past the hour). Hourly execution covers every
  household-local day boundary and DST transition without per-household timers.
- The handler authorizes only the separate `recurrence-service` principal with
  `recurrence.generate`. It accepts no HTTP request or caller identity and cannot inherit parent or
  child capabilities.
- Each run queries only the active-template and rollover indexes, reads stored household
  timezones, marks rollover-bound active rounds older than the household-local date as `MISSED`,
  and creates at most the current local day's Todo for eligible templates. It never backfills
  elapsed dates.

## Privacy-safe diagnosis

1. Filter the `recurrence` Lambda log group for route `recurrence.daily`. Success emits one
   structured request record with status `200`, duration, and outcome `success`.
2. Partial or total failures emit status `500`, outcome `error`, and error code
   `RECURRENCE_GENERATION_FAILED`, plus the same counter metrics. No titles, names, household or
   member identifiers, tokens, or raw dependency messages are logged.
3. Inspect free embedded metrics in namespace `Todone/Api`, dimension `Job=daily-recurrence`:
   `RoundsGenerated`, `RoundsMissed`, and `GenerationFailures`. A non-zero
   `GenerationFailures` count on a run indicates at least one template/household could not be
   reconciled; the next hourly run retries safely because round creation is conditioned on one
   marker per `(templateId, householdLocalDate)`. Deterministic preconditions (an inactive or
   removed assignee member record, or a missing label) are skipped without incrementing
   `GenerationFailures`; active household template records are capped at 100.
4. For persistent failures, check generic Lambda health (invocation errors, throttles, table
   availability) and confirm the configured table environment variable exists. Do not add Todo,
   template, or member identifiers to log filters or tickets; use the request ID and aggregate
   counters.
5. A completed/skipped/missed round is never recreated. Product deletion leaves the round marker
   so a retry cannot resurrect deleted work. If an operator needs to verify current state, use
   authorized read-only table queries scoped to the household and avoid exporting user content.

## Recovery and rollback

- No manual backfill is supported or needed. If the schedule is late or fails for several days,
  the next run creates only that day's round; elapsed missing dates remain absent by design.
- Pausing or removing the EventBridge rule stops future generation without deleting templates,
  round markers, or already-generated Todos. Re-enabling reconciles the current local day only.
- Rolling back application artifacts should retain a handler that understands recurrence keys and
  child-removal deletion before accepting new writes; old builds must not be allowed to orphan
  recurrence templates/rounds during child removal. Rollback of the schedule alone is safe for
  existing Todos, which remain ordinary current/historical records.
- Generation never requires a user login. A local development stack is not a production
  scheduler; local verification invokes the repository/service boundary directly or builds the
  Lambda artifact.
