## MODIFIED Requirements

### Requirement: Accessible Local Sign-Out
The signed-in application shell SHALL expose a persistent keyboard-accessible account menu with a named Sign out action for every active member. Page-level Sign out controls SHALL be omitted on surfaces where the signed-in header is available. Sign-out SHALL clear local credentials and private presentation state and replace the route with sign-in even if SDK cleanup fails.

#### Scenario: Child signs out
- **WHEN** a signed-in child opens the header account menu from `/todos` and activates Sign out
- **THEN** sign-in is shown, local credentials and profile/membership presentation are cleared, and Back or reload cannot restore a private page without authentication

#### Scenario: Account menu keyboard behavior
- **WHEN** a member opens the header account menu with the keyboard and presses Escape or activates outside
- **THEN** the menu closes and Escape returns focus to its trigger while accessible link and button order remains visible and logical

## ADDED Requirements

### Requirement: Consistent Page Surfaces
All signed-in application pages SHALL share one content-surface treatment: continuous full-width paper on compact layouts and bordered, rounded paper on medium and wide layouts. Child pages SHALL NOT tint the reading surface with profile color. Modal backdrops SHALL use a neutral warm-gray shade rather than a profile-tinted green.

#### Scenario: Child My Todos matches parent pages
- **WHEN** a child opens `/todos` with any profile color
- **THEN** the content surface uses the same paper, border, radius, and readable text contrast as parent pages

#### Scenario: Edit Todo dialog opens
- **WHEN** a member opens Edit Todo from a profile with a green color
- **THEN** the dialog surface remains opaque paper and the backdrop is neutral warm gray

### Requirement: Explicit Completion Control
An active Todo with completion permission SHALL present a visible labelled Done pill with a check icon and sufficient touch target, alongside the overflow actions. Confirmation SHALL retain the existing server-confirmed pop, nature-inspired burst, focused next action, and reduced-motion outcome.

#### Scenario: Child completes a Todo on mobile
- **WHEN** a child activates the labelled Done pill on a compact viewport
- **THEN** the control shows a saving/disabled state, celebrates only after server confirmation, advances focus, and removes the row

### Requirement: Stable Completion Layout and Announcement
The trailing action area SHALL retain its width while completing so the Done control stays in place. Completion status SHALL be announced only through a visually hidden live region rather than visible text above the list.

#### Scenario: Parent completes a Todo with row actions
- **WHEN** a parent activates Done while the row has an overflow actions button
- **THEN** the action area keeps its width during confirmation so the Done pill remains in place through the celebration before removal

#### Scenario: Completion announcement does not shift the list
- **WHEN** completion succeeds
- **THEN** the completion message remains available to assistive technology without inserting visible status text above the list

#### Scenario: Completion conflicts
- **WHEN** completion fails because another change won
- **THEN** no celebration occurs and an accessible Reload list action is provided

### Requirement: No Dedicated Refresh Buttons
Signed-in pages SHALL NOT present dedicated manual Refresh buttons. Initial read failures and conflicts SHALL retain explicit Try again or Reload list recovery actions, while retrieving fresh state by browser refresh remains available.

#### Scenario: A read fails
- **WHEN** a Todo or routine read fails
- **THEN** the error region offers Try again without a separate header Refresh button

### Requirement: Header Icons and Action Grouping
Primary header navigation links SHALL pair a decorative outline icon with their visible text label, including a clock or repeat-loop icon for Routines. The parent Create Todo action SHALL sit in the right-justified header action group beside the profile menu and SHALL remain usable without horizontal overflow at 320px.

#### Scenario: Parent views the header
- **WHEN** an active parent loads any signed-in page
- **THEN** Routines shows a repeat-loop icon beside its text and Create Todo is aligned on the right beside the profile menu

#### Scenario: Compact header reflows
- **WHEN** the header renders at 320 CSS pixels
- **THEN** navigation, Create Todo, and the profile menu remain visible without horizontal scrolling

### Requirement: Summit Trail Flag Brand Mark
The application header SHALL present a single-ink summit trail flag mark beside the Todone wordmark, using a clean single-peak silhouette and solid pennant that remains legible at header size. The refined mark SHALL replace the former tree icon.

#### Scenario: Member views the application header
- **WHEN** a signed-in or restoring member views the Todone header
- **THEN** the refined summit trail flag mark appears beside the wordmark at a crisp 22px size
