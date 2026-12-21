# Front end on Next.js + project norms


## Versions (checked 2026-12-19 with npm view)
Next.js 16.5.3 (create-next-app 16.5.3), React 19.3.1, @material/web 2.5.0 (npm `latest`; only a nightly is newer),
Node 22.22, pnpm 10.28.

## Repository layout (modelled on BloopAI/vibe-kanban)
```
AGENTS.md            repo guidelines for agents and people (structure, commands, style, tests, security)
CLAUDE.md            "@AGENTS.md"
README.md CONTRIBUTING.md SECURITY.md RELEASING.md CHANGELOG.md
package.json         private root; pnpm workspace scripts (below)
pnpm-workspace.yaml  packages/*
pyproject.toml       Python >= 3.11, ruff (line 120) config; the backend stays stdlib-only at runtime
agent_hub/ bin/ config/ proxy/ tests/   Python backend (unchanged place)
packages/web/        @agent-hub/web — the Next.js app, created with the official create-next-app template
packages/ui/         @agent-hub/ui — skin-aware components + tokens (board-v2 and material3)
shared/types.ts      GENERATED from Python (scripts/generate_types.py); never edit by hand
scripts/             dev.mjs (ports + backend + next dev), generate_types.py, check helpers
design/              approved drafts: board-v2.html (board-v2 skin), board-m3.html (Material 3 skin, the default since 2026-12-20)
web/                 phase-1 vanilla front end — served at /classic until packages/web reaches parity, then removed
.github/workflows/test.yml   CI: python unittest + ruff; pnpm check, lint, test, build; generate-types:check
```

## Root scripts
`pnpm i` · `pnpm dev` (backend on a dev port + `next dev`, API proxied) · `pnpm build` (static export to
packages/web/out) · `pnpm check` (tsc for web + ui, python compileall) · `pnpm lint` (eslint + ruff) · `pnpm format`
(prettier + ruff format) · `pnpm test` (python unittest + vitest) · `pnpm e2e` (playwright against a dev backend with
fixture data) · `pnpm generate-types` / `generate-types:check`.

## Web architecture
- create-next-app official template: TypeScript, App Router, ESLint, Tailwind, `src/`, alias `@/*`.
- `output: "export"` — the Python server serves `packages/web/out` (installed copy) at `/`; no Node at runtime. Pages:
  `/` board, `/list`, `/inbox`, `/prs`, `/project?id=`, `/doc?id=`, `/settings`, `/worktrees`; the issue panel and the
  chat pane are URL state (`?issue=`, `?chat=`), so every view is a static page. Old hash links (`#/i/<id>` …) are
  redirected on load. In `next dev`, `/api/*` is rewritten to the dev backend.
- State: TanStack Query for server state (board poll 5 s with ETag, mutations invalidate), Zustand for UI state
  (filters mirrored to the URL, theme, skin, danmaku toggle). ⌘K with `cmdk`. Danmaku with the `danmaku` npm package.
- Types: `shared/types.ts` generated from the Python board / API shapes; the API client is typed end to end.
- Skins (docs/api-v3.md § L): `packages/ui` exposes Button, IconButton, Chip, TextField, Select, Dialog, Menu, Tabs,
  Switch, Progress, Fab, NavRail, Card, Toast. Skin `board-v2` renders the approved draft's markup and CSS exactly;
  skin `material3` (the default since 2026-12-20, board-v2 colours: docs/design-b.md § Material 3) renders Material
  Web `md-*` elements with M3 tokens. Material Symbols font from the `material-symbols` npm package (local, no CDN).
- Material Web loading (2026-12-20, no unstyled first paint): Material Web is not in the Next bundle.
  `packages/web/scripts/build-material.mjs` (rolldown) bundles `packages/ui/src/lib/material-entry.ts` into
  `public/m3/material.js` before `next build` / `next dev` (git-ignored). `SKIN_BOOT_SCRIPT` in `<head>` adds it as a
  module script when the page opens in material3, so it loads next to the app's chunks; `loadMaterial()` adds it on a
  later skin switch. Until it has run, `material3.css` (§ First paint) draws every md-* element with its final box
  (`:where(:not(:defined))`, so the skin's class rules still win). `packages/web/e2e/fouc.spec.ts` slows the CPU 4x,
  holds the bundle until the cards are drawn (>= 1.5 s) and checks the top bar, tabs, filter chips, column heads,
  first lane cell and card move by <= 2 px. A new md-* element needs an import in material-entry.ts and a fallback.
- Tests: Vitest + Testing Catalog next to the code; Playwright e2e and screenshot checks at 1440 / 1024 / 390 against
  the drafts.
- Never: a CDN at runtime, telemetry, `create-next-app` agent feedback (`--no-agent-feedback`).

## Board actions (track J1, 2026-12-20)
Drafts: `design/v2-board-actions.html` and `design/m3-board-actions.html` (10 screens each: board with priority / tags /
approval banner, drag between columns, tag picker, panel with sub-issues / relations / workspace actions / run log /
composer, approvals, run requests, list view, ⌘K with actions, keyboard help, new task). Their extra CSS is copied to
`packages/web/src/features/board/actions.css` (scoped per skin; change the draft first).
- Writes go through `lib/api.ts` (`write()` adds `X-Agent-Hub: 1`; approval and run-request decisions add
  `X-Agent-Hub-Token` from `<meta name="agent-hub-token">`, refused locally when the page has none) and
  `lib/mutations.ts` (`useAction`: refuses on sample data, optional optimistic patch, Chinese toast, full board refetch).
- Dialogs, the pick-one popover (`@agent-hub/ui/components/Picker`), ⌘K (`cmdk`) and the `?` overlay live in
  `components/AppShell.tsx`; views open them through `useShell()`. Keyboard: `lib/keyboard.ts` (pure resolver) +
  `features/keyboard/useShortcuts.ts`. Drag and drop: `features/board/dnd.ts` (reducer) + `useBoardDnd.ts`.
- URL state adds `prio`, `tag` (board and list filters), `group`, `sort`, `dir` (list view).
- Danmaku: only `major` events, the `danmaku` package's DOM build, toggle kept in localStorage `agent-hub.danmaku`.
- The panel renders `features/workspace-tabs` (`workspaceTabs`) under every workspace next to its own "Overview".
- Screenshots: `node packages/web/e2e/j1-shots.mjs --out <dir> [--manifest]` (after `pnpm build`); e2e:
  `e2e/j1-actions.spec.ts`. The dev mock (`scripts/dev/mock_api.py`) serves the § H routes, stamps the token and
  accepts uploads.
