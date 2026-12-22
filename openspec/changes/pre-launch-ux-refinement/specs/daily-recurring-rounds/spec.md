## ADDED Requirements

### Requirement: Routine Start Date
A parent SHALL be able to choose an optional start date with a date picker when creating or editing a routine. The server SHALL resolve it to the next legal cadence boundary on or after the later of that date and the next boundary after creation or today, SHALL never generate an already-started period, and SHALL reject invalid dates before side effects.

#### Scenario: Parent delays a routine start
- **WHEN** a parent chooses a future start date and creates the routine
- **THEN** the routine stores the resolved legal boundary date and generates no Todo before that boundary

#### Scenario: Weekly or monthly start date is not a boundary
- **WHEN** a parent chooses a Tuesday for a weekly routine or a mid-month date for a monthly routine
- **THEN** the stored start resolves to the next Sunday or first-of-month boundary and the form helper shows the resolved first Todo date

### Requirement: Future-Only Start Date Edits
Changing a routine start date or cadence SHALL affect future generation only. An omitted or unchanged start date on edit SHALL preserve the existing `startsOn`, and already-generated Todos SHALL remain unchanged.

#### Scenario: Parent edits a start date
- **WHEN** a parent changes the start date on an active routine
- **THEN** existing generated Todos are preserved and later generation follows the new future boundary

### Requirement: Child Routine Visibility
An active child SHALL be able to open a read-only Routines tab from My Todos that lists only active routine templates assigned to that child. Child header navigation SHALL NOT expose a Routines link. The server SHALL filter the routine list by the caller's member scope and return empty contextual management actions for children; retired and sibling routines SHALL NOT be returned.

#### Scenario: Child views their routines
- **WHEN** an active child opens the Routines tab from My Todos
- **THEN** only their own active assigned routines appear without create, edit, or retire controls and the header has no Routines link

#### Scenario: Child requests sibling routines
- **WHEN** an active child reads the routine list for a household containing sibling or retired routines
- **THEN** the response contains none of those templates and exposes no management actions
