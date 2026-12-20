# Releasing

Agent Hub is installed locally; a release is a version bump plus `bin/hub install`.

1. On an up-to-date `main` with CI green, pick the version (`MAJOR.MINOR.PATCH`, pre-1.0: minor = phase).
2. Bump it in one commit:
   - `agent_hub/__init__.py` → `__version__`
   - `package.json`, `packages/web/package.json`, `packages/ui/package.json` → `version`
   - `pyproject.toml` → `project.version`
   - `CHANGELOG.md`: move "Unreleased" under the new version with today's date.
     Commit as `chore(release): vX.Y.Z` and tag `vX.Y.Z`.
3. Build and verify:
   ```sh
   pnpm i --frozen-lockfile
   pnpm check && pnpm lint && pnpm test && pnpm build && pnpm generate-types:check && pnpm e2e
   ```
4. Install: `bin/hub install [--skin board-v2|material3]` — copies the checkout (with `packages/web/out`) to
   `~/.local/share/agent-hub/<version>/` and switches `current` to it atomically. Restart the running hub
   (`bin/hub ensure` starts it if it is not running) and open http://127.0.0.1:18800/ ; `bin/hub doctor` prints source
   health.
5. Roll back by pointing `current` at the previous version directory and restarting the hub.
