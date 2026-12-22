## ADDED Requirements

### Requirement: Completion-Date History Ordering and Late Indicator
Child and parent history lists SHALL sort Todos by completion date descending, using the completion timestamp for completed and archived-completed Todos and the outcome timestamp for other historical states. A completed Todo whose completion occurred after its household-local due date SHALL show a red overdue text indication with its original due date; historical Todos with due dates SHALL show the due date.

#### Scenario: History includes archived completed Todo
- **WHEN** history contains a completed Todo and a later-archived completed Todo
- **THEN** both sort by their completion date descending rather than archive date

#### Scenario: Todo completed past its due date
- **WHEN** a completed Todo's completion date is after its due date
- **THEN** its history row shows a red `Completed overdue` indication with the original due date, while an on-time completed Todo shows the due date without the red overdue indicator
