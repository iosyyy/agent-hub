# Releasing

Agent Hub is installed locally; a release is a version bump, a tag that publishes a GitHub Release, and
`bin/hub install`.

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
4. Publish: `git push origin vX.Y.Z`. `.github/workflows/release.yml` runs the whole CI, checks that every version
   field equals the tag (`python3 scripts/release_notes.py check-version X.Y.Z`), builds the web export and creates the
   GitHub Release with `agent-hub-X.Y.Z-src.tar.gz`, `agent-hub-X.Y.Z-web.tar.gz`, `SHA256SUMS` and the CHANGELOG
   section as notes (`python3 scripts/release_notes.py notes X.Y.Z`). A version with a suffix (`1.0.0-rc.1`) becomes
   a pre-release. Running the workflow by hand (Actions → Release → Run workflow) is a dry run: same checks and
   tarballs, uploaded as artifacts, no release.
5. Install: `bin/hub install [--skin board-v2|material3]` — copies the checkout (with `packages/web/out`) to
   `~/.local/share/agent-hub/<version>/` and switches `current` to it atomically. Restart the running hub
   (`bin/hub ensure` starts it if it is not running) and open http://127.0.0.1:18800/ ; `bin/hub doctor` prints source
   health.
6. Roll back by pointing `current` at the previous version directory and restarting the hub.
