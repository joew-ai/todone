# API Conventions

## Scope and base path

The public application API is JSON over HTTPS under `/api/v1`. Breaking contract changes require a new versioned base path or a coordinated migration. Browser code uses one typed API client configured with an explicit API origin; feature code does not construct arbitrary production URLs.

The foundation protected probe is:

```http
GET /api/v1/session
Authorization: Bearer <Cognito-ID-token>
```

A successful response has exactly these application fields:

```json
{
  "sub": "stable-cognito-sub",
  "username": "immutable-username",
  "expiresAt": "2026-08-05T18:30:00Z"
}
```

No household or profile data is returned by the foundation probe.

## Household bootstrap contracts

First-parent identity creation uses Cognito's public client directly rather than an application credential endpoint:

- `SignUp` receives `username`, `password`, `email`, and the registration gate password as temporary validation data for the pre-signup trigger. The gate password is not a Cognito user attribute and is never copied into application data or logs.
- `ConfirmSignUp` receives `username` and Cognito's email confirmation code. A successful confirmation activates the account and marks its email verified.
- `ResendConfirmationCode` supports an unconfirmed account whose original code expired or was lost.
- `ForgotPassword` receives `username`; `ConfirmForgotPassword` receives `username`, Cognito's recovery code, and the new password. User-facing initiation responses remain generic and do not disclose whether an account exists.

After Cognito authentication, the application resolves bootstrap state through:

```http
GET /api/v1/memberships/current
Authorization: Bearer <Cognito-ID-token>
```

An authenticated account without Membership receives the following base fields (plus additive capability metadata):

```json
{
  "membership": null
}
```

An active member receives the following base fields (plus additive capability metadata):

```json
{
  "membership": {
    "memberId": "opaque-member-id",
    "username": "river-parent",
    "role": "parent",
    "household": {
      "householdId": "opaque-household-id",
      "name": "Wegner Family",
      "timezone": "America/Chicago"
    }
  }
}
```

`{"membership": null}` means only that no user-membership lookup exists. It is not used for a
pending, inactive, credential-cutoff-rejected, or inconsistent record. On this authenticated
self-read, pending membership receives `403 MEMBERSHIP_PENDING_ACTIVATION`, inactive membership
receives `403 MEMBERSHIP_INACTIVE`, and inconsistent records receive `500 MEMBERSHIP_INCONSISTENT`.
A token without an `iat` later than the server-owned credential cutoff receives
`401 SESSION_REAUTHENTICATION_REQUIRED`. Each uses a safe message and request ID and exposes
no household, target, or stored identity values. These typed codes are a deliberate caller-only
extension approved for `rearchitect-session-management` on 2026-10-19. Ordinary protected
operations retain generic `403 MEMBER_ACCESS_UNAVAILABLE` and `500 INTERNAL_ERROR` denials.
Unknown service failures remain recoverable errors, never inferred membership outcomes.
The client routes an unattached identity to
household setup, a pending additional parent through activation, and inactive/stale access to a
generic sign-in or unavailable surface rather than treating either as a new household owner.

An unattached account creates its one household through:

```http
POST /api/v1/households
Authorization: Bearer <Cognito-ID-token>
Idempotency-Key: <opaque-client-generated-key>
Content-Type: application/json

{
  "name": "Wegner Family",
  "timezone": "America/Chicago"
}
```

The name is trimmed, must contain 1–80 Unicode characters, and must not contain control characters. The timezone must be an IANA name recognized by the server runtime. Unknown properties are rejected. Success returns `201 Created` with the same non-null `membership` representation as `GET /api/v1/memberships/current`. Reusing the same idempotency key with the same normalized input returns the original successful representation; reusing it with different input returns `409 Conflict`. An existing member's create attempt returns `409 Conflict`, invalid fields return `422 Unprocessable Content`, and missing or invalid authentication returns `401 Unauthorized`.

Neither bootstrap request accepts a household ID, member ID, role, username, email, or Cognito `sub` from the client. Household and membership identifiers are generated server-side, the caller comes from verified authorizer claims, and the initial role is always `parent`.

## Profile and family-directory contracts

An active member reads and version-writes only their own profile through `GET` and `PUT /api/v1/profiles/me`. The write body accepts exactly `displayName`, canonical `color`, and `version`; it never accepts a household ID, member ID, role, username, or Cognito `sub`. A missing profile reads as `{"profile": null}` so first-login parent setup can create version `0`; a successful create returns `201 Created` and subsequent writes return `200 OK`. A stale or skipped version returns `409 Conflict` without overwriting the saved profile.

Any active household member may read the safe family directory through:

```http
GET /api/v1/family-members
Authorization: Bearer <Cognito-ID-token>
```

The caller's verified `sub` resolves the household; the request accepts no target or household identifier. The response contains only `memberId`, immutable `username`, immutable `role`, activation state, current `displayName`/canonical `color` when a Profile exists, and stable `allowedActions`. Profile-less parents omit name/color and are identified by username and state. It is deterministically ordered by activation state, username, then member ID. Active child targets expose child-management actions only to active parents; self targets may expose self-profile actions. An active parent sees a pending parent with `family.pending-parent.resend-welcome`, `family.pending-parent.change-email-and-resend`, and `family.pending-parent.cancel`; a child receives active members only. Inactive records, recovery email, Cognito status/details, raw `sub`, household details, and cross-household records are never represented.

## Family-account management contracts

Every endpoint in this section authenticates first and resolves the caller's active Membership
before reading a target or invoking Cognito. The only exception is self activation, which resolves
the verified caller's matching pending Membership under its narrower contract. Route `memberId`
values identify targets only after the caller's household has been resolved; bodies never accept
`householdId`, `memberId`, `sub`, role, activation state, username ownership, or credential cutoff.

| Operation | Contract | Success | Retry and error rules |
| --- | --- | --- | --- |
| Create child | `POST /api/v1/family-members/children`; `Idempotency-Key`; body exactly `username`, `displayName`, `color`, `password` | `201` with the safe directory member; completed replay is `200` with the same member | Normalized global username conflict is `409 USERNAME_CONFLICT` with a username field error. A split Cognito/application result is generic `500` and requires operator cleanup before username retry. |
| Create additional parent | `POST /api/v1/family-members/parents`; `Idempotency-Key`; body exactly `username`, `email` | `201` with the safe pending directory member; completed replay is `200` | Same conflict and split-result rules as child creation. Email is accepted for delivery but omitted from the returned member and peer reads. |
| Activate additional parent | `POST /api/v1/parent-activations`; no body or target ID; caller has a renewed ID token after password setup and native email-attribute verification | `200` with the ordinary active current-Membership representation | Under exclusive pending-account ownership, server-verified `email_verified=true` and `email` claims must match the current private email binding before both Membership copies become active in one conditional DynamoDB transaction. Activation never administratively marks an email verified. Repeating after success returns the same active representation. Unattached, child, inactive, mismatched, or corrupt records cannot activate. |
| Reset child password | `PUT /api/v1/family-members/{memberId}/password`; body exactly `password` | `204` after permanent password replacement, global sign-out, and cutoff advancement | Password resets are not automatically replayed after an uncertain response and do not use an idempotency record containing or derived from the password. The UI requires a new explicit submission. Parent/pending/inactive targets are `403 TARGET_NOT_MANAGEABLE`; absent/cross-household targets are `404`. |
| Resend pending-parent welcome | `POST /api/v1/family-members/{memberId}/welcome-email-resends`; `Idempotency-Key`; no body | `204`; a completed replay is also `204` | Only the same-household pending parent state is valid. Cognito resend throttling is `429`; an uncertain send reports a generic request-ID failure and the UI does not claim delivery. |
| Change pending email and resend | `PUT /api/v1/family-members/{memberId}/pending-email`; `Idempotency-Key`; body exactly `email` | `204` after Cognito accepts the replacement and resend | The email and rendered message are never returned, logged, or stored in application records. Same target-state, throttling, and uncertain-send rules as resend. |
| Cancel pending parent | `DELETE /api/v1/family-members/{memberId}/pending-account`; `Idempotency-Key`; body exactly `{"confirmation": true}` | `204`; completed replay is `204` | Only a pending parent is targetable. Active parents and children are `403`; absence/cross-household is `404`. A split deletion requires operator cleanup. |
| Remove child | `DELETE /api/v1/family-members/{memberId}`; `Idempotency-Key`; body exactly `{"confirmation": true}` | `204` only after the complete deployed cascade and Cognito deletion | Missing/false confirmation is `422`. Parent or non-active-child targets are `403`; absence/cross-household is `404`. A partial cascade returns generic `500`, remains fail closed, and requires operator cleanup before username reuse. |
| Read own recovery email | `GET /api/v1/security/recovery-email` | `200 {"email":"…"}` to the owning active parent only | Children receive `403`. The value is `no-store`, private, and absent from logs and peer APIs. |
| Start own recovery-email replacement | `PUT /api/v1/security/recovery-email`; body exactly `email` | `202` after Cognito stages the new value and sends its verification code | Active-parent self only. The old verified value remains current. The browser completes Cognito `VerifyUserAttribute` with its access token; only then does Cognito promote the new value. The app client cannot directly write `email`, preventing a child from bypassing the parent-only API. |

Creation and lifecycle idempotency records bind the key to caller `sub`, route template, target
where present, and a one-way normalized-input digest that excludes passwords. They contain no
email, username, display name, profile value, or raw body. An idempotency key reused with different
non-secret input returns `409 IDEMPOTENCY_CONFLICT`. A request may replay only a confirmed complete
result; it never guesses that an identity-only or data-only partial result succeeded.

Known dependency unavailability before any external or persistence side effect may return `503`
with safe retry guidance. Once an operation might have changed Cognito or DynamoDB but cannot prove
the complete outcome, it returns generic `500 INTERNAL_ERROR` with the request ID. Todone provides
no automatic repair state machine or household repair UI; an authorized operator inspects and
cleans the orphan before the product retries the username or destructive transition.

The reset form lives at `/family/children/:memberId/password`; only the opaque member ID enters the URL. Its target is resolved from the parent's household directory. Parent/child route guards, missing-target fallback, cancel, Back/Forward, and reload never restore the password or replay a write. A successful reset response is empty and `no-store`. Cutoff writes require an existing lookup and cannot move the timestamp backwards; a concurrent equal/newer cutoff is confirmed with a strong read. Tokens issued in the same second as the cutoff are deliberately stale; a replacement sign-in token must be issued in a later second.

The local simulator returns `503 PASSWORD_RESET_UNAVAILABLE` before any credential mutation because its Cognito emulator lacks global sign-out. This is a known local capability limit, not a successful production reset.

## Authentication and authorization

- Protected requests use `Authorization: Bearer <Cognito ID token>` over HTTPS. Tokens MUST NOT appear in URLs, logs, error text, analytics, or persistent application data.
- API Gateway verifies configured issuer, audience, signature, and expiry before a protected handler runs.
- Handlers use API Gateway's verified authorizer claims, including `sub`, as caller identity. They do not re-verify the raw bearer token. Username, display name, body fields, route household IDs, and query parameters never establish ownership.
- Every household route resolves active Membership and applies the server-side authorization matrix in `docs/security/authorization-matrix.md`.
- A token may be cryptographically valid while Membership is absent, pending, inactive, inconsistent, or rejected by its credential cutoff. Only the specifically documented unattached bootstrap and pending-parent activation paths bypass the ordinary active-Membership requirement.
- CORS permits only explicitly configured local origins and the production PWA origin. CORS is not treated as authentication.

## Representation conventions

- Requests and responses use UTF-8 JSON with `Content-Type: application/json` unless a response has no body.
- Property names use `camelCase`. Enum wire values use stable uppercase names such as `ACTIVE` and `COMPLETE`.
- IDs are opaque strings. Clients MUST NOT infer type, ownership, ordering, or authorization from an ID.
- Calendar dates use `YYYY-MM-DD` and are interpreted in the Household IANA timezone.
- Monthly recurrence keys use `YYYY-MM`; weekly and daily keys use `YYYY-MM-DD` as defined in the date ADR.
- Instants use UTC RFC 3339 with `Z`, such as `2026-08-05T18:30:00Z`.
- Optional values are omitted or explicitly `null` only when the endpoint schema defines that choice. Empty strings do not stand in for missing values.
- Unknown request fields are rejected for mutation requests so misspelled or obsolete security-relevant fields do not pass silently.

## Resource and method conventions

- Paths use plural nouns for resources and no action verbs when an HTTP method expresses the operation.
- `GET` is read-only and safe to retry.
- `POST` creates a resource or represents a named transition that is not a simple replacement.
- `PATCH` updates only explicitly mutable fields and carries the current record version.
- `DELETE` is used only for specified deletion behavior and may require an explicit confirmation field or one-time confirmation token.
- List endpoints use bounded page sizes and opaque continuation tokens. A continuation token is validated against the caller, household, route, and filters before use.
- Sorting is deterministic and includes an opaque ID tie breaker.

Non-idempotent creates that may be retried require an `Idempotency-Key` header. The server binds a key to the authenticated caller, route, and normalized request and rejects reuse with a different payload. Lifecycle writes use record versions and conditional persistence. Repeated completion or generation requests return the one current outcome rather than creating duplicates.

## Status codes

| Status | Meaning |
| --- | --- |
| `200 OK` | Successful read or mutation returning a representation. |
| `201 Created` | Resource created; response contains the created representation and may include `Location`. |
| `204 No Content` | Successful operation with intentionally no representation. |
| `400 Bad Request` | Malformed JSON, unsupported field, or request-level validation failure. |
| `401 Unauthorized` | Missing, malformed, expired, or invalid authentication. No session or resource data is returned. |
| `403 Forbidden` | Authenticated caller lacks role or state permission for a resource already safely known in their household. |
| `404 Not Found` | Resource is absent or is not visible in the caller's household. Cross-household requests use the same response as absence. |
| `409 Conflict` | Duplicate normalized value, stale version, already-changed lifecycle, idempotency mismatch, or invariant conflict. |
| `422 Unprocessable Content` | Well-formed payload has field validation errors. |
| `429 Too Many Requests` | Cognito, API, or application throttling. |
| `500 Internal Server Error` | Unexpected failure with a safe request ID and no internals. |
| `503 Service Unavailable` | Known temporary dependency unavailability where retry may succeed. |

Authentication and cross-household responses MUST NOT reveal whether a username, household, member, Todo, label, or template exists, except where the approved product flow explicitly requires a same-household conflict such as label selection.

Within a safely resolved household, a known target with a prohibited role/state returns `403`.
An absent or cross-household target returns the same `404`. Persistence inconsistency is not
reported as expected absence or authorization denial: it returns generic `500` externally and a
coarse, non-identifying consistency outcome internally.

## Error contract

All application errors use one envelope:

```json
{
  "error": {
    "code": "VALIDATION_FAILED",
    "message": "Check the highlighted fields and try again.",
    "requestId": "01J...",
    "fieldErrors": [
      {
        "field": "timezone",
        "code": "INVALID_TIMEZONE",
        "message": "Select a supported IANA timezone."
      }
    ]
  }
}
```

`code` is a stable machine-readable value. `message` is safe, user-oriented text. `requestId` correlates with privacy-safe logs. `fieldErrors` is present only when useful and preserves no secret input. Stack traces, AWS identifiers, table keys, raw dependency messages, token claims, and request bodies are never returned.

## Conflict responses

A `409` caused by a stale version or already-completed operation returns the current safe resource representation when the caller remains authorized to read it. Otherwise it returns only the error envelope. The client presents refresh/retry guidance and never applies a false optimistic success.

## Caching and service workers

- Protected API responses send `Cache-Control: no-store` and are never stored by the service worker, Cache API, or shared browser caches.
- Authentication endpoints and responses also use `no-store`.
- Hashed public static assets may be immutable and cached. The application shell uses a revalidation strategy that permits a reviewed release and rollback to take effect.
- Logout clears application session material and protected in-memory state. It does not claim to revoke an already expired or separately stolen token.

## Observability

Each request accepts or receives a server-generated request ID. Responses expose that safe request ID. Structured logs contain timestamp, request ID, route template, method, status, latency, authenticated/denied outcome, and coarse error code only.

Metrics cover API error count, API latency, and authorization denials. Product usage, names, Todo titles, labels, credentials, JWTs, setup secrets, emails, and raw identifiers are excluded.

## Contract verification

Integration tests MUST prove:

- Missing, malformed, wrong-issuer, wrong-audience, and expired tokens fail before data access.
- The current-session success body has exactly `sub`, `username`, and `expiresAt`.
- Cross-household identifiers behave like absent resources and do not disclose data.
- Parent/child role rules and inactive membership are enforced server-side.
- Protected responses are not cacheable.
- Validation, conflicts, throttling, and unexpected errors conform to the envelope without sensitive values.

## Pending-account concurrency and email proof

Password setup authenticates the pending identity; it does not verify the current email. On
`/activate-parent`, use Cognito `GetUserAttributeVerificationCode` and `VerifyUserAttribute`, then
renew the ID token. Activation accepts no body, contact value, or target. The shared authentication
boundary reads email claims only from the configured ID-token verifier or API Gateway's verified
claims; strict boolean parsing accepts boolean `true` and gateway string `"true"` only. Missing,
false, malformed, wrong-client, or unverified claims cannot activate. No contact claim enters the
ordinary session response, application logs, or metrics.

Provisioning stores only a private salted digest of the exact intended email and a pending
version on the identity lookup. Activation compares verified claims with that current binding.
An old verified address retained during a staged Cognito update cannot verify its replacement.
Activation/cancellation delete binding metadata; missing metadata on a legacy pending account
requires operator repair or recreation rather than inferred ownership.

Activation, welcome resend, change-email-and-resend, and cancellation acquire the same conditional
operation-owner guard while both Membership copies still match the pending parent/version.
The guard covers all external calls and final writes. Email replacement commits its new binding
before releasing ownership. Activation atomically changes both copies and removes pending
metadata. If activation wins, all pending administrative actions deny before Cognito. If
cancellation wins, activation cannot recreate records or gain authority. A competing request
returns safe `409` feedback without side effects. Completed idempotent replays remain valid.

Never expire or steal a guard. An uncertain Cognito/DynamoDB outcome returns generic request-ID
`500`, retains ownership, and requires operator repair after quiescing delayed work. Only a
confirmed success or confirmed side-effect-free failure permits conditional release by the same
owner. Local emulation must enforce the proof boundary or refuse unsupported activation before
changing Membership; mocked success is not provider parity.

Recovery-email reads return the owning parent's signed Cognito ID-token email claim, never a
peer lookup. The settings client forces credential renewal before reading so verified replacements
appear without persisting contact attributes. Replacement stages only the `email` attribute with
`AdminUpdateUserAttributes`; it must not set `email_verified` to true or false or replace the
old verified value prematurely. Native attribute verification and ID-token renewal complete the
flow. Unsupported local staging returns `503` before any mutation.

## Deleted-identity token boundary

The approved deletion-retention exception is a temporary `REVOKED#SHA-256(sub)/REVOCATION`
record containing no raw identity, member ID, username, name, email, or history. Child removal
publishes it atomically with inactive Membership copies before cleanup can remove the lookup.
Membership resolution and household bootstrap check it before treating an identity as unattached.
An incomplete removal retains non-expiring ownership for operator repair. After confirmed Cognito
deletion, remove ownership and set numeric `expiresAt` to deletion time plus the configured
one-hour ID-token lifetime and 60-second tolerance. Pending-parent cancellation uses the same
bound. No raw child identity survives successful removal; completed replay references associated
with that child are purged. The marker logically expires independently of eventual DynamoDB TTL
cleanup. A reused username has a new unrelated `sub` and cannot recover old identity access.

Verify stale-token bootstrap during/after deletion, partial cleanup, completed replay, reference
purge, token-bound marker expiry, and username reuse. Terraform vendors the pinned table module
with only TTL added, preserving the existing table resource address, keys, PITR, encryption, and
deletion protection. Reject any replacement plan; no apply/deploy is authorized. Rollback must
retain revocation-aware Membership/bootstrap checks until all relevant old JWTs have expired.

## Invited-parent first-login Profile

Parent invitations accept username/email only and create no Profile. A pending or newly active
parent without a Profile is represented by username and state, omitting displayName/color; the
family directory remains available. Missing child Profiles still fail closed. After native email
verification and activation, `/profile/setup` requires that parent to choose their own name/color
through the existing self-only version-zero Profile API before family management. Cancellation
handles absent and legacy-present Profiles without granting peers profile-write authority.

## PR activation recovery correction

Welcome resend and change-email-and-resend privately read provider invitation eligibility under
the pending owner before mutation. Only enabled accounts awaiting password setup qualify.
After password setup, return safe WELCOME_SETUP_UNAVAILABLE conflict feedback without changing
email or retaining ownership; the invited parent finishes native verification themselves. A
read-only failure releases ownership. Definitive pure-resend invalid-state/throttling releases
ownership; unknown send outcomes and any email-update/resend split retain it for quiesced repair.
The status read never authorizes activation and provider fields do not enter directory responses.

Pending activation entry/restoration renews credentials and attempts the self endpoint without a
code. EMAIL_VERIFICATION_REQUIRED alone returns to code entry. Successful native verification
may consume a code before renewal/activation fails: explicit Retry activation renews and retries
self activation without replaying the code. Conflict refreshes authorized state without tearing
down the pending page or automatically looping mutations. Generation checks discard late results.

## Derived authorization capability contract

`shared/authorizationCapabilities.ts` is the stable typed registry; `lambdas/authorization/policy.ts`
is the sole role/state/relationship policy. Membership resolution retains strong reads, matching
copies, revocation and credential-cutoff checks. Bootstrap/current-membership responses add sorted,
unique broad `capabilities`; active Membership representations also carry that array for session
composition. An unattached response includes `household.bootstrap` at the response level; the
client carries it through unattached session context and never infers creation permission solely
from null Membership. Self-profile responses add top-level `allowedActions` even for a null Profile;
directory entries and account-creation member results carry contextual `allowedActions`.

Only registered namespaced keys are returned. Clients ignore unknown additive keys and treat
missing capabilities as unavailable, never infer grants from role. Arrays are memory-only hints,
never mutation inputs or authority. Every request re-evaluates policy against current trusted data.
Scoped target lookup may precede target evaluation only after broad caller authorization. Missing
or cross-household targets retain 404; known unmanageable targets retain safe 403. Typed current-
Membership self-outcomes and credential-stale 401 remain unchanged.

`request.completed.replay` uses a server-owned completed receipt bound to verified caller, route,
key, target and normalized payload. It permits only returning the completed result, including
bootstrap after attachment and cancellation/removal after deletion. It cannot execute side effects.
Absent, mismatched or partial receipts retain denial/conflict behavior. Current inactive, stale or
inconsistent principals cannot disclose protected replay results.

Authorization observation uses stable capability and coarse allow/deny only, alongside existing
route/request outcome metrics. Do not log context, arrays, receipt contents or identifiers. Rollback
uses a coordinated client/server artifact pair: capability fields are additive, but namespaced
`allowedActions` replace the old pending-parent enum. Old clients must reload; never reinterpret
unknown action strings. Retain revocation-aware repository checks throughout rollback.

## One-off family Todos

| Method and path | Request | Confirmed response |
| --- | --- | --- |
| `GET /api/v1/todos` | No query parameters. Send a returned `nextCursor` in `x-todo-cursor` for the next page. | 200 with up to 50 active `todos` and an optional continuation. Only the initial page includes `members`. |
| `GET /api/v1/todos` (assignee view) | Active parents only. Send `x-todo-view: assignees` without a cursor or query parameters. | 200 with eligible `members`. No Todo records are read. |
| `POST /api/v1/todos` | Required `Idempotency-Key`, trimmed `title` of 1–200 Unicode code points, one scalar `assigneeMemberId` and optional real `dueDate` in YYYY-MM-DD form. Omit absent dates. | 201 with `todo`. A matching completed retry returns 200 with the current representation, including a minimal completed result if it has since been completed. A changed payload with the same key returns 409. |
| `POST /api/v1/todos/{todoId}/completions` | Only the last read positive integer `version`. | 200 with `todo` containing only `todoId`, `status: COMPLETE` and `version`, plus `alreadyCompleted`. An active version mismatch returns 409. |
| `GET /api/v1/todos/history` | Optional `x-todo-cursor` from a previous history page. No filters. | 200 with up to 50 historical `todos` and optional `nextCursor`. |
| `PUT /api/v1/todos/{todoId}` | Parents send the full creation fields plus `version` for active work. Omit the date to clear it. | 200 with updated active `todo`. |
| `POST /api/v1/todos/{todoId}/archives` | Parents send `version` for active or completed work. For an active generated Todo this is an irreversible skip. | 200 with archived `todo` including prior status, archive actor and time, and any completion metadata; active generated work instead returns `SKIPPED` with `skippedAt`/`skippedBy` and no reason. |
| `POST /api/v1/todos/{todoId}/restorations` | Parents send `version` for archived work. | 200 with `todo` restored to its prior state. |
| `POST /api/v1/todos/{todoId}/reopenings` | Send `version` for completed work. Children may undo only their own completion while still assigned. | 200 with active `todo` and completion metadata cleared. |
| `POST /api/v1/todos/{todoId}/missed-corrections` | Parents send only `version` for a historical generated `MISSED` round. | 200 with `COMPLETE` `todo` whose completion actor/time are the correcting parent/correction time; missed state is not retained. Children and non-missed states are denied. |
| `DELETE /api/v1/todos/{todoId}` | Parents send `version` and boolean `confirmation: true`. | 204. Product APIs cannot read the restricted audit snapshot. |

Mutation bodies carry the last read positive integer version. A stale write or incompatible state returns 409 with `TODO_CONFLICT` and an authorized `current` representation. Deleted and out-of-scope targets return 404. Replaying a creation after archival returns a conflict with current state. Replaying after deletion returns a conflict without Todo data.

History returns completed, archived, missed, and skipped Todos newest first. Generated Todos carry `templateId`, `frequency`, `roundDate` (cadence round key) and optional `detachedFromRollover`; `MISSED`/`SKIPPED` carry explicit outcome metadata and are immutable except parent missed correction or product deletion. Parents see the household and children see only their own assignments. Each page resolves assignee and event actor names and colors from live profiles. History omits usernames and Cognito subjects. A parent awaiting profile setup appears as Parent. Other active members without a profile appear as Family member. Actor identity comes from current household membership independently of the actor’s session cutoff. The requesting caller must still pass all session checks.

The server validates each decoded cursor against the current authorized sort-key prefix before reading data. The digest detects context mismatches and does not establish access. Out-of-scope or malformed continuations return 400. The active list keeps first-page profiles for the duration of the paginated load. On active-list parent continuations, the server checks the current eligibility of assignees on that page without rereading the directory or profiles.

An active Todo exposes its ID, title, scalar assignee, optional due date, status, version and allowed actions. Members carry current names, colors where configured and assignment actions. Parents see the directory username to distinguish duplicate names and as the fallback for an active parent awaiting profile setup. No identity is copied onto a Todo for display. All responses use no-store. Unknown fields fail with 400 and invalid field values with 422. The UI explicitly retries an unchanged creation with its original key. Completed state is read back under current access rules after a competing completion.


## Recurring Todo contracts

Parents manage separate daily, weekly, and monthly routine templates through the same active-parent authorization boundary. Templates are household-scoped and future-facing; generated rounds are ordinary Todo records with recurrence provenance. Weekly due weekdays use `0` (Sunday) through `6` (Saturday); monthly due days use `1` through `31`. Requests that omit `frequency` default to `DAILY` for compatibility with existing daily templates, and records without a stored frequency read as `DAILY`.

| Method and path | Request | Confirmed response |
| --- | --- | --- |
| `GET /api/v1/recurrence-templates` | Active member. No query parameters. | 200 with `templates` and first-page household `labels`. Parents receive household templates (active then retired, deterministic). Children receive only active templates assigned to themselves with empty contextual actions; retired and sibling templates are absent. |
| `POST /api/v1/recurrence-templates` | Required `Idempotency-Key`, trimmed `title` of 1–200 Unicode code points, one active same-household `assigneeMemberId`, optional same-household `labelId`, optional `startsOn` date-only first eligible date, and a schedule: `frequency` (`DAILY`/`WEEKLY`/`MONTHLY`) plus `weekday` only for `WEEKLY` or `dayOfMonth` only for `MONTHLY`. Irrelevant fields are rejected rather than ignored. Unknown fields fail 400. | 201 with `template`; effective `startsOn` is the next legal cadence boundary on or after the later of the requested date and the next boundary after creation (next household-local date for daily, next Sunday for weekly even when created Sunday, next month's first day for monthly). The currently started period is never generated. Matching completed replay is 200 with current representation; changed payload is 409 `RECURRENCE_IDEMPOTENCY_CONFLICT`; 101st retained template returns 422 `RECURRENCE_TEMPLATE_LIMIT_REACHED`. |
| `PUT /api/v1/recurrence-templates/{templateId}` | Active parent sends full creation fields plus positive `version`; `labelId: null` clears the label. Schedule fields may be cleared with `null` when switching to a cadence that does not use them. An omitted or unchanged `startsOn` preserves the existing start date; a changed date or cadence resolves future-only to the next legal cadence boundary. | 200 with updated active `template`. Edits affect future generation only; already-generated Todos are unchanged. A cadence change or changed start date sets `startsOn` to the next legal boundary of the new cadence without backfilling. Stale or retired templates return 409 `RECURRENCE_TEMPLATE_CONFLICT` with authorized `current` when visible. |
| `DELETE /api/v1/recurrence-templates/{templateId}` | Active parent sends positive `version`. | 200 with retired `template`. Future generation stops, round history and existing Todos remain, and template identity is retained. Missing or cross-household IDs return 404. |

Template responses expose only `templateId`, `title`, `assigneeMemberId`, optional `labelId`, `frequency`, optional `weekday`/`dayOfMonth`, `status` (`ACTIVE`/`RETIRED`), `version`, `startsOn`, optional `retiredAt`, and server-derived `allowedActions`. Children receive empty `allowedActions`. Household IDs, creator subjects, digests and receipts are omitted. Invalid combinations (daily with a due schedule field, weekly missing/invalid weekday, monthly missing/out-of-range day, an inapplicable field, or an invalid `startsOn`) fail validation before target reads or writes.

Generated Todos are created only by the scheduled service boundary for eligible active templates, using the household IANA timezone from bootstrap rather than a browser timezone. Daily rounds use the household-local date, weekly rounds use the Sunday start date and set the selected weekday as due date, and monthly rounds use `YYYY-MM` and generate on the first with the configured due day clamped independently to that month's last day. At most one Todo exists per `(templateId, cadence round key)`. Only the current period is reconciled; fully elapsed missing days, weeks, or months are absent rather than backfilled. An incomplete rollover-bound active round becomes `MISSED` after its cadence period ends (local day, Sunday-Saturday week, or calendar month); completing, due-date editing, or reopening detaches it from automatic rollover. Archive on active generated work records `SKIPPED` without a reason and is irreversible. Template retirement leaves existing rounds under ordinary lifecycle rules. Scheduled generation has no HTTP route and logs only aggregate privacy-safe job outcomes under the separate service policy boundary.
