# Changelog

All notable changes to this project. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.5.1] — 2026-12-24

### Fixed

- Usage no longer opens empty when nobody looked at it for a while. The first answer used to be the counts of the last visit,
  so on a new day "Today" showed nothing for up to a minute; now it waits for the new counts, and says so when they take longer.
- Usage, "Today": the chart no longer shows the whole day as one column before it turns into hours.
- Usage asks again after 5 seconds, not a minute, when the hub did not answer.

## [0.5.0] — 2026-12-23

### Added

- Split into tasks, on the requirement page: an agent reads the code (it can change nothing) and proposes tasks, their order,
  who does each and for how much, as a flow chart you can edit. Agree once and the board sends them in order, opens a draft
  PR for each, and starts the next batch when you merged the ones before. A task that stops holds back only what depends on it.
- Auto rework, per task and off by default: when a check fails, a reviewer asks for changes or the branch conflicts, the
  board sends it back to the agent that opened the pull request, up to 3 rounds. The agent may push to that one branch
  without asking again and never merges. The task panel shows the pull request with every round, and "Send it to fix"
  does it once by hand. Comments from people outside the repository are not passed on.

### Changed

- A board card says "CI failed" in a small badge at the bottom instead of a full-width line.

### Fixed

- The pull request of a run started from the board now shows on its task, whoever opened it.

## [0.4.0] — 2026-12-23

### Added

- Hand over…: another agent goes on with a conversation's work, whoever started it (Claude, Codex, Gemini or a run of
  the board). It gets a worktree of its own with the same commits and uncommitted files, and a brief of what was asked,
  done and said, which you can read before you confirm. The first agent's worktree is not touched.

### Fixed

- A conversation on the board also shows the messages you sent while the agent was working, and no longer shows
  background-task notices as if you had written them.
- "Dispatch another" in the default look: its blocks no longer touch each other.

## [0.3.1] — 2026-12-23

### Changed

- Usage chart: a switch moves only the data. Another measure takes every column from its old height to the new one, 7 and
  30 days zoom the time axis, and nothing drops to zero first.

### Fixed

- Usage: `codex-auto-review` is free with a ChatGPT sign-in and takes nothing of the plan; the table says Free
  and it is no longer listed as missing a price. Any model whose rates in `pricing.models` are all 0 reads as free.

## [0.3.0] — 2026-12-23

A local board for the coding agents on your machine: Claude Code, Codex and Google Antigravity (Gemini). It finds their
conversations by itself, groups them into tasks and requirements, and lets you start, follow and review runs.

```sh
curl -fsSL https://raw.githubusercontent.com/iosyyy/agent-hub/main/install.sh | sh
```

Needs macOS or Linux and Python 3.11 or newer. Run it again to update.

### Added

- One-line install and update from a GitHub Release (`install.sh`): checks the checksums, needs only Python 3.11, no Node.
- The board shows a change when it happens: `GET /api/v2/board/stream` tells open pages, which then fetch the board; without
  it they poll every 5 seconds as before.
- A conversation that is not running has "Copy terminal command" (`claude --resume …` / `codex resume …` in its folder), for
  Claude Code and Codex conversations and hub runs.
- A requirement that is done with nothing new for 7 days is archived: it leaves the sidebar and the pickers. New work
  brings it back; one you pin or unarchive yourself stays.
- Unsorted, design R2 (2026-12-22): three tabs (With suggestion / No suggestion / Filed by AI), tasks that share a
  destination in one group with Confirm all, one primary button and a more menu per row, check boxes with a bulk bar
  (shift extends, the group box takes all), the folded one-off Codex runs as one "archive" row, Undo for what the hub
  filed itself. A conversation without a name (a Codex rollout, an unnamed CLI or Desktop session) is called by the
  first thing the user asked (at most 60 characters) instead of its folder or "Codex · repo".
- Rename with AI: a more menu on the requirement page and the sidebar requirement cards asks the inbox AI for a short
  name from the requirement's task titles and summaries (`POST /api/v2/projects/<id>/suggest-name`, the same capped
  `claude -p` call) and shows it for Accept / Edit / Cancel. Requirements still named after a conversation
  (`title_source: "auto"`) are flagged.
- Setup check page (`/setup`, `GET /api/v2/setup`): `hub agents check` and `hub doctor` as rows per agent (hooks, MCP,
  CLI) and for the hub (data dir, live proxy, GitHub), each OK / needs attention / not installed with one action:
  Install (the installer's dry run in a confirm dialog first, `POST /api/v2/setup/install`), Test (the executor
  check) or How (steps for what only you can do: trusting hooks in Codex, restarting Antigravity, signing in).
  The board shows a one-line banner linking there while no agent has the hub's hooks.
- Google Antigravity (Gemini) support: its conversations (`~/.gemini/antigravity/conversation_summaries.db`, read
  only) are workspaces on the board with task keys, spaces and spawn trees; the Chat tab follows their transcript
  read-only. `hub hook antigravity <event>` reads Antigravity's own payload and answers in its format;
  `hub agents install --antigravity` writes an `agent-hub` plugin (hooks + MCP), and `--replace-migrated` removes the
  migrated `claude-agent-hub` hook group that reported Antigravity as Claude. `hub hook gemini` and
  `hub agents install --gemini` do the same for the Gemini CLI. Gemini logo on cards, chat and the new Gemini filter chip.
- Antigravity sub-agents ("verifier", "monitor") are workspaces on their parent conversation's task, named after the
  agent, with "Sub-agent of …" in the panel. Workspaces carry their vendor, so a Gemini workspace without a model
  still draws the Gemini logo. A working folder that holds a space's repos (`~/code/acme` for the glob
  `~/code/acme/*`) belongs to that space; a conversation with several folders lands where most agree.
- The hub files a task itself when its agent was asked at the end of its turn to file it and did not: after 10
  minutes (or once the conversation ended) it applies a high-confidence inbox AI suggestion, marks it "Filed by AI"
  and offers Undo in the panel; a requirement the user or the agent chose always wins.
- Usage page (`/usage`; it was Spend, and `/spend` still opens it): stacked columns by model per day, a click opens the
  day's hours, the legend hides a model; tables by model (input, output, cache read, cache write), conversation,
  requirement and agent. One switch for the whole page: plan quota, API billing or tokens; the last choice is kept.
  Plan quota is what the usage took of the weekly limits, read from what the tools leave on disk, at what the plan costs a
  month (config `pricing.plans`). API prices come from `pricing.models`; estimates are marked, and models without a price are listed as not counted. The chart is drawn with ECharts (Apache-2.0), loaded with the page: bars, figures and
  rows move to their new place when the measure, the range or the day changes.
- Worktrees: disk use by last use, with a clean-up button per band; a Last used column; sort by size or last use. A
  worktree nothing touched for 30 days can be cleaned up even when its task is open or it has unpushed commits: those stay
  on its local branch, which a clean-up never deletes. Uncommitted changes still always keep it.
- Worktrees page: lists every linked git worktree of the known repos, whoever made it (Agent Hub, Claude,
  Antigravity, Codex, other), with its task, size and state (can clean up, uncommitted changes, unpushed commits, in
  use). Tiles and filter chips count them. "Clean up selected…" shows a dry run first (what goes, how much it frees,
  what is skipped and why; other tools' worktrees under their own heading) and removes only on confirm, with
  `git worktree remove` (never forced) and `git worktree prune`; every path is checked again at that moment and
  branches are never deleted.
  Select all takes only what can be cleaned up. The dry run names the ignored files that would be deleted with a
  worktree (`.env`, notes, a local database; not `node_modules` or build output), because git removes those silently.
- GitHub project setup: `CI` workflow (Python 3.11–3.13 on Linux, ruff, generated types, web typecheck /
  lint / unit tests, build artifact, Playwright e2e, one `CI OK` gate), CodeQL for Python and JavaScript/TypeScript,
  a tag-driven `Release` workflow (source and web tarballs, notes from this file, dry run by hand), Dependabot for npm
  and GitHub Actions, issue forms, a pull request template, a Code of Conduct, a security policy with private
  reporting, and `.editorconfig`.
- Requirement hierarchy, design H1 (store v7, docs/design-h1.md): Theme → Requirement (ID `<SPACE>-R<n>`, never renumbered) →
  tasks by category. The requirement page is replaced by the picked artboard (theme tree, crumb, child table by
  category with a segmented Done / In progress / To do bar, details panel), with Jira's extras: + New subtask with a
  category, inline status, Planned finish per category, Activity, Linked tasks, Estimate summed per requirement, column WIP limits in Settings.
  Thirteen task categories with inline SVG icons (the card's left icon in both skins); the agent picks category,
  priority and tags itself (MCP `set_meta`, `hub meta`, `POST /api/v2/claims/meta`), the user's own choice always
  wins; the hook note asks for what is missing and the Claude Stop nudge asks once for everything still missing.
- Agents report and declare their own work (store v6, docs/api-v3.md § M): `hub hook <claude|codex> <event>` records
  a heartbeat per session from Claude Code and Codex hooks (2 s budget, always exit 0, spool when no hub runs); a fresh
  beat decides the session's state over inference (`state_source: hook`). `hub claim / status / release` and the MCP
  tools `claim_task`, `link_requirement` (with an optional `theme`, broad theme), `set_status`, `release_task` let a session
  name its task and requirement itself (beats inference, never the user's own moves; two live sessions cannot hold one
  task without `force`). On SessionStart / the first prompt the hook hands the agent a short note (additionalContext)
  when its task has no requirement yet. Read tools `board_overview`, `list_tasks`, `get_task`, `whoami`,
  `list_unclaimed`. `hub agents install|uninstall [--claude] [--codex] [--dry-run]` merges the hooks and the MCP server
  into Claude Code / Codex config (backups first), `hub agents check` says whether hooks fired. The task panel shows
  `hook report` / `agent report` and a Declared by the agent line.
- Spaces and task IDs like Jira (store v5): every task belongs to a space (the configured `spaces`, any other repo
  its own auto space, MISC for none), found from the repos its sessions edit (worktrees folded, removed ones too), else
  their working dir; tasks are numbered per space (`SHOP-12`), never renumbered, a moved task keeps its old ID as an
  alias. Board `spaces`, `issue.space` / `seq` / `space_aliases`, `project.space`, docs grouped by space, search by ID,
  `GET/PUT /api/v2/settings/spaces`.
- Sub-tasks from the spawn tree: a task whose session was spawned from another task's session gets it as parent
  (`parent_id` / `children`); a parent set or cleared by hand wins and sticks.
- Docs space back end (design D1): docs found in place under `docs.roots` (default `~/.claude/reports`,
  `@progress`, `@repos`), typed by path, deduped by real path and content hash, authors from
  Claude Write / Edit and Codex apply_patch tool calls (incremental by transcript offset, background pass every 60 s),
  requirement by manual link > ticket > author's task > session cwd; `GET /api/v2/docs`, `GET /api/v2/docs/<id>`
  (rendered Markdown, TOC, linked tasks, siblings, git history), `GET /api/v2/blog`, `/api/v2/settings/docs-roots`,
  discovered docs served in place on the content port, in search (`doc_fts`), `docs_count` on the board.
- Timeline tab on the board (`/timeline`, `G T`): events of the filtered tasks, newest first, one block per day.
- Let AI sort on Unsorted: one `claude -p` pass (sonnet tier, no tools, no MCP, no saved session, $0.60 cap) suggests a
  requirement, a new requirement or archive per task from the fields the board shows; each suggestion waits for a
  confirm, or Confirm all AI suggestions; tasks the AI puts under one new name are filed together.
- `hub doctor` reports the running vs installed build, the executors, blocked tiers and every PermissionRequest hook
  in `~/.claude/settings*.json` (read only).
- The Settings page marks a blocked tier like the sidebar and the run picker do.
- A run card with no worktree or branch shows its folder and age.
- Today page (`/today`, `GET /api/v2/today`): what changed since you last looked — five numbers, then Needs you
  (approvals and questions waiting, failed CI, maybe stuck), Got done (a PR merged, a task moved to Done or into In
  review; a conversation turn ending does not count), Running now (agent, its own progress and status line) and
  today's spend of every agent on the machine (the Usage page's figures, by hour). "Mark all as seen" moves the time the page counts from and reads
  every notification; opening the page does not.
- Maybe stuck: a task in In progress whose running session had no activity for `board.stuck_minutes` (config,
  default 30) says "Maybe stuck · 42 min" in red above its card's footer row (`stuck` / `stuck_min` on the board's issue).
  It does not move the card and is not part of "Needs me".
- Next.js front end (`packages/web`, official create-next-app template) built as a static export and served by the
  Python server at `/`; the phase-1 page moves to `/classic/`.
- Two UI skins with the same pages and behaviour: `board-v2` (Classic) and `material3` (Material
  Web 2.5.0, M3 tokens generated from #2DA44E). `?skin=` previews; `capabilities.ui.skin` picks the deployed one.
- `packages/ui`: skin-aware components (Button, IconButton, Chip, TextField, TextArea, Select, Dialog, Menu, Tabs,
  Switch, LinearProgress, Fab, NavRail, Card, Toast, Tooltip), skin and theme providers.
- `design/board-m3.html`: the Material 3 draft (board, issue panel, chat pane, new-task dialog, settings).
- `shared/types.ts` generated from the Python side; `pnpm generate-types[:check]`.
- Repo norms: pnpm workspace scripts, AGENTS.md, CONTRIBUTING / SECURITY / RELEASING, CI workflow, Vitest and
  Playwright suites, ruff config, `pnpm dev` with a fixture server.
- Board actions (docs/api-v2.md phase 2): hand-made issues and requirements, move / archive / manual column,
  priority, tags, sub-issues, relations, inbox accept, docs as pages on the content port (`hub doc add`),
  full-text search, list view, ⌘K with actions, keyboard chords, drag between columns, bell, danmaku.
- Dispatch: `claude -p` / `codex exec` runs in their own git worktree with a progress page, budget caps, queue and
  per-repo writer limit, stop, follow-up messages, new sessions, setup / cleanup / dev scripts (config file only),
  dev-server preview through the live proxy, multi-repo runs, sub-issue branch inheritance, run log.
- Code review and git per workspace: diff with inline comments sent to the agent, commit, push, rebase (with
  conflict help), target branch, draft PR create / update, PR comments; merging stays off (`never_merge`).
- MCP server (`bin/hub mcp`): agents read and create issues, report progress, attach docs and request runs; tool
  approvals through `--permission-prompt-tool` with allow / deny / always-allow on the board.
- Chat with local Claude Code / Codex from the board (right-hand pane and workspace tab), streamed over SSE,
  continuing Desktop / CLI conversations as forks; sessions stay in the CLIs' own local stores.
- Settings page (profiles, switches, skin, tags, repos), worktrees page with orphan clean-up, executors for more
  agent CLIs (detected; only installed ones run).

### Changed

- Timeline, design U1: Important (merged, CI failed, needs you, moved to In review, done; the default), All, or By task;
  the choice is remembered. A row is the clock time, the kind in its colour, the task ID and the subject, with a grey
  second line for the failed checks, what the agent asked, or the first and last time of a fold. "Show earlier" goes back
  as far as the hub has events: the page reads the new `GET /api/v2/events` instead of the board's 50 newest. Merges,
  moves to In review and Done, starts and agents' progress reports are now recorded as events (store v13).
- Docs, design U2: type chips with counts, "Last 7 days" first, then folded groups by requirement with one "No
  requirement (project)" group per project; rows say the task ID, who wrote the doc and when; the most recent doc opens
  when none is chosen. The reader shows its facts and actions in one line and carries contents, related tasks and PRs,
  other docs and history at the right. The Blog tab is unchanged.
- The requirement page, design U4 (docs/design-h1.md § Requirement page). The tree of all themes and requirements is
  gone and the content takes its width. Under the title: done / total, in progress, PRs merged so far and the spend
  of the last 7 days (an estimate, linked to the Usage page; a dash while the hub counts usage for the first time),
  then one bar. The subtask table gains the planned finish of the task's type as a cell that opens a calendar, and a
  click anywhere on a row opens the task. Activity, Docs and PRs are tabs. Rename, Rename with AI, Unpin and Archive
  are in the "⋯" menu next to + Subtask and View on board. At phone width it is one column and a subtask takes two
  lines.
- The board, slimmer (board R1, docs/design-b.md § Board R1). Board, List, PRs & CI and Timeline lose their breadcrumb
  and big title; the view tabs share one row with the filter controls: the agent logos side by side, one
  Filter menu with a count (the text filter first, then Repo / Priority / Tag), Group, and a View menu (Only in
  progress, Show archived). `/` opens the Filter menu with the cursor in the text filter. The filters that are set
  show under the row as removable chips with Clear. The five columns keep equal widths; the heads stay on screen. Lanes have no grey placeholder cells; a lane header is the fold
  chevron, one mark, the title, the theme chip, done/total and a bar. Cards drop the requirement picker inside a
  requirement lane and show two tags, then "+N". At phone width the filter row is one Filter button that opens the
  same controls in a sheet. The top bar's right side is the bell and a "⋯" menu holding language, light / dark, the
  skin preview and the banner toggle.
- Timeline: a conversation ending a turn reads "Turn finished" (it was "Finished", although the board no longer
  treats a turn end as the task being done). A task's back-to-back repeats are one row with "× N" at the latest
  time, across other tasks' events; turn rows are quieter (small grey dot, muted text) than Needs you, CI failed,
  Ready to merge and Breakthrough. The task Activity list folds and mutes the same way.
- Progress: a task that reports 100% while it is still In progress says "Wrapping up" (on the card instead of the
  number, on the task page beside the bar), so a full bar does not read as finished.
- Docs: a doc is attached to a requirement only by a link made by hand or by `add_doc`, a ticket key in its path or
  title, or when a conversation of the requirement wrote it and it lives in a repo of the requirement's project or
  outside every repo.
  Everything else is listed under the project it lives in as "No requirement" (it was "Unsorted"); a file outside
  every repo follows the task whose conversation wrote it. `requirement.how` no longer has `cwd`.
- PRs & CI page: three sections instead of one flat list — Needs you (failed CI, waiting for your review), Still open,
  and Merged in the last 7 days (two rows, then "N more"). A row is the PR's state in one word, "repo #n · title", the
  task ID (a link to the task) with the checks in words ("lint 1 failed · 8 passed", "7/9 passed, 2 running") and the
  agent, and one action: View log, Review or Merge…, each of which opens GitHub (the board never merges). The board
  carries `merged_prs`, the failed checks' names and a PR's diff size.
- The bell counts only what needs you (an approval or a question that still waits, CI that is still red: the same
  rule as the sidebar's Needs me) and runs that finished or failed. A conversation ending a turn (`turn_done`), a PR
  ready to merge and the other kinds are listed under Other without counting. Rows are grouped by task
  ("KEY · title") and no longer repeat the conversation's title.
- List view: the first column shows the task ID (HUB-1) as a link with the type icon instead of a dash; tags stay on
  one line (two chips, then "+N"); sorting by key follows that ID.
- New task dialog: the title and the description are the body; requirement, repo, type, priority, profile, budget,
  parent task, tags and permission mode are a row of chips that open their picker in place. The footer has attach on
  the left, Create only and Create and dispatch on the right; ⌘↵ / Ctrl+Enter creates and dispatches. A breadcrumb
  (project › New task) replaces the heading. Values, defaults and validation are unchanged.
- Task panel: one status row (the status pill opens the column picker; a green dot with "Live from the agent" or a
  grey one with "From records" says where the state comes from, the detail in its tooltip; the agent's progress with
  a thin bar), a Latest progress card (the agent's last status sentence, when and who) instead of the Claim rows, and
  a compact details grid (Owner, Type, Priority, Tags, Requirement, PR). A value the agent set carries one ✦ (also on
  the task page). Repo, parent task, estimate, subtasks, relations and docs sit under More, closed until opened and
  remembered. The panel has its own tabs: Conversation first (the task's conversations, the one the tabs follow, and
  its chat), then Activity, Changes, Git, Processes, Preview; the task page lists Conversation first too.
- Settings: a section list on the left scrolls to a section and marks the one in view (a select at the top on a
  phone); Language is a section of its own. The skins are named Classic (`board-v2`) and Material (`material3`); the
  ids are unchanged. The shipped tier notes are translated with the interface.
- The whole project is in English: code, comments, docs, tests, fixtures and the mock servers' data. Chinese lives only
  in the locale files (`agent_hub/i18n_zh.py`, `agent_hub/locale_zh_matchers.py` for words matched in agent and user
  text, `config/runner-prompt.zh.md`, `README.zh-CN.md`, `packages/web/src/i18n/zh.ts`); `tests/test_no_chinese.py`
  enforces it. Tests assert English; `tests/test_i18n.py` covers Chinese.
- Documents are stored once (store v8). `add_doc` / `hub doc add` / `POST /api/v2/docs` link the original file
  instead of copying it: a hard link for spec / design / anything titled or named PRD (survives the original being
  moved or deleted), a symbolic link otherwise, and a symbolic link with a `note` when a hard link is impossible
  (another file system). The content port follows only the links recorded in `doc.links`. Found documents keep no
  text: `doc_fts` is a contentless FTS5 index (`contentless_delete=1`, SQLite >= 3.43; older SQLite keeps one copy
  in the index), `doc_found.text` is NULL, search reads the file for its snippet. About 22 MB less on a busy machine
  once the database is vacuumed.
- Sidebar redesigned (S3, 2026-12-20) with a project switcher (P2): pick a space and the board, list, PR, timeline,
  inbox and docs follow `?space=`; requirement cards with progress and agents; a 24-hour activity chart. Board payload
  gains `activity_24h` (events per local hour over the last 24 h) and `events_24h`.
- Material 3 is the default skin (2026-12-20), in the board-v2 colours (M3 roles generated from the board-v2 palette),
  with design B's board: the same card content and order, logo tier pills, filter-chip pickers, the Sources footer.
  board-v2 stays selectable. The page no longer opens unstyled: Material Web is bundled to `/m3/material.js`, loaded
  from `<head>`, and every md-* element has a first-paint style with its final box (e2e `fouc.spec.ts`).
- Bell and timeline fold back-to-back turn events (Needs you / Finished) and identical repeats of one task; the badge
  counts rows.
- Switching views (tabs and `G` chords) keeps the filters, the chat pane and a `?skin` preview.
- ⌘K shows a result's whole sub line when the match is in it.
- Dispatch and chat default to Claude Code's `auto` permission mode: under `acceptEdits` with no prompts every
  Bash call was denied, so agents could not commit or test.
- `<data>/config.json` holds overrides only; an unedited full copy of shipped defaults is migrated (backup kept).
- `hub install` builds the web app and takes `--skin`.

### Fixed

- An update without `lsof` (many Linux machines): the hub's own pid is used to stop the old process.
- Docs list in English: a two-word kind (Codex review) no longer runs into the title.
- Status chips that are buttons (requirement page, task panel) keep their colour; the skins' button reset won.
- board-v2: the top bar's ≡ button no longer stretches across the bar (it shared a class with the sidebar's rows),
  so the brand sits on the left and the search has its width again.
- One requirement showed hundreds of unrelated docs: every file under a folder its conversation had run in was
  attached to it. A requirement whose tasks changed files in one project and merely ran a helper in another was
  listed under the other project (a 1 : 1 tie went to the first configured project); changed files now outweigh a
  working folder.
- A workspace deleted in the instant its run ended skipped the repo's cleanup script; two reaps at once recorded a
  setup / cleanup script that had exited 0 as "lost" (failing the run). A second Approve arriving while the first is
  still starting the run is refused as "already being handled", as documented.
- Tests that failed now and then: the chat SSE test read one stream in two passes; test processes shared one range
  of live ports; the CLI parity test built its second world before the first one's live proxy had released its
  ports; the e2e specs shared one mock server (each worker now starts its own on free ports and resets it before
  every test; specs import `test` from `e2e/fixtures.ts`).
- Settings › Executors › Try it: escape codes are removed from a CLI's output, Gemini CLI's "not running in a
  trusted directory" becomes one line naming the folder to trust (the check never bypasses it), the raw output sits
  behind Details, and the check runs in one fixed folder (`<data>/executor-check`) so trusting it once is enough.
- Material 3: the view tabs (and other parts bound after hydration) did not react to clicks.
- A dashboard chat turn in flight no longer lets the idle exit stop the hub.
- Request threads close every module's database connection, not only the write store's.

### Performance

- Desktop session records are cached as the 25 fields the board reads (hub RSS 270 → 156 MB a minute after start).
- Content-hashed `/_next/static/` files are cached by the browser; HTML and the API stay `no-store`.
- The board's ETag leaves out `now`, so an unchanged board polls as a 304.

## [0.2.0] — 2026-12-18

### Added

- Phase 1: the read-only base. Separate repository with `bin/hub` CLI and forwarders from the old live hub; Desktop,
  CLI, Codex, manual and progress-dir discovery with source health; requirement (project) model and automatic
  grouping (manual lock > ticket > spawn tree > PR / branch > inbox); SQLite store; `GET /api/v2/board`; app port
  18800 and read-only content port 18801 with Host checks; the vanilla board UI built to `design/board-v2.html`.

[Unreleased]: https://github.com/iosyyy/agent-hub/compare/v0.5.1...HEAD
[0.5.1]: https://github.com/iosyyy/agent-hub/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/iosyyy/agent-hub/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/iosyyy/agent-hub/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/iosyyy/agent-hub/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/iosyyy/agent-hub/releases/tag/v0.3.0
