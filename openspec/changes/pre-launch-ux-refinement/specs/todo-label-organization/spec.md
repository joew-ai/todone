## MODIFIED Requirements

### Requirement: Label Suggestion
When a parent edits a Todo label, the application SHALL present a GitHub-style autocomplete combobox. Existing labels whose case-folded display names start with the case-folded trimmed input SHALL appear as listbox options with keyboard Up/Down/Enter/Escape selection and a removable selected-label chip. The combobox SHALL offer an explicit inline create option for a valid new label, distinct from selection, SHALL debounce browser search requests, SHALL return at most 20 matching labels in deterministic order, and SHALL show loading, no-match, error/retry, and duplicate-existing states.

#### Scenario: Matching label exists
- **WHEN** a parent enters text matching an existing household label
- **THEN** the existing label is offered as a selectable listbox option and Enter selects the highlighted option

#### Scenario: Parent creates a new label from the combobox
- **WHEN** no existing label matches valid entered text
- **THEN** an inline Create “name” option is presented and creates and assigns the label on activation

#### Scenario: Parent clears the selected label
- **WHEN** a selected label chip is shown and the parent activates its Clear label control
- **THEN** the assignment is cleared without affecting label definitions

### Requirement: Accessible Label Controls
Label suggestion and filtering controls SHALL be keyboard operable, screen-reader labelled, and understandable without relying on color. The combobox SHALL expose `role="combobox"`, expanded state, a labelled listbox with active-descendant selection, explicit create versus select wording, and escape close behavior. The application SHALL provide loading, no-match, disabled-while-saving, success, error, clear-filter, and retry states.

#### Scenario: No label matches
- **WHEN** a parent enters text without a matching label
- **THEN** the UI announces that no match exists and presents the allowed create option

#### Scenario: Keyboard closes suggestions
- **WHEN** the suggestion list is open and the user presses Escape
- **THEN** the list closes while the input and current selection remain usable
