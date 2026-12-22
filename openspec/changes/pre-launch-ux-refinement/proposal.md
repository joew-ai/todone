## Why

Pre-launch review found several interaction and visual inconsistencies that make everyday use feel awkward, cluttered, or harder to read than intended: long radio lists for labels and assignees, unclear completion controls, profile-colored reading surfaces, technical routine copy, missing routine start dates, dead Refresh buttons, scattered Sign out access, and inconsistent page wrappers.

## What Changes

- Replace label suggestion buttons with a GitHub-style autocomplete combobox and create/select listbox options, reused across Todo and routine forms.
- Replace assignee radio lists and routine Repeat radios with labeled dropdown selects; add a routine Start date date picker with plain-language scheduling copy.
- Replace the ambiguous completion circle with a visible Done pill button and publish an interactive reference of four completion-control options for owner selection.
- Move Sign out into a persistent header account menu with My profile and Security settings; remove page-level Sign out and dedicated Refresh buttons.
- Give children a read-only Routines tab on My Todos, scoped server-side to their own active assigned routines.
- Use one shared page surface across signed-in pages, remove profile-tinted child Todo backgrounds, and use a neutral dialog backdrop.
- Centralize new copy in the external message catalog and keep loading, error, retry, disabled, keyboard, and responsive states.

## Capabilities

### Modified Capabilities
- `visual-design-foundation`: shared page surface, header account menu, completion control, neutral modal backdrop.
- `todo-label-organization`: autocomplete listbox label selection and creation behavior.
- `daily-recurring-rounds`: routine start date selection and child read-only routine visibility.

## Impact

- UI-only visual components plus a small recurrence API/client addition for optional `startsOn` and child template-list scoping.
- No infrastructure, dependency, persistence migration, or production deployment changes.
- Central authorization policy remains the source of truth; child routine reads use the existing `recurrence.template.read` capability with server-side own-active filtering and empty management actions.
