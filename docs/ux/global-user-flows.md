# Global User Flows

## Flow rules

- The API, not the UI, decides household and role authorization.
- Every remote step has loading, success, empty where applicable, recoverable error, retry, disabled/submitting, and signed-out/session-expired behavior as defined in `interaction-states.md`.
- A return visit restores the current session when valid, resolves active Membership, and routes by membership and onboarding state.
- The application never exposes another household while resolving an invalid route or resource ID.

## Production session and first household

```mermaid
flowchart TD
    A[Signed out] --> B{Existing account?}
    B -->|Yes| C[Sign in]
    B -->|No| D[Enter reusable registration gate password]
    D --> E[Register unique username and verify parent email]
    E --> C
    C --> F{Session valid?}
    F -->|No| A
    F -->|Yes| G{Membership outcome?}
    G -->|Active| H[Household application]
    G -->|Unattached| I[Create one household and confirm IANA timezone]
    G -->|Pending or inactive| L[Safe unavailable surface: retry or sign out]
    G -->|Credentials stale| A
    I --> J[Initial immutable parent Membership]
    J --> K[Onboarding: add members, then Todos]
```

- The reusable registration gate password permits creation of an unattached first-parent account. It does not join or reveal an existing household, and Cognito credentials remain the authentication control.
- The first parent verifies a recovery email before onboarding is complete.
- An authenticated account without Membership can create exactly one new household. Creation is atomic from the user's perspective and safe to retry.
- Browser timezone is a prefill only. The parent confirms a valid IANA timezone or selects one when detection is unavailable.
- Existing members bypass bootstrap. Removed or inactive members are denied even with an otherwise valid session.
- After membership and profile resolution, children land on `/todos`. Parents land on `/family`, with Family, Todos, Routines, and Create Todo links in the header. Child header navigation shows My Todos only; children reach their read-only Routines view from the My Todos tab row. A persistent profile/account menu in the header holds My profile, Security settings, and Sign out for every signed-in member. Primary header links pair outline icons with text (including the routine repeat-loop icon); parents' Create Todo action is right-justified beside the profile pill. The header brand mark is the refined summit trail flag; logo explorations are retained in [logo-options.html](references/logo-options.html).
- Signed-in content uses one shared full-bleed-on-compact, bordered/rounded-on-wider page surface; child My Todos matches parent pages and does not tint the reading surface with profile color. Modal backdrops use a neutral warm-gray shade rather than the profile's green tone.
- Manual Refresh buttons are not part of the product. Initial and retry reads keep explicit Try again/Reload list actions; people can refresh the browser for a fresh view.
- Forgot Password is available to parent accounts with verified email. Children use parent-managed reset, not email recovery.
- Return visits, reloads, new tabs, and reopened browser profiles restore the same browser account while provider credentials remain valid. All tabs on this origin share one account; separate browser profiles remain isolated. Legacy tab credentials are cleared without promotion; a tab without valid shared state asks for sign-in once.
- Ready navigation preserves safe drafts and destination focus without repeating session prerequisites. Routine renewal is silent. A transient background failure preserves confirmed content and offers retry; an uncertain write is never replayed automatically.
- Pending activation, inactive membership, and inconsistent access use distinct safe feedback with Retry and Sign out; none routes to household creation. This session change does not deliver the separate pending-parent activation feature.
- Sign-out clears local credentials and private UI/drafts immediately, then returns focus to the signed-out heading. Other open tabs converge to signed out; suspended pages reconcile before revealing private content. SDK cleanup failure cannot keep local access open. A storage failure explains incomplete shared cleanup without redisplaying private content.

## Family account management

1. A parent opens Family Management and sees active members with display name, username, immutable role, profile color, and only permitted actions. Recovery emails are absent.
2. To add a child, the parent chooses a globally unique username, display name, color, and password. Delivery is suppressed; the child can sign in immediately after complete provisioning.
3. To add a parent, the existing parent supplies only username and email. The new parent chooses a password, verifies email, then selects their own display name and color through required first-login profile setup before family management.
   After the setup-code/password challenge, the new parent requests and enters a separate email-verification code on `/activate-parent`. Renewed signed proof must match the current intended address before the self-only API activates both Membership copies. A changed destination requires proof for that address; password success alone never grants household access.
4. Any member can edit only their own display name and profile color.
5. A parent may reset a child password after explicit target identification. The password is never persisted or repeated.

   The child row links to `/family/children/:memberId/password`. The form identifies the child by display name and username, explains that successful reset signs out other devices, and uses the shared password guidance. Cancel returns to Family without mutation. Back/Forward/reload clear the password. A successful reset returns to Family with a persistent confirmation; an uncertain failure clears the password and disables ordinary resubmission. Missing targets return to Family and child callers are redirected to their own Todo landing.
6. A parent cannot reset, remove, demote, or edit another parent.
7. Child removal requires confirmation describing the full deployed cascade. Success invalidates stale sessions, removes child-associated data, and releases the username only after the cascade completes. Cancellation changes nothing.
8. A partial Cognito/application-data failure returns a generic request-ID result that does not
   claim retry is safe. The username or lifecycle operation remains blocked until manual operator
   cleanup; the product exposes no repair UI, automated repair, or monitoring.
9. An authenticated identity with no lookup is routed to household setup. Pending, inactive,
   credential-stale, and inconsistent Membership states are not treated as unattached: pending
   parents remain in activation, stale sessions return to sign-in, and unavailable/corrupt access
   uses a generic safe surface.

## First Todo loop

```mermaid
sequenceDiagram
    participant P as Parent
    participant A as Todone API
    participant C as Child
    P->>A: Create title, optional date, one assignee
    A-->>P: Confirm active Todo
    C->>A: Load own active Todos
    A-->>C: Authorized own list
    C->>A: Complete assigned Todo
    A-->>C: Confirm one completed state
    C->>C: Announce success and move usable focus
```

- Parent creation validates one active household assignee. Cancellation creates nothing; recoverable failure preserves entered non-secret values.
- A child sees only their active Todos. A parent can inspect each household member's active list.
- The assignee or any parent can complete an active Todo using an explicit, responsive Done pill button with a check icon and text (44px touch target). The UI waits for server confirmation, celebrates with the existing deterministic leaf/ray effect, then resolves and removes the row. The trailing action area keeps its width during confirmation so the Done button stays in place, and completion announcements are screen-reader-only so the list does not jump. Duplicate/stale completion is handled as one current result. A completion conflict offers Reload list.
- An optional due date is date-only. Overdue begins only after that household-local date ends and remains an active presentation state.

## Todo lifecycle and history

Use **Active** at `/todos` and **History** at `/todos/history` to switch views. The [compact and wide references](references/todo-history.html) show the same row actions in both layouts. Active lists sort Todos by due date descending, with undated Todos last. History lists sort by completion date descending (using completion time for completed and archived-completed Todos). Completed Todos finished past their due date show a red overdue indication along with the original due date; all historical Todos with a due date show that original date. History shows the current assignee for parents, each event’s actor and the household-local timestamp with a zone. If the device cannot interpret the household timezone, it shows the exact instant in UTC with a visible zone.

Open a row’s **Actions** button to see the permitted corrections. Edits reuse the assignment form. Deletion is separate from reversible actions and starts with focus on **Cancel**. Escape or Cancel dismisses an unsaved dialog and returns focus to the row. While a change is being saved the dialog stays open and duplicate actions are disabled. After success the view announces the change, returns focus to the heading and reloads the list. A failed reload offers retry without displaying a removed row. A competing edit keeps the draft in memory until the parent cancels or explicitly discards it to load the latest list.

- Parents can edit title, date, and assignee only while a Todo is active.
- The completing child can undo their own completion while the Todo remains assigned to them. Any parent can reopen a completed household Todo through the same versioned transition.
- A parent can archive active or complete work. Restore returns to the exact pre-archive state. Archived work cannot otherwise be changed.
- A parent can explicitly delete active, complete, or archived work after confirmation. It disappears from product views; a restricted audit snapshot is not exposed to product users.
- Children see only their own completed/archived history. Parents see household history. Concurrent changes present current state and reload/retry guidance rather than silently overwriting.

## Labels

1. During Todo create/edit, a parent selects zero or one existing household label or explicitly creates a new valid label.
2. Label selection uses a GitHub-style autocomplete combobox: typing filters a listbox of existing labels with keyboard Up/Down/Enter/Escape support, an inline Create “name” option, and a removable selected-label chip. The dropdown opens directly beneath the input without a separate no-match or duplicate label message. Selection and creation remain distinct actions.
3. Suggestions use trimmed case-insensitive prefix matching. Selection and creation are distinct actions.
4. A capitalization-only duplicate is rejected and the existing label is offered for selection.
5. Active and completed Todos may be relabelled or cleared; archived Todos remain immutable.
6. Parent and child active/history views allow one label filter. A child's options may include all household labels, but filtering applies only to that child's already-authorized results. A sibling-only label produces an empty result, not sibling data.

## Recurring rounds

- A parent creates a template for one active household assignee, choosing repeat cadence from a dropdown, assignee from a dropdown, label from the autocomplete combobox, and an optional start date with a date picker. Daily, weekly, and monthly schedules resolve to the next legal cadence boundary on or after the chosen date; an already-started period is never generated. Routine help text uses short, plain-language descriptions.
- A child reaches a read-only Routines tab from My Todos. Children see only their own active assigned routines and no create, edit, or retire controls. The header Routines link is parent-only.
- Server-side scheduling creates one ordinary Todo per template and household-local round key without user login. Reconciliation creates only the current round and never backfills fully elapsed gaps.
- Template edits or retirement affect future rounds only. Existing generated Todos retain their values and history.
- An incomplete rollover-bound round becomes `MISSED`; a parent Archive action makes it irreversibly `SKIPPED`; completed work remains `COMPLETED`.
- Editing a generated due date or reopening/undoing a completed generated round detaches it from rollover and returns it to ordinary active work until resolved.
- A parent may correct `MISSED` to `COMPLETED`; children cannot alter missed or skipped outcomes.
- History remains chronological and uses explicit status text. There is no trends, aggregation, chart, or missed-first surface.
- Daily recurrence is the implemented and locally verified prerequisite baseline. Weekly rounds generate Sunday morning for the Sunday-through-Saturday week with the selected due weekday; monthly rounds generate on the first morning with the configured due day clamped independently for short months. Frequency changes wait for the next boundary of the new cadence; changing a start date applies to future generation only.

## Global interruption and recovery

- **Session renewal ends:** Renew silently before expiry when possible. If credentials are terminally invalid, stop protected writes, clear private rendered data, preserve only safe navigation intent, and route to sign-in with an announced explanation. Never replay a secret-bearing request automatically.
- **Network fails:** Keep current confirmed data visible, identify potentially stale content, and offer retry. Do not claim a mutation succeeded.
- **Conflict occurs:** Show current authorized state, explain that another change won, and offer Reload list or a new action based on that state.
- **Access is removed:** Clear household state and route to a generic unavailable/signed-out surface without naming the removed household or resource.
- **Deployment updates the PWA:** Do not interrupt an in-progress form. Offer a controlled refresh after the new shell is ready and ensure protected API data was not service-worker cached.

## Visual-foundation UX journeys

These journeys exercise the real local application after the visual-foundation implementation. They do not use the retained reference page.

1. **Signed out:** Start at `/` with no session. Verify one visible Todone heading, the focused skip link reaches main content, the sign-in surface uses readable warm paper treatment, and Entry Code appears only after choosing account creation. Tab through the form: every control shows a visible focus indicator and remains at least an ordinary touch-target size.
2. **Onboarding parent:** Use a first-parent account with no Membership, complete household setup, then profile setup. Verify validation/error copy remains associated with its fields; selecting a profile color shows the named swatch plus label; successful profile save reaches `/family` with the profile tone applied to the app shell and no changed security or onboarding behavior.
3. **Active parent** — Open Create Todo at `/todos/new`. Enter a title, choose one member from the Assign to dropdown, optionally set a date and label via the autocomplete, and submit. Check the success announcement and the new row in Family Todos at `/todos`. Cancel returns to the authorized invoking page without saving. Direct entry and reload fall back to the Todo list. Reloading the browser loads current member names and colors.
4. **Active child** — Open My Todos at `/todos`. The page uses the same shared paper surface as parent pages (no profile-tinted background). If the browser cannot interpret the household timezone, show the date without an overdue warning. With a supported timezone, check the overdue warning and use Space on the labelled Done button. The row stays active while saving. After confirmation, focus advances, a completion is announced and the row leaves within seconds. Repeat with reduced motion. Reload the parent list to confirm removal. The header profile menu provides Sign out; there is no page-level Sign out or Refresh button.

## Activation recovery states

Keep setup code and email-verification code as separately labelled steps on `/activate-parent`.
Show send/resend, submitting, invalid/expired-code, verification-pending, success, conflict refresh,
and uncertain-operation states with labelled controls and accessible announcements. A safe
conflict refreshes authorized state before another explicit submission; an uncertain request-ID
failure does not imply safe replay. Clear passwords/codes/contact input on navigation and account
changes. Reload recovers the pending signed-in identity without recovering secret form values;
verification resumes rather than household creation. Pending administrative actions cannot change
or cancel an account that has become active. Existing parents never see its recovery email.
