# Todone on Family App

Todone uses [Family App](https://github.com/josephwegner/family-app) as a Git upstream. The shared source includes the Vue shell, account flows, session controller, API handlers, authorization policy, local development tools and tests. A Git merge preserves a common ancestor across these layers without publishing a package or downloading framework code during builds.

## What moved

The migration adopts the shared files in place. The framework starts with an independent root commit to keep Todone history and deployment configuration private to the product. The integration merge records that revision as a parent. **Merge this PR with a merge commit** so future updates have the same common ancestor. Squashing or rebasing the PR would discard the link.

- [Public configuration](../../app.config.ts) retains the Todone name, manifest copy, child navigation and existing environment and metric names. Keep the app ID stable. Both local credentials and shared browser storage use it.
- Children still land at `/todos`. The guarded route is now named `childHome` internally. [ChildHome.vue](../../src/components/ChildHome.vue) is the extension point for the first Todo experience. Todone keeps its list icon. Parent and account routes remain unchanged.
- Todone retains its npm identity, infrastructure, human-operated release scripts, invitation templates, OpenSpec history, product docs and pending changes. No table, pool, data, URL, or credential migration is needed. No production action is part of this change.
- [Compatibility tests](../../src/test/todoneCompatibility.test.ts) pin public identifiers independently from the generic tests. The generic starter uses its own storage prefix and `/home` route.

## Updating the framework

Use the official repository for framework updates. If `family-app` already points to the development fork, rename it first with `git remote rename family-app family-app-fork`. If it already points to the official repository, skip the add command.

```sh
git remote add family-app git@github.com:josephwegner/family-app.git
git fetch family-app main
git switch -c codex/update-family-app
git diff HEAD...family-app/main
git merge --no-commit --no-ff family-app/main
```

Review changes to account and authorization contracts. Resolve conflicts with the existing product configuration, child experience and release scripts in view. Review the staged diff, run the checks below and commit the merge. Use `git merge --abort` to abandon an in-progress update. Keep product-only work out of the framework remote.

```sh
npm ci
npm run verify-local
npm run test:e2e
npm run test:a11y
```

Expect the original Todone page titles and manifest, parent family directory, child landing and profile navigation, reload persistence, cross-tab sign-out and server-side denial tests to pass. Verify that no OpenSpec changes disappeared.

## Rollback

Before merging, the previous source is preserved on [the backup branch](https://github.com/joew-ai/todone/tree/codex/todone-before-framework). After merging, revert the PR merge commit against its first parent on a fresh branch and rerun verification. Reverting a merge preserves ancestry, so revert that rollback before retrying the same migration. No database reversal is required.
