# Agent Hub

Agent Hub is a local, single-user workspace for the coding agents running on your machine. It finds your Claude Code
(Desktop and CLI) and Codex sessions by itself and shows them on a Jira-style board: requirements, the tasks under
them, the sessions working on each task, their pull requests with CI and review state, per-task progress pages, and
the docs and design drafts that belong to them. It runs on `http://127.0.0.1:18800/`. No accounts, no cloud, no
telemetry.

The backend is a Python standard-library server with SQLite; the front end is a Next.js static export with two
interchangeable skins (Material 3 and board-v2). The UI text is Chinese.

## Features

- **Automatic discovery**: Claude Desktop, Claude Code CLI and Codex sessions appear without any registration
  (`bin/hub register` covers agents it cannot see). Only whitelisted metadata fields are read.
- **Grouping**: sessions are grouped into tasks and requirements by ticket key, spawn tree, PR or branch; the rest lands
  in an inbox (未归类), where an AI can suggest a home for each task (you confirm).
- **Spaces**: every repo becomes its own space (Jira-style project) with per-space task IDs; group several repos into
  one space in the settings page or with the `spaces` key of the config file.
- **Board, list, PRs, timeline**: five columns (todo / waiting for you / running / review / done), PR and CI state, a
  timeline, ⌘K search and keyboard chords (`?` lists them).
- **Dispatch and chat**: send a task to `claude -p` or `codex exec` in its own git worktree with a budget cap; follow
  up, stop, review the diff, commit, push and open a draft PR (Agent Hub never merges). Chat with local Claude Code /
  Codex in a side pane.
- **Agents report their own work**: optional hooks and an MCP server let each session report its state, file itself
  under a requirement and claim unassigned tasks.
- **Progress pages and docs**: each task can keep a progress page (design vs. build screenshots, reports); Markdown
  and HTML docs found on disk are browsable and linkable to requirements.
- **Stays out of the way**: started on demand by a hook, exits after 10 idle minutes; `bin/hub doctor` explains what
  is wrong.

## Requirements

- macOS or Linux, Python ≥ 3.11 (standard library only at runtime)
- Node ≥ 22 and pnpm ≥ 10 (to build the web app)
- Optional: `gh` (PR and CI state), `git`, the Claude Code and / or Codex CLIs

## Install

```sh
git clone <this repository> agent-hub && cd agent-hub
pnpm install
pnpm build                       # static export -> packages/web/out
bin/hub install [--skin material3|board-v2]
bin/hub ensure                   # start the hub if it is not running and print its URL
```

`bin/hub install` copies the checkout to `~/.local/share/agent-hub/<version>/` and points `current` at it;
`bin/hub ensure` restarts an idle hub onto a new build. Settings live in `<data dir>/config.json` (data dir:
`$AGENT_HUB_DATA`, default `~/.claude/live-hub`), which holds only your overrides of `config/defaults.json`.

## Run in development

```sh
pnpm dev            # backend + next dev on free ports; prints both URLs
pnpm dev --mock     # same, with the bundled sample board instead of this machine's sessions
```

`?skin=board-v2` previews the other skin without saving it; `?fixture=1` shows the bundled sample data. Development
instances never use the installed ports (18800 / 18801).

## Hooks and MCP (optional)

Without hooks the board infers each session's state from the session files. With them, every Claude Code / Codex
session reports its own state (running / waiting for you / finished), files its task under a requirement and can read
the board and claim unassigned work.

```sh
bin/hub agents install --dry-run   # show the diff of every file it would change and the commands it would run
bin/hub agents install             # Claude Code and Codex (--claude / --codex for one); backs up files first
bin/hub agents check               # are hooks and MCP configured, and when did each agent last report
bin/hub agents uninstall           # removes only the entries Agent Hub added
```

- **Hooks**: Claude Code entries go to `~/.claude/settings.json`, Codex entries to `~/.codex/hooks.json`. Each hook
  call takes at most 2 seconds and always exits 0; when the hub is not running, reports are spooled and sent later. Of
  a prompt only the first 200 characters and a hash are kept.
- **MCP**: Claude Code via `claude mcp add -s user agent-hub -- python3 <hub> mcp`; Codex via `[mcp_servers.agent-hub]`
  in `config.toml`. Tools include `board_overview`, `list_tasks`, `get_task`, `whoami`, `claim_task`, `release_task`,
  `set_status`, `link_requirement`, `set_meta` and `list_unclaimed`.
- **Without MCP**: `hub claim --requirement "<title>"`, `hub claim --issue HUB-1`, `hub status --text "<one line>"`,
  `hub release --session <id>`, `hub meta --session <id> --category frontend --priority high`
  (`--title "<标题>"` names a task created without a title; a title you typed is never replaced).

Choices you make by hand on the board always win over what an agent reports.

## Screenshots

_Screenshots will be added here._

## Repository layout

`agent_hub/` Python backend · `bin/hub` CLI · `config/` defaults and the runner prompt · `packages/web/` Next.js app ·
`packages/ui/` skin-aware components and tokens · `shared/types.ts` generated API types · `scripts/` dev, type and lint
helpers · `design/` UI drafts · `web/` and `src/` the phase-1 page (served at `/classic/`) · `docs/` API contracts and
design notes · `tests/` Python tests. Details and commands: [AGENTS.md](AGENTS.md).

## Contributing, security, releases

[CONTRIBUTING.md](CONTRIBUTING.md) · [SECURITY.md](SECURITY.md) · [RELEASING.md](RELEASING.md) ·
[CHANGELOG.md](CHANGELOG.md)

## License

[MIT](LICENSE)
