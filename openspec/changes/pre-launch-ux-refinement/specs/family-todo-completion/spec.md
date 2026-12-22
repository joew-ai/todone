## ADDED Requirements

### Requirement: Active Todo Due-Date Ordering
Active Todo lists for both parents and children SHALL sort Todos by due date descending, with Todos that have no due date last. Todos with equal due dates SHALL retain a stable order.

#### Scenario: Active list contains dated and undated Todos
- **WHEN** an active Todo list loads Todos with different due dates and some without due dates
- **THEN** the list displays the latest due date first and undated Todos at the bottom
