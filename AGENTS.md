# Repository Guidelines

Agent Hub is a local, single-user workspace for the coding agents running on this Mac: a board of requirements
(projects) and tasks (issues), the Claude Desktop / CLI / Codex sessions working on them, their PRs, progress pages and
docs. The backend is Python (standard library only); the front end is a Next.js static export with two skins.

## Project structure

- `agent_hub/` — Python backend: discovery (`discover/`), grouping, store (SQLite), board builder, HTTP server
  (`server/`), dispatch. `bin/hub` is the CLI (`serve`, `ensure`, `install`, `doctor`, …). `config/defaults.json`.
- `tests/` — Python `unittest` suites (`python3 -m unittest discover -s tests -t .`).
- `packages/web/` (`@agent-hub/web`) — the Next.js app (official create-next-app template: App Router, TypeScript,
  ESLint, Tailwind, `src/`). Built as a static export to `packages/web/out`, which the Python server serves at `/`.
  - `src/app/` routes (`/`, `/today`, `/project`, `/list`, `/inbox`, `/prs`, `/doc`, `/settings`, `/worktrees`, `/setup`,
    `/spend`), `providers.tsx`.
  - `src/components/` the page frame (top bar, navigation, bell, new-task dialog); `src/views/` page views;
    `src/lib/` API client, TanStack Query hooks, Zustand URL state, pure board helpers; `src/fixtures/` sample board.
  - `e2e/` Playwright specs.
- `packages/ui/` (`@agent-hub/ui`) — skin-aware React components (`src/components/*.tsx`, PascalCase file names),
  skin / theme providers (`src/lib/`), skin CSS (`src/skins/`) and tokens (`src/tokens/material3.css`, generated).
- `shared/types.ts` — **generated** TypeScript types for the API. Never edit it by hand.
- `scripts/` — `dev.mjs` (dev environment), `generate_types.py` + `api_schema.py` (types), `ruff.mjs`, `shots.mjs`
  (design-vs-build screenshots), `dev/mock_api.py` (dev fixture server, never part of the product).
- `design/` — approved drafts: `board-v2.html` (board-v2 skin) and `board-m3.html` (Material 3 skin).
  They are the source of truth for the UI.
- `web/` — the phase-1 vanilla front end, served at `/classic/` until the Next.js app reaches parity.
- `docs/` — API contracts (`api-v2.md`, `api-v3.md`) and design notes.

## Shared types between Python and TypeScript

`shared/types.ts` is generated from `agent_hub/model.py` (dataclasses) and `scripts/api_schema.py` (TypedDicts for the
board / write / dispatch / chat payloads). To change a payload: update the docs and `scripts/api_schema.py` (or the
dataclass), run `pnpm generate-types`, commit both. CI runs `pnpm generate-types:check` and fails when it is stale.
The M3 colour tokens work the same way: `pnpm tokens` regenerates `packages/ui/src/tokens/material3.css`
(`tokens:check` runs inside `pnpm check`).

## Build, test and development commands

- Install: `pnpm i` (Node ≥ 22, pnpm ≥ 10; Python ≥ 3.11 for the backend and scripts).
- Dev: `pnpm dev` — backend (`bin/hub serve`, data in `.dev-data/`) and `next dev` on free ports, `/api/*` proxied;
  `pnpm dev --mock` uses the fixture server instead of real sessions. Never uses 18800 / 18801 (the installed hub).
- Build: `pnpm build` — tokens, then the static export to `packages/web/out`.
- Type checks: `pnpm check` (token check, `tsc --noEmit` for web and ui, `python3 -m compileall`).
- Lint: `pnpm lint` (ESLint for web and ui with `--max-warnings 0`, ruff via `scripts/ruff.mjs`).
- Format: `pnpm format` (Prettier: 2 spaces, single quotes, 100 columns; `ruff format scripts`).
- Tests: `pnpm test` (Python unittest, then Vitest in web and ui); `pnpm e2e` (build, then Playwright against the
  export behind the fixture server, both skins at 1440 / 1024 / 390).
- Types: `pnpm generate-types`, `pnpm generate-types:check`.

## Before completing a task

Run `pnpm format`, then `pnpm check`, `pnpm lint`, `pnpm test`, `pnpm build`; for UI changes also `pnpm e2e` and
compare against the draft with `node scripts/shots.mjs --out <dir>`. Lint is its own gate: green tests and `tsc` do not
imply green lint.

## Coding style and naming

- TypeScript / React: strict TS (`noUncheckedIndexedAccess`), ESLint (Next core-web-vitals + typescript, React
  Compiler rules, `simple-import-sort`), Prettier. PascalCase components and component files, camelCase functions and
  variables, kebab-case for other modules where practical. Views get data through props or hooks; `packages/ui`
  components stay free of app state.
- Skins: every visual control goes through `@agent-hub/ui` so both skins render it. board-v2 must render the draft's
  markup and classes exactly (`packages/ui/src/skins/board-v2.css` is the draft CSS copied verbatim, scoped to
  `html[data-skin="board-v2"]`); material3 renders Material Web `md-*` elements, imported only on the client
  (`useMaterial`). Layout containers (columns, cards, panel) keep one markup with per-skin CSS. Change a draft first,
  then the code.
- User-visible strings are English by default, with Chinese available (config `ui.lang`). Web: write the English
  text in `t('…')` and add its Chinese to `packages/web/src/i18n/zh.ts` (TypeScript rejects a key without an entry);
  module-level tables use getters or `lazyRows`. Python: `tr('…')` from `agent_hub/i18n.py` with the Chinese in
  `agent_hub/i18n_zh.py`. `src/i18n/i18n.test.ts` and `tests/test_i18n.py` fail on a missing entry or a Chinese literal
  left in the code. Agent-written data is shown as it is. Code, comments, commits, docs, tests, fixtures and mock
  data are English; Chinese lives only in the locale files (`agent_hub/i18n_zh.py`, `agent_hub/locale_zh_matchers.py`
  for Chinese words matched in agent / user text, `config/runner-prompt.zh.md`, `README.zh-CN.md`,
  `packages/web/src/i18n/zh.ts`), enforced by `tests/test_no_chinese.py`.
- Python: standard library only at runtime; ruff (line length 120, see `pyproject.toml`).

## Testing guidelines

- Vitest + Testing Catalog next to the code (`*.test.ts(x)`). Add tests for new logic: stores, URL sync, API client
  error handling, and a render test per skin for new components.
- Playwright specs in `packages/web/e2e/` must assert no console errors and no horizontal overflow at 390 px. They
  import `test` / `expect` from `./fixtures` (ESLint enforces it): each worker runs its own mock server on free
  ports, reset to the seed data before every test, so a spec may write freely and must not rely on what another
  test left behind.
- Python tests that need live-proxy ports take them from `tests.test_legacy_fixture.TEST_LIVE_RANGE` (a block claimed
  per test process), never a fixed number: several test runs share this machine.
- Python: `unittest` in `tests/`, no network, temporary data dirs.

## Security and configuration

- Ports are local only (`127.0.0.1`): app 18800, read-only content 18801, live proxies 18810–18889, dev 18900+.
- Writes are `POST` / `PATCH` / `DELETE` with JSON, header `X-Agent-Hub: 1` and a same-origin `Origin`; the client
  in `packages/web/src/lib/api.ts` adds the header. Never weaken these checks.
- No CDN, no telemetry: fonts and Material Web are npm packages bundled into the export; Next telemetry is disabled in
  every script (`NEXT_TELEMETRY_DISABLED=1`); create-next-app agent feedback is off.
- Never commit secrets or `.env*` files, `.dev-data/`, `packages/web/out`.
- Do not add a feature switch / flag / env toggle, or turn one off by default, without the maintainers' agreement.
