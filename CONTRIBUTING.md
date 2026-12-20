# Contributing

1. Start from the latest `main`: `git fetch origin && git switch -c <type>/<short-name> origin/main`
   (or a worktree: `git worktree add ../agent-hub-wt/<name> -b <type>/<name> main`). One topic per branch; every PR
   targets `main` (no stacked PRs).
2. Design first for UI: find the approved draft in `design/` and follow it exactly. A gap in the draft is a question
   for the maintainers, not a new design. Change the draft before the code when the look changes.
3. Commits follow [Conventional Commits](https://www.conventionalcommits.org/): `feat(web): …`, `fix(server): …`,
   `test: …`, `docs: …`, `chore: …`, `refactor(ui): …`. Small commits, English messages that say why.
4. Before pushing, run everything CI runs:
   ```sh
   pnpm format && pnpm check && pnpm lint && pnpm test && pnpm build && pnpm generate-types:check
   pnpm e2e        # UI changes
   ```
5. API shape changes: update `docs/api-v*.md` and `scripts/api_schema.py`, run `pnpm generate-types`, commit
   `shared/types.ts` with the change.
6. Open a PR with what changed, why, how it was verified (commands and screenshots for UI), and what is left.
   Feature switches, hidden features or scope changes need the maintainers' explicit agreement and must be listed in the PR.
