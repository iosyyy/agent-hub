## What and why

<!-- What changes, and the problem it solves. Link the issue: "Closes #123". -->

## How it was verified

<!-- Commands you ran and their result; screenshots next to the design draft for UI changes. -->

- [ ] `pnpm check && pnpm lint && pnpm test && pnpm build && pnpm generate-types:check`
- [ ] `pnpm e2e` (UI changes)
- [ ] Screenshots compared with the draft in `design/` (UI changes)

## Checklist

- [ ] One topic, based on the latest `main`; Conventional Commit messages
- [ ] User-visible text goes through `t('…')` / `tr('…')` with its Chinese entry; no Chinese elsewhere
- [ ] API shape changes: `docs/api-v*.md`, `scripts/api_schema.py` and `shared/types.ts` updated
- [ ] `CHANGELOG.md` updated under "Unreleased"
- [ ] No new feature switch, hidden feature or scope change, or it is listed here and agreed with the maintainers

## Left to do

<!-- Anything not done in this PR. -->
