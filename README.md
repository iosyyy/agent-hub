<p align="center">
  <img src=".github/readme/logo.svg" width="72" height="72" alt="Agent Hub logo">
</p>

<h1 align="center">Agent Hub</h1>

<p align="center">
  A local board for the coding agents on your machine: every Claude Code and Codex session, grouped into tasks and
  requirements, with their PRs, progress pages and docs — no accounts, no cloud.
</p>

<p align="center">
  <a href="https://github.com/iosyyy/agent-hub/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/iosyyy/agent-hub/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/iosyyy/agent-hub/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://github.com/iosyyy/agent-hub/actions/workflows/codeql.yml/badge.svg"></a>
  <a href="https://github.com/iosyyy/agent-hub/releases"><img alt="Release" src="https://img.shields.io/github/v/release/iosyyy/agent-hub?include_prereleases&sort=semver"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-3776ab.svg">
  <img alt="Node 22+" src="https://img.shields.io/badge/node-22%2B-339933.svg">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-000000.svg">
</p>

<p align="center"><b>English</b> · <a href="README.zh-CN.md">Simplified Chinese</a></p>

![Demo: open a task, follow its agent, look at the usage by model](.github/readme/demo.gif)

## Screenshots

|                                                                                                  |                                                                                                      |
| ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| ![The board: tasks grouped into requirement lanes across five columns](.github/readme/board.png) | ![Usage by day and model, as plan quota, API price or tokens](.github/readme/usage.png)              |
| **Board** — requirement lanes, five columns, who works on what                                   | **Usage** — per day, hour, model, task and conversation; plan quota, API price or tokens             |
| ![A task on its own page: description, subtasks, activity and details](.github/readme/task.png)  | ![The live chat of a dispatched run, full screen, with markdown and images](.github/readme/chat.png) |
| **Task page** — description, subtasks, activity, agent, PRs                                      | **Live chat** — markdown, images, full screen, follow the run                                        |
| ![The docs space: a page tree, a rendered doc and its links](.github/readme/docs.png)            | ![Settings with the language switch](.github/readme/settings.png)                                    |
| **Docs space** — the PRDs, specs and reports your agents wrote                                   | **Settings** — skins, light / dark, language, agent profiles                                         |

All pictures use the bundled fictional data (`scripts/dev/readme-media.mjs` makes them).

## Features

- **Finds your sessions by itself** — Claude Code (Desktop and CLI), Codex and Google Antigravity (Gemini)
  conversations show up without any setup. Only whitelisted metadata fields are read from their records; a
  conversation that has no name is called by a short excerpt (60 characters) of the first thing you asked.
- **Groups them** into tasks and requirements by ticket key, spawn tree, branch or PR; the rest lands in _Unsorted_,
  where an AI can suggest a home for each task (you confirm every suggestion).
- **A Jira-style board** with five columns (To do · Needs you · In progress · In review · Done), requirement lanes,
  filters, a list view, PR & CI state, a timeline, ⌘K search and keyboard chords (`?` lists them). Cards that move by
  themselves animate; your own moves do not.
- **Spaces** — every repo becomes its own space with its own task IDs (`HUB-12`); group several repos into one space
  in the settings page.
- **Dispatch and chat** — send a task to `claude -p` or `codex exec` in its own git worktree with an optional budget
  cap, follow its run live, message it, stop it, review the diff line by line, commit, push and open a _draft_ PR.
  Agent Hub never merges. Chat with local Claude Code / Codex from a side pane; chats render markdown and images.
- **Split into tasks** — an agent reads the code and turns a requirement into a flow chart of tasks. Edit it, agree once, and
  the board sends them in order; the next batch starts when you merged the PRs before
- **Hand over** — out of quota, or stuck? Another agent goes on from the same commits and uncommitted files, with a brief
  of what was asked and done.
- **Agents report their own work** — optional hooks and an MCP server let each session report its state, file
  itself under a requirement, name its task and claim unassigned work.
- **Progress pages and docs** — each task can keep a progress page (design vs. build screenshots, live page, test
  reports); Markdown and HTML docs found on disk are browsable and linkable to tasks.
- **English and Chinese** — English by default; switch in _Settings › Appearance › Language_. The CLI, the notes the
  hub sends to agents and the MCP tool descriptions follow the same setting.
- **Two skins** — Material (the default, `material3`) and Classic (`board-v2`); light, dark or follow the system.
- **Stays out of the way** — started on demand by a hook, exits after 10 idle minutes; `bin/hub doctor` explains what
  is wrong. Everything stays on `127.0.0.1`.

## Quick start

macOS or Linux with Python ≥ 3.11 (standard library only):

```sh
curl -fsSL https://raw.githubusercontent.com/iosyyy/agent-hub/main/install.sh | sh
```

It downloads the latest release, checks its checksums, installs to `~/.local/share/agent-hub/<version>/` and starts the hub
on <http://127.0.0.1:18800>. Run it again to update. It does not touch your agents' settings. Optional: `git`, `gh` (PR and
CI state), the Claude Code and / or Codex CLIs.

### From source

Needs Node ≥ 22 and pnpm ≥ 10 as well, to build the web app.

```sh
git clone https://github.com/iosyyy/agent-hub && cd agent-hub
pnpm install
bin/hub install        # builds the web app, copies this checkout to ~/.local/share/agent-hub/<version>/
bin/hub ensure         # starts the hub if it is not running and prints its URL
```

Open <http://127.0.0.1:18800>. `bin/hub install --skin board-v2` deploys the other skin; `bin/hub ensure` restarts an
idle hub onto a new build after the next install.

## Let your agents report in

Without hooks the board infers each session's state from its files. With them, every Claude Code / Codex session
reports its own state (running / waiting for you / finished), files its task under a requirement, gives an untitled
task a short title, and can read the board and claim work.

```sh
bin/hub agents install --claude --codex --dry-run   # show the diff of every file and the commands, write nothing
bin/hub agents install --claude --codex             # back up, then add hooks and the MCP server
bin/hub agents check                                # configured? when did each agent last report?
bin/hub agents uninstall                            # removes only the entries Agent Hub added
```

The same check is a page: **Setup check** (`/setup`) shows every agent's hooks, MCP server and CLI and the hub's own
state, with an Install button that lists the files it will change before it writes anything.

What is written where:

| Agent       | Hooks                                                                                                                                      | MCP server                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/settings.json`: SessionStart, UserPromptSubmit, PostToolUse, Stop, SubagentStop, Notification, SessionEnd                       | `claude mcp add -s user agent-hub -- python3 <hub> mcp` (Claude stores it in `~/.claude.json`) |
| Codex       | `$CODEX_HOME/hooks.json` (default `~/.codex`): SessionStart, UserPromptSubmit, PermissionRequest, PostToolUse, Stop, Interrupt, SessionEnd | `[mcp_servers.agent-hub]` in `$CODEX_HOME/config.toml`                                         |
| Antigravity | its own plugin `~/.gemini/config/plugins/agent-hub/hooks.json`: SessionStart, PreInvocation, PostToolUse, Stop                             | the plugin's `mcp_config.json`, unless an `agent-hub` server is already configured             |
| Gemini CLI  | `~/.gemini/settings.json` (only when it exists): SessionStart, BeforeAgent, AfterTool, AfterAgent, Notification, SessionEnd                | `mcpServers.agent-hub` in the same file                                                        |

- Every hook command ends in `2>/dev/null || true` and takes at most a few seconds, so a stopped or broken hub never
  blocks a turn; reports are spooled while the hub is down. Of a prompt only the first 200 characters and a hash are
  kept. Files are backed up as `<file>.agent-hub-backup-<time>` before they are changed.
- **Codex trust and approvals**: when Codex asks whether to trust a project folder, trust the folders you want your
  agents to report from. Codex also asks before every MCP tool call that is not pre-approved;
  `install` marks only the read-only tools and the agent's own reports as approved
  (`[mcp_servers.agent-hub.tools.<tool>] approval_mode = "approve"` for `whoami`, `board_overview`, `list_tasks`,
  `get_task`, `claim_task`, `set_status`, `link_requirement`, `set_meta`, …). Dispatching runs, approvals and task edits
  still ask you.
- Hooks need Codex ≥ 0.179 (`[features] hooks = true`, on by default); `agents check` warns when it is off.
- **Antigravity and Gemini CLI** are not in the default set: add `--antigravity` and / or `--gemini`
  (`bin/hub agents install --antigravity --dry-run` first). Restart Antigravity afterwards. If Antigravity's settings
  migration copied Claude Code's hooks into a `claude-agent-hub` group, `agents check` points it out: it reports
  Antigravity conversations as Claude ones and drops the hub's notes. `--replace-migrated` removes just that group
  (with a backup). Antigravity conversations are followed read-only in the Chat tab; you continue them in the app.
- Without MCP an agent can use the CLI: `hub claim --requirement "<title>"`, `hub status --text "<one line>"`,
  `hub meta --task HUB-1 --title "<title>" --category frontend --priority high`, `hub release --session <id>`.

Choices you make by hand on the board always win over what an agent reports.

## Configuration

Settings live in `~/.claude/live-hub/config.json` (the data dir; `$AGENT_HUB_DATA` moves it). The file holds only
your overrides of [`config/defaults.json`](config/defaults.json); the settings page edits the common ones.

```json
{
  "ui": { "lang": "en", "skin": "material3" },
  "spaces": [{ "key": "SHOP", "name": "Shop", "color": "#579dff", "repos": ["~/code/shop-*"] }],
  "ticket_prefixes": ["SHOP", "OPS"],
  "repos": { "shop-web": { "short": "web", "github": "acme/shop-web", "side": "frontend" } },
  "docs": { "roots": ["~/notes", "@progress", "@repos"] },
  "dispatch": {
    "budget_usd": 3,
    "max_budget_usd": 20,
    "caps": { "global": 2, "per_repo_writer": 1 }
  }
}
```

| Key                   | What it does                                                                                                       |
| --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `ui.lang`             | `"en"` (default) or `"zh"`: the interface, the CLI, notes sent to agents, MCP tool descriptions, the runner prompt |
| `ui.skin`             | `"material3"` (default) or `"board-v2"`                                                                            |
| `spaces`              | Groups repos into spaces (globs on the checkout path, first match wins); any other repo is its own space           |
| `ticket_prefixes`     | Ticket keys (`SHOP-123`) in titles, branches or PRs that group sessions into one task                              |
| `repos.<name>`        | Per-repo short name, GitHub slug, side (`frontend` / `backend`), path and workspace scripts                        |
| `docs.roots`          | Directories searched in place for `.md` / `.html` / `.txt`; `@progress` and `@repos` are automatic                 |
| `board.stuck_minutes` | Minutes without activity after which a running task is marked "Maybe stuck" (default 30)                           |
| `dispatch.budget_usd` | Default budget cap per run / chat in dollars (`null` = no cap); `max_budget_usd` is the ceiling                    |
| `switches.*`          | Optional behaviour (notifications, sound, auto-dispatch), all off by default                                       |

Fields that make the hub run a program or copy files (`editor`, `terminal_app`, repo scripts, `extra_args`,
`mcp_config`) can only be changed in this file, never over the API.

## How it works

```
session records ──► discovery ──► grouping ──► SQLite store ──► board API ──► web app
(Claude Desktop,    (whitelisted   (ticket key,   (tasks, runs,    (127.0.0.1:   (static Next.js
 CLI, Codex,         fields only)   spawn tree,    docs, claims)    18800)        export)
 progress dirs)                     branch, PR)
                                   hooks / MCP ──► agents' own reports win over inference
```

1. **Discovery** reads the session records of Claude Desktop, the Claude Code CLI, Codex and Antigravity, plus
   progress directories, keeping only whitelisted fields.
2. **Grouping** puts sessions into tasks and tasks into requirements (ticket key, spawn tree, shared branch or PR);
   hooks, MCP calls and your own moves override it.
3. **The board** is served by a Python standard-library server with SQLite on `127.0.0.1:18800`; agent-written pages
   (progress pages, docs) are served read-only and sandboxed on `127.0.0.1:18801`.

Your data stays on your machine: no accounts, no telemetry, no CDN (fonts and components are bundled).

## Project layout

| Path              | Contents                                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `agent_hub/`      | Python backend: discovery, grouping, store, board, HTTP server, dispatch, MCP server, i18n |
| `bin/hub`         | The CLI (`ensure`, `install`, `doctor`, `agents`, `claim`, `status`, …)                    |
| `config/`         | `defaults.json` and the runner prompt (`runner-prompt.md`, `runner-prompt.zh.md`)          |
| `packages/web/`   | The Next.js app (App Router, static export), with `src/i18n/` for the two languages        |
| `packages/ui/`    | Skin-aware React components, skin CSS and Material 3 tokens                                |
| `shared/types.ts` | API types generated from `scripts/api_schema.py` and `agent_hub/model.py`                  |
| `scripts/`        | Dev server, type generation, lint helpers, the mock API (`scripts/dev/`)                   |
| `design/`         | The approved UI drafts                                                                     |
| `src/`, `web/`    | The phase-1 hub page and progress page template (`/classic/`)                              |
| `docs/`           | API contracts and design notes                                                             |
| `tests/`          | Python tests                                                                               |

## Development and tests

```sh
pnpm install
pnpm dev                 # backend + next dev on free ports (never 18800 / 18801)
pnpm dev --mock          # the same with the bundled fictional data
```

Checks, from the repository root:

```sh
python3 -m unittest discover -s tests -t .      # Python
node scripts/ruff.mjs check                     # ruff
pnpm generate-types:check                       # shared/types.ts is up to date
pnpm check                                      # tokens, tsc for web and ui, compileall
pnpm -r --no-bail run lint                      # ESLint, --max-warnings 0
pnpm --filter web test && pnpm --filter ui test # Vitest
pnpm --filter web build                         # static export to packages/web/out
cd packages/web && ./node_modules/.bin/playwright test   # e2e against the export and the mock API
```

The tests run in English; `tests/test_i18n.py`, `packages/web/src/i18n/i18n.test.ts` and `e2e/lang.spec.ts` cover
Chinese and the switch. `tests/test_no_chinese.py` keeps Chinese out of everything but the locale files.
New UI text goes through `t('English text')` with its Chinese in `packages/web/src/i18n/zh.ts`; server text through
`tr('English text')` with its Chinese in `agent_hub/i18n_zh.py`. More in [AGENTS.md](AGENTS.md).

## Contributing

Issues and pull requests are welcome — read the [contributing guide](CONTRIBUTING.md) first: keep changes focused,
add tests for new logic, and run the checks above (CI runs the same ones on Linux). Everyone taking part
follows the [Code of Conduct](CODE_OF_CONDUCT.md). Report security problems privately as described in
[SECURITY.md](SECURITY.md). Releases: [RELEASING.md](RELEASING.md) and [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
