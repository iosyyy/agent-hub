# API v3 — wave 3, vibe-kanban parity (2026-12-19)

Extends docs/api-v2.md (same write rules: `X-Agent-Hub: 1`, Origin check, `error` in the interface language, manual wins). Feature list
and scope: docs/vibe-kanban-parity.md. `<wid>` is a board workspace id (`w_…`); it resolves to the workspace's git
directory (hub-run worktree, or a Desktop / CLI / Codex session's cwd when it is a git checkout), so review and git
actions work for every agent, not only hub runs.

## G · Git and review (agent_hub/gitops.py, agent_hub/review.py, agent_hub/uploads.py)
| Route | Reply / effect |
|---|---|
| `GET /api/v2/workspaces/<wid>/git` | `{repo, dir, branch, base, ahead, behind, dirty: [{path,status}], rebase_in_progress, conflicts: [path], remote: bool, pr: {url,number,state,draft,ci,review}|null, can: {push, pr_create, pr_update, rebase, merge}}` |
| `GET /api/v2/workspaces/<wid>/diff` | `{base, files: [{path, old_path, status: A|M|D|R, adds, dels, binary}]}` — merge-base(base, HEAD) to the working tree, untracked files included |
| `GET /api/v2/workspaces/<wid>/diff?file=<path>&context=3` | `{path, hunks: [{header, lines: [{t: " "|"+"|"-", a: <old no|null>, b: <new no|null>, text}]}], binary, too_large}` (cap 2 MB / 20k lines) |
| `GET/POST /api/v2/workspaces/<wid>/comments`, `DELETE …/comments/<id>` | `{path, line, side: "new"|"old", text}`; stored per workspace; `sent` flag |
| `POST /api/v2/workspaces/<wid>/review/send` | `{extra?}` — composes "Code review comments" (file:line + quoted line + comment) and sends it through `dispatch.message` for a hub run; for other sessions replies `{ok, text}` to copy into Claude |
| `POST …/git/commit` | `{message}` commit everything (user click) |
| `POST …/git/push` | `git push -u origin <branch>` (user click) |
| `POST …/git/rebase` | `{onto?}` fetch + rebase; on conflict reply `{ok:false, conflicts:[…], error}` and leave the rebase open |
| `POST …/git/rebase/abort`, `POST …/git/resolve-with-agent` | abort; or send "Resolve the rebase conflicts" with the conflict list to the run |
| `POST …/git/target` | `{base}` change the target branch (stored per workspace) |
| `POST …/git/pr` | `{title?, body?, draft: true}` push then `gh pr create --draft`; empty title/body → built from the issue title, the run's last summary and `git log base..HEAD` |
| `POST …/git/pr/update` | push + `gh pr edit` (title/body if given) |
| `GET …/git/pr/comments` | PR review comments + issue comments via gh (`{path?, line?, author, body, url, created_at}`) |
| `POST …/git/merge` | 403 "By your rules, PRs are not merged PR" while `dispatch.never_merge` is true |
| `POST /api/v2/uploads` | `{name, mime, data_base64}` png/jpg/gif/webp ≤ 10 MB → `{ok, id, path, url}` stored in `<data>/uploads/`; `dispatch.start/message` accept `images: [path]` and mention them in the prompt |

## H · Issue model, MCP server, approvals (store v3, board, agent_hub/mcp_server.py, agent_hub/approvals.py)

Design H1 (store v7) adds to the issue: `category` + `category_source` (user > agent > ai > title > repo > default),
`priority_source` / `tags_source` (user | agent), `estimate` (Estimate), `created_at` (the stored row's time, else when the
board first numbered the task; the task page's Created); `PATCH /api/v2/issues/<id>/meta` takes `category`
(a name or a label, null = back to derived) and `estimate` (0..1000 or null). From the page a value becomes the
user's; from an agent (`X-Agent-Hub-Caller` mcp / cli / hook) the user's own values are kept and listed in `kept`.
Requirements gain `rid` (`<SPACE>-R<n>`, project_seq, never renumbered; `rid_aliases` after a move), `body`,
`status` (`status_manual` or derived), `priority`, `eta` ({category: YYYY-MM-DD}) and `theme_manual`;
`PATCH /api/v2/projects/<id>` takes `theme`, `body`, `status`, `priority`, `eta` (a null date drops it). The board
carries `wip` ({column: max}) from settings `ui.wip` (PATCH /api/v2/settings {ui: {wip}}).
- Issue fields: `priority: "urgent"|"high"|"medium"|"low"|null`, `tags: [tag_id]`, `parent_id`, `children: [id]`,
  `relations: [{id, type: "blocks"|"blocked_by"|"related"|"duplicate", issue_id}]`, `approvals: [pending approval]`,
  `run_requests: [pending run request]`. Workspaces also carry `cwd` (track G's git routes read it first).
- Store v3 (agent_hub/store.py migration 3, helpers in agent_hub/issue_meta.py): `issue.priority`, `issue.parent_id`,
  `tag(id, name UNIQUE NOCASE, color, created_at)`, `issue_tag(issue_id, tag_id)`, `relation(id, issue_id, related_id,
  type, pair)` — one link is two rows sharing `pair`, the second with the inverse type (blocks ↔ blocked_by; related
  and duplicate symmetric), so deleting either id removes both — plus `run_request` and `approval` below.
- Extras are written on their own path, because the core `PATCH /api/v2/issues/<id>` and `POST /api/v2/issues` stay in
  writes.py: `PATCH /api/v2/issues/<id>/meta` (POST accepted too) `{priority?: <p>|null, tags?: [tag_id] (replaces),
  parent_id?: <id>|null}` → `{ok, issue_id, changed}`; 400 bad value or a parent cycle, 404 unknown issue / tag. To
  create an issue with extras: `POST /api/v2/issues` then `PATCH …/meta` (what MCP `create_issue` does).
  `POST /api/v2/issues/<id>/tags {name | tag_id, color?}` adds one tag (created by name when missing).
- `GET/POST /api/v2/tags` `{name, color: "#rrggbb"?}` (409 on a duplicate name), `PATCH/DELETE /api/v2/tags/<id>`;
  board gets `tags: [{id,name,color,count}]`. Search indexes an issue's tag names.
- `POST /api/v2/issues/<id>/relations` `{type, issue_id}` (an existing link is returned as is),
  `DELETE /api/v2/relations/<id>` (inverse kept in sync).
- Reads for agents: `GET /api/v2/issues?status&priority&tag&search&parent_id&project_id&archived&limit` → `{issues:
  [compact]}` (`parent_id=none` = top level, `priority=none` = unset); `GET /api/v2/issues/<id>` → `{issue, tags}`;
  `GET /api/v2/context?run&session&host_session&cwd` → `{issue_id, via: run|host_session|session|cwd|null, issue,
  workspace_id, run_id, session, progress_dir}`; `POST /api/v2/progress {step, status: RUNNING|PASS|FAIL|DONE|PENDING,
  text, major?, run?, session?, host_session?, cwd?}` appends one line to the caller's progress.jsonl. The caller must
  match a known run / session / workspace (a `run` that does not exist → 400; nobody matched → 400); the line goes
  to that workspace's progress dir, and a missing `.live-progress/` is created only under the matched workspace's
  own worktree or cwd, never under a directory the request names.
- Two request gates (2026-12-20 review). Neither is a security boundary against a local process that tries hard;
  they stop mistakes and agents calling the API directly:
  - `X-Agent-Hub-Caller: mcp` — sent by `bin/hub mcp` on every call; required for run- / session-scoped writes:
    `POST /api/v2/progress`, `POST /api/v2/approvals`, `POST /api/v2/approvals/<id>/cancel` (else 403).
  - `X-Agent-Hub-Token: <token>` — decisions: `POST /api/v2/approvals/<id>`, `POST /api/v2/run-requests/<id>/approve`
    and `…/reject` (else 403 "Needs the confirmation token from the board page…"). The token is random per server process
    (`agent_hub.approvals.decision_token()`); the server stamps it into the HTML it serves as
    `<meta name="agent-hub-token" content="…">` (wired in app.py next to `data-skin`) and the web UI sends it back.
    The MCP server never receives it. Anything that fetches the page from 127.0.0.1 can read it.
- A sub-issue dispatched while its parent has a hub-run branch starts from that branch (branch inheritance) — track I
  (dispatch) owns this; the board's `parent_id` is the input.
- MCP server `bin/hub mcp` (stdio, JSON-RPC 2.0, one message per line), talking to the app port over HTTP with
  `X-Agent-Hub: 1` (port: `AGENT_HUB_PORT`, else `ports.app`; when nothing answers it runs `hub ensure` once). Both
  protocol eras: legacy `initialize` (2024-11-05, 2025-03-26, 2025-06-18, 2025-11-25; the requested version is echoed
  when known, else 2025-11-25) + `notifications/initialized`; modern 2026-07-28 `server/discover` and per-request
  `_meta["io.modelcontextprotocol/protocolVersion"]` (unknown → error -32022 with `supported`), `resultType:
  "complete"` on modern results; `ping`; `tools/list` with JSON Schemas; `tools/call` → text content blocks (`isError`
  for tool errors). Checked against the MCP spec 2026-07-28 / 2025-11-25 via Context7 on 2026-12-19. Tools:
  `get_context` (caller from env `AGENT_HUB_RUN_ID`, `CLAUDE_CODE_HOST_SESSION_ID`, `CLAUDE_CODE_SESSION_ID`, else
  cwd), `list_issues {status?, priority?, tag?, search?, parent_id?, project_id?, limit?}`, `get_issue {issue_id}`,
  `create_issue {title, description?, priority?, parent_id?, project_id?, repo?, tags?: [name]}`, `update_issue
  {issue_id, title?, description?, column?, archived?, priority?, parent_id?, tags?: [name]}`, `add_tag {tag, issue_id?,
  color?}`, `create_relation {type, related_id, issue_id?}`, `add_doc {title, kind, path|content, format?, issue_id?}`
  (links to the caller's issue by default, else to the caller's session), `report_progress {step, status, text,
  major?}`, `start_run {profile, budget_usd?, issue_id?, note?}` (no budget = no limit) → a run request awaiting approval (an agent never
  spends money without the user's click), `message_run {run_id, text}`, `get_run {run_id, tail?}`, `approve` (below).
  `bin/hub mcp --print-config` prints the `mcpServers` JSON (server name `agent_hub`) to paste into Claude / Codex.
- Run requests: `run_request(id, issue_id, profile, budget_usd, note, requested_by, state: pending|approved|rejected,
  run_id, error)`. `POST /api/v2/run-requests {issue_id, profile, budget_usd?, note?, requested_by?}`,
  `GET /api/v2/run-requests` (pending), `POST /api/v2/run-requests/<id>/approve {budget_usd?, permission_mode?}` →
  `agent_hub.dispatch.start(issue_id, profile, budget_usd, permission_mode, note)` → `{ok, run_request, run}` (a failed
  start answers the error and leaves the request pending with `error`), `POST …/reject {message?}`. Approve claims
  the request first (`pending → approving` with a conditional UPDATE), so two clicks or two processes start exactly
  one run; the second gets 409 "This dispatch request is already being handled". Budgets must be finite numbers (NaN / Infinity → 400). Board:
  `run_requests: [pending]`; the issue's needs "Waiting for you to approve a dispatch: <profile> · $<budget>", column attention (a manual column
  wins); event needs_attention. (Replaces the earlier `POST /api/v2/runs/<id>/approve`: the run table is track I's, so
  nothing is written there until the user approves.)
- Approvals: permission mode `approve` (track I adds it to `capabilities.permission_modes` and passes, for such a
  run, `--permission-mode default --permission-prompt-tool mcp__agent_hub__approve --mcp-config
  <data>/runs/<id>/mcp.json`; `agent_hub.approvals.claude_args(run_id)` returns the last four and writes the file,
  whose server entry runs `bin/hub mcp` with `AGENT_HUB_RUN_ID`). Tool `approve {tool_name, input, tool_use_id?}`
  creates `approval {id, run_id, tool, input_summary, state: pending|allowed|denied|expired, remember}` via `POST
  /api/v2/approvals {tool_name, input, run_id?, tool_use_id?, requested_by?}`, long-polls `GET
  /api/v2/approvals/<id>/wait?timeout=25` (→ `{approval, final, reply?}`) until a decision or
  `dispatch.approval_timeout_s` (default 900; the server marks it expired), decided by `POST /api/v2/approvals/<id>`
  `{decision: "allow"|"deny", remember?: bool, message?}` (409 when already decided; remember = allow this tool name
  for the rest of the run, later prompts are allowed at once and recorded), and returns the Claude Code
  permission-prompt-tool reply. `GET /api/v2/approvals` lists pending ones; overdue approvals (created_at +
  approval_timeout_s) are expired whenever pending ones are listed or the board is built, not only inside `wait`.
  When the MCP client sends `notifications/cancelled` for an in-flight `approve` call, the server calls `POST
  /api/v2/approvals/<id>/cancel` (pending → expired, "request cancelled") and sends no response for that request. A tool
  input over 64 KB is stored as `{"_truncated": true, "bytes": n}` (the MCP side still answers with the original). Verified in the Claude Code docs
  (code.claude.com cli-reference + errors, 2026-12-19): return ONE text content block whose text is
  `{"behavior":"allow","updatedInput":<the original input>}` or `{"behavior":"deny","message":"<reason>"}`; no
  `structuredContent`; Claude Code waits for the MCP server up to `MCP_TIMEOUT` (30 s) before the first turn; tools
  flagged `anthropic/requiresUserInteraction` cannot be approved this way (an allow becomes a deny). A hub that
  cannot be reached, a timeout or a server error is always a deny with the reason. Board: `approvals: [pending]`; the
  issue (and the hub-run workspace asking) shows waiting with needs "Waiting for your approval: <tool> <summary>", column attention;
  event `needs_attention`.

## I · Workspace operations (agent_hub/workspace_ops.py, agent_hub/executors.py, dispatch.py, agent_hub/settings.py)
- File-only fields: anything that makes the hub run a program or copy files —
  `repos.<name>.path / setup_script / cleanup_script / dev_script / copy_files`, settings `editor` / `terminal_app`,
  and `profiles.<name>.mcp_config / extra_args` — is changed only by editing `<data>/config.json`. `PATCH
  /api/v2/repos/<name>` and `PATCH /api/v2/settings` answer 403 "<field>: this can only be
  changed in <data>/config.json (so an agent cannot change scripts over the API)" when a request changes one (sending the current value back, or leaving it out, is fine and keeps
  it). GET still returns them with a marker: repo `locked: {path: true, setup_script: true, …}`, settings `locked:
  {editor: true, terminal_app: true}`, each profile `locked: {mcp_config: true, extra_args: true}`, so the settings
  page shows them read-only. Still editable over HTTP: profile name / label / executor / model / cap / use_for,
  `default_profile`, `switches` (the user's click), `dev_port_env` (not a reserved name such as PATH, HOME, LD_*,
  DYLD_*, AGENT_HUB_*).
- Repo settings `GET/PATCH /api/v2/repos/<name>` `{path, setup_script, cleanup_script, dev_script, dev_port_env:
  "PORT", copy_files: [".env.local"]}` (stored in `<data>/config.json` → `repos`). Dispatch copies `copy_files` from the
  main checkout (links are never followed out of the repo; each failed entry is reported; copied files go into the
  repo's local `info/exclude`, as does `.live-progress/`), runs setup before the agent and cleanup after it, each as a
  process with its own log. Timeouts `workspace.setup_timeout_s` (600; a timed-out setup fails the run and frees its
  slot), `cleanup_timeout_s` (300); a later turn waits for the previous cleanup. A run records each worktree before
  `git worktree add`, so orphan clean-up never removes one being created.
- Processes `GET /api/v2/runs/<id>/processes` `[{id, kind: setup|agent|cleanup|dev, state, started_at, ended_at, exit,
  log_tail}]`, `GET /api/v2/processes/<id>/log?tail=`.
- Dev server `POST /api/v2/workspaces/<wid>/dev/start|stop`: runs `dev_script` in the workspace dir with a free port
  in `dev_port_env` (and `PORT`), `HOST=127.0.0.1` and the agent's cleaned environment; waits
  `workspace.dev_start_wait_s` (20) and keeps probing 127.0.0.1 and ::1 in the background up to
  `dev_start_timeout_s` (120). Once the port answers it registers it with the live proxy (`live.json` in the
  workspace's progress dir) so the preview is framable; board workspace `dev: {state: none|starting|running|stopped|
  failed, port, url, preview_url, error}` (a dev process that exits or never answers is `failed`, `error` = the reason
  or its log's last line). `GET /api/v2/workspaces/<wid>/dev` returns it too.
- `POST /api/v2/workspaces/<wid>/open` `{app: "editor"|"terminal"|"finder"}` → `open -a <app> <dir>` (editor from
  settings, default the JetBrains `idea` script if present).
- `PATCH /api/v2/workspaces/<wid>` `{name?, pinned?, archived?}`; `POST …/duplicate` (new run, same issue and prompt);
  `DELETE /api/v2/workspaces/<wid>` with body `{"confirm": 1, "force"?: 1}` (plug-in write routes do not see the query
  string; hub runs only: stop the agent, let its cleanup finish, `git worktree remove`, delete branch if merged or
  `force=1`).
- Hand over (`agent_hub/handover.py`): another agent goes on with a conversation's work. `GET
  /api/v2/workspaces/<wid>/handover` → `{wid, issue_id, who, vendor, stops, live, code: [{repo, branch, base, commit,
  commit_count, files, big}], missing, brief}` and changes nothing. `POST` with `{profile, budget_usd?,
  permission_mode?, note?}` → `{run}`: the new run gets its own worktree and `hub/…` branch at the source's HEAD, with
  the uncommitted files copied in uncommitted (ignored files, `.live-progress/` and nested worktrees are not; over
  100 MB of new files only tracked changes are). The source's worktree, index and branch are only read. A hub run that
  is still active is stopped first (`stops`); a conversation of another app keeps running (`live`), and its next hook
  tells it once that the task went to another agent. `brief` is the exact text added to the new run's prompt, put
  together from git, the progress page and the conversation file without a model call. The new run carries
  `handover: {wid, who, at}`.
- Auto rework (`agent_hub/rework.py`): a failed check, a review or a merge conflict on a run's pull request goes back to
  the run. Per run and off by default: `rework: true` in the bodies of dispatch, create-and-dispatch and hand over, or
  `POST /api/v2/runs/<id>/rework` `{on}` → `{run}`. A hand-over does not carry it along.
  - `run.rework` = `{on, max, stopped, why, rounds: [{n, at, since, ended_at, kind: ci|review|conflict, text,
    state: fixing|fixed|failed, checks, comments, conflict}]}`. `since` is when the problem came up, `at` when it was
    sent. `pr.ci.at` is when the last (failed) check finished.
  - The server's background loop reads the PR with one `gh api graphql` call, at most once a minute per run, and only for
    runs that have it on (or a round open), are not working and have an open PR. Only a PR whose head is the run's own
    `hub/…` branch in the same repo counts.
  - All problems go out as one message, at most 3 rounds. A round is written to the database with a conditional update
    before its message is sent, so two hubs cannot send it twice. What was sent once (check names per commit, comment
    ids, conflict per commit) is not sent again by itself. A review counts as answered by a new commit: GitHub keeps the
    threads open until someone resolves them.
  - Only comments whose `authorAssociation` is OWNER, MEMBER or COLLABORATOR are passed on, quoted and cut at 1,500
    characters. The message allows commit and push to that one branch; no force push, no merge, no CI configuration.
  - It stops (`stopped`, `why`, one `needs_attention` event) after the last round, when the budget is used up, when the
    agent asked something, when it ended its turn without a push, or when the message could not be sent. The stop is
    over when nothing is wrong any more or the user wrote to the run.
  - The agent pushes. When its turn ended well with a commit it did not push (Codex has no network by default), the hub
    pushes that commit to the same branch, never forced.
  - `POST /api/v2/runs/<id>/rework/send` `{}` → `{run}` sends the current problems once, also while it is off; after a
    stop it adds one round. 409 when the run is working, has no open PR of its own, its checks are still running or
    nothing is wrong; 502 when GitHub did not answer.
  - Column: a task whose round is open is In progress even with a red check; one that stopped with an open PR needs you.
- Worktrees page (`agent_hub/worktrees.py`, routes in `server/routes_worktrees.py`): every linked git worktree of the
  repos the hub knows (config `repos` plus the main checkout of every workspace directory on the board), whoever made
  it. The main checkout is never a row.
  - `GET /api/v2/worktrees[?refresh=1]` → `{worktrees, scanning, scanned_at, took_ms, sizes_pending, error}`. The scan
    (`git worktree list --porcelain` per repo, `git status` / `git rev-list` per worktree, one `lsof` for process
    cwds) runs in a background thread and is cached for 60 s; a request waits at most 1.5 s and serves the last
    result with `scanning: true`. `refresh=1` starts a new scan. Sizes (`du -sk`) come from their own workers and
    are kept for 15 minutes: `size_kb` is null with `size_pending: true` until measured.
  - Row: `path`, `short` (as shown), `repo`, `repo_path`, `branch`, `head`, `maker` (`hub` | `claude` | `antigravity`
    | `codex` | `other`, by path; a path that says nothing takes the agent of the session working in it,
    `maker_by: "session"`), `task` / `task_title` / `issue_id` / `wid` (the workspace whose directory is in it),
    `state`, `reason`, `dirty` (uncommitted paths), `unpushed` (commits), `size_kb`.
  - `state`, first match wins: `in_use` (reason `session`: a live session or an active hub run; `process`: a process
    cwd inside it; `locked`: locked by git; `hub`: it holds the running hub's code, data dir or working directory),
    `keep` / `unchecked` (git could not tell, or the process list could not be read), `dirty` (`git status --porcelain` not empty), `unpushed` (HEAD has
    commits reachable from no remote-tracking ref and not from the default branch; other local branches do not
    count), `cleanable` (every task working in it is Done or archived, or it has no task and nothing touched it for
    7 days; or nothing touched it for 30 days, reason `idle`, whatever its task says: commits that were never pushed stay
    on its local branch, so only a detached HEAD with such commits is left out), else `keep` (`task_open` / `recent`).
  - `POST /api/v2/worktrees/open` `{path, app}` opens a listed worktree in the editor / terminal / Finder.
  - `POST /api/v2/worktrees/cleanup` `{paths, dry_run: true}` → `{would_remove, skipped, freed_kb}`; a row in `would_remove` also has `local` (up to 8 ignored files or folders that would be deleted with it, without what a build puts back; null when git could not tell) and `local_count`; nothing is
    touched. `{paths, dry_run: false, confirm: true}` checks every path again and runs `git worktree remove <path>`
    (never `--force`, never `rm`) for the cleanable ones, then `git worktree prune`; → `{removed, skipped, freed_kb}`.
    `skipped[].why`: `gone` | `in_use` | `dirty` | `unpushed` | `keep` | `failed` (`note` = git's message). `paths`
    must be `path` values of the current list: anything else is a 400, a request before the first list a 409.
    Branches are never deleted, and nothing is cleaned up without a request.
- Sessions in a workspace: `POST /api/v2/runs/<id>/new-session` `{text}` — fresh agent session in the same worktree;
  run carries `sessions: [{session_id, started_at, turns}]`.
- Multi-repo: `dispatch.start(..., repos=[...])` makes one worktree per repo under
  `~/.local/share/agent-hub/workspaces/<slug>/<repo>`; the first is cwd, the others go in `--add-dir`.
- Executors (agent_hub/executors.py): claude, codex, gemini, opencode, amp, cursor-agent, copilot, qwen — command
  templates, detection (`installed: bool`), and how to resume. Profiles name an executor.
- Settings `GET/PATCH /api/v2/settings` `{profiles: {name: {label, executor, model, cap, extra_args: [allow-listed,
  file-only], mcp_config? (file-only)}}, default_profile, editor (file-only), terminal_app (file-only), switches:
  {...}}`. extra_args allow-list: no permission-skipping flag anywhere, no bare `Bash` / `Bash(*)` in --allowedTools,
  --add-dir only an existing directory inside the run's repos / worktrees / workspaces dir (never / or $HOME), values
  never start with `-`; positional prompts follow `--`. (switches are shown and changed only by the
  user's click in the settings page; defaults stay false).
- `GET /api/v2/agents/<executor>/slash-commands` → names + descriptions (claude: user / project commands and skills;
  codex: prompts dir).

## J · Web (web/**)
List view (`#/list`, sortable, grouped by column or requirement), priority + tag chips and filters (URL), sub-issues
and relations in the panel and on cards, changes view (`#/i/<id>/changes/<wid>`: file tree, unified / split toggle,
line selection → comment, send review), git header in the panel (status, ahead / behind, rebase, push, create / update
PR, PR comments; merge shown disabled with the rule's reason), processes and dev-server preview tabs (iframe with
desktop / tablet / phone widths), settings page (`#/settings`: agents, repos and scripts, tags, editor, switches),
approvals (card banner + panel allow / deny / always allow), image paste / attach in new-task and message boxes,
worktrees page (`#/worktrees`: sizes, cleanup), keyboard chords (G…, W…, X…, T…) with a `?` help overlay, ⌘K with
workspace and git actions. Same design tokens and components as design/board-v2.html.

## K · Chat in the dashboard (agent_hub/chat.py)
Question: could CLIProxyAPI power vibe-kanban's right-side chat against local Claude Code / Codex with local
storage, or whether the dashboard can chat directly. Decision: drive the official CLIs directly, no proxy.
- Why not CLIProxyAPI: it turns subscription logins (Claude Code / Codex OAuth) into a generic model API — a plain
  model chat without the agent's tools, worktree or session, it holds the OAuth tokens in a third-party process, and
  serving a subscription through another app is a terms question the user would have to own. The direct route keeps
  every session in the CLIs' own local stores (`~/.claude/projects/…/<id>.jsonl`, `~/.codex/sessions/…`), so they
  also open in `claude --resume` / Codex.
- Claude: one long-lived process per open chat, `claude -p --input-format stream-json --output-format stream-json
  --verbose --include-partial-messages --model <m> --permission-mode <mode> [--session-id <new> | --resume <id>
  [--fork-session]] [--add-dir …] [--permission-prompt-tool mcp__agent_hub__approve --mcp-config …]`, cwd = chosen
  repo / worktree. User turns are written to stdin as stream-json user messages; output events are fanned out to
  browsers over SSE. The process is closed after `chat.idle_close_s` (default 600) without a turn and reopened with
  `--resume` on the next message.
- Codex: per turn `codex exec --json -C <dir> -m <m> -s <sandbox> -` then `codex exec resume <id> --json -` for
  follow-ups (app-server later).
- Continue an existing Desktop / CLI conversation in the dashboard: `--resume <cliSessionId> --fork-session` (a
  copy; the Desktop session is never written to).
- Routes: `POST /api/v2/chats` `{executor: "claude"|"codex", profile?, dir | wid | repo, resume_session?, fork?: true,
  permission_mode?, issue_id?}` → `{ok, chat}`; `GET /api/v2/chats` (index); `GET /api/v2/chats/<id>` (`{chat,
  messages}` read back from the CLI's own session file); `POST /api/v2/chats/<id>/messages` `{text, images?: [path]}`;
  `POST /api/v2/chats/<id>/interrupt`; `POST /api/v2/chats/<id>/close`; `GET /api/v2/chats/<id>/stream` (SSE:
  `delta` text chunks, `tool` {name, input_summary}, `tool_result` {summary}, `result` {cost_usd, duration}, `state`,
  `error`). A chat bound to an issue shows as a workspace (source `hub-chat`) on that issue.
- Budget: optional. A chat with a budget carries `--max-budget-usd` (what is left) per process; an empty budget
  falls back to `dispatch.budget_usd`, and with none configured (the default) the chat has no cap and its header
  shows "no cap". Cost so far is shown in the chat header.
- UI: the chat pane uses the approved design system (design/board-v2.html
  tokens and components), not vibe-kanban's look. A "Chat column" screen is added to the draft first, shown on the progress
  page, then built exactly to it.
- Web (J): a right-hand chat pane in the place of vibe-kanban's conversation panel — opens from the panel ("Chat on the board" on any
  workspace, "New conversation" on an issue) or from ⌘K; streaming text, collapsible tool calls, approvals inline, image paste,
  stop button, cost. The model / permission / budget choices show only for a new conversation.
- Hub chats stream as the CLI writes: Claude chats run with `--include-partial-messages`, so `delta` events arrive
  while the answer is being written (not only at the end of the turn); Codex reports whole items.

### Live conversations (agent_hub/conversation.py, server/routes_conversation.py)

The Chat tab of a workspace that is not a hub chat follows that workspace's own conversation live, read and written as
one conversation:

- `GET /api/v2/workspaces/<wid>/conversation` → `{conversation: {wid, source, kind: run|claude|codex, available,
  send: run|resume|fork, live, state: running|idle, title, issue_id, session_id, executor, model, run?}}`; `run` =
  `{id, state, started_at, cost_usd, budget_usd, needs, turn, pending, permission_mode, error}` for a dispatched run.
- `GET /api/v2/workspaces/<wid>/conversation/stream` (SSE) tails the file that holds the conversation: a run's
  `<data>/runs/<id>/stream.jsonl`, a Claude Code transcript (`~/.claude/projects/…/<session>.jsonl`; Desktop: the
  CLI session behind it) or a Codex rollout. Events: the chat events (`delta` {text, new: true} per assistant
  message, `tool`, `tool_result`, `result`, `error`) plus `user` {text} and `note` {text} (hub lines: dispatched,
  setup, a queued message). `state` (no id) whenever the run's state, cost, needs or queue changes (a session's state
  follows the board, every 5 s), with `turn_at` = when the run's current turn started. Event ids are file positions
  (line end offset × 100 + index), so Last-Event-ID / `?last_id=` resumes; a file over 8 MB replays its last 8 MB.
- Sending (`send`):
  - `run` (a dispatched run): `POST /api/v2/runs/<id>/message`. While the run works the message is queued on the run
    (`run.pending`, a `note` line in its stream) and sent as its next turn when this one ends (`--resume` of the same
    session, `codex exec resume`); a finished run continues the same session at once; stopping a run drops its queue.
    New session = `POST /api/v2/runs/<id>/new-session` (a fresh session in the same worktree, same run).
  - `resume` (a Claude Code CLI or Codex session that is not running): `POST /api/v2/chats {resume_session, fork:
    false}` makes a hub chat that writes that very session (`--resume <id>` without `--fork-session`; `codex exec
    resume <id>`); the cost of the first turn is unknown (the CLI's total includes what the session spent before).
    Asking again returns the same hub chat. Refused (409) for a dispatched run's session or a session still running.
  - `fork` (Claude Desktop, or a session still running elsewhere): a copy, as before (`fork: true`).

## L · Choosable UI
Two front-end looks, same pages, same data, same behaviour; the user picks which one is deployed.
- `ui.skin` in config: `"board-v2"` (the approved board-v2 design, design/board-v2.html) or `"material3"`
  (Google Material Design 3 via the vendored Material Web 2.5.0 components in web/vendor/material-web/).
- How it is chosen: `bin/hub install --skin material3|board-v2` writes it to `<data>/config.json`; the settings page
  switches it by the user's click; `?skin=…` in the URL previews the other look without saving. `GET /api/v2/board`
  → `capabilities.ui = {skin, skins: ["board-v2","material3"]}`; the server also stamps `data-skin` on `<html>` in
  index.html so the first paint uses the right look.
- Front end: one render layer, `web/js/ui/` exposes `button`, `iconButton`, `chip`, `textField`, `select`, `dialog`,
  `menu`, `tabs`, `switch`, `progress`, `fab`, `navRail` helpers; `board-v2` emits today's markup and classes,
  `material3` emits `md-*` elements (`md-filled-button`, `md-outlined-button`, `md-text-button`, `md-icon-button`,
  `md-filter-chip` / `md-assist-chip`, `md-outlined-text-field`, `md-outlined-select`, `md-dialog`, `md-menu`,
  `md-tabs`, `md-switch`, `md-linear-progress`, `md-fab`), loaded only when that skin is on. Layout containers
  (columns, cards, panel, chat pane) keep one markup with skin-specific CSS.
- material3 tokens: M3 colour roles (`--md-sys-color-*`) from a fixed seed (the logo green, #2DA44E), light and dark
  schemes, M3 type scale (Roboto / system font), shape (cards 12 px, dialogs 28 px, chips 8 px), elevation levels 0–3,
  state layers; the left rail becomes an M3 navigation rail, "New task" becomes an extended FAB, cards become M3
  outlined / elevated cards. A design draft `design/board-m3.html` (board, panel, chat pane, new-task dialog, settings)
  is made first and the build follows it.
- Both skins must pass the same checks: three widths, light and dark, no console errors, every action works.

## M · Agents report and declare their own work (agent_hub/hooks.py, collab.py, collab_views.py, agents_install.py)
A task should not sit in Unsorted because the board can only infer; each session keeps its own state
and placement through hooks, and agents can see every board and claim work.
- Store v6: `hook_beat(session PK, agent, event, state, needs, cwd, transcript, model, ts, first_ts, n, prompt_hash,
  prompt_excerpt, told)`, `agent_claim(session PK, agent, issue_id, project_id, text, state, claimed_at, updated_at,
  forced)`, `project.theme`. A session is its native id (Claude Code uuid, Desktop local_…, Codex thread id).
- Hook entry `bin/hub hook <claude|codex> <event>` (also through the forwarder `hub.py hook …`): stdin = the hook JSON;
  hard 2 s budget, always exit 0, stdout empty except `{"hookSpecificOutput": {"hookEventName", "additionalContext"}}`
  on SessionStart / UserPromptSubmit; errors to `<data>/hooks.log`. Sends `POST /api/v2/hooks` (header
  `X-Agent-Hub-Caller: hook`; reply `{ok, context, state}`); when no hub answers, appends to `<data>/hook-spool.jsonl`
  (cap 1 MB), ingested at the next board build. A prompt keeps only `prompt_hash` (sha256, 16 hex) and the first 200
  characters. Event → state: Claude SessionStart idle, UserPromptSubmit running, PostToolUse running, Stop idle,
  SubagentStop none, Notification `permission_prompt` / `elicitation_dialog` waiting (needs = message), SessionEnd
  done; Codex SessionStart idle, UserPromptSubmit running, PermissionRequest waiting ("Waiting for your approval: <tool>"),
  PostToolUse running, Stop idle, Interrupt idle, SessionEnd done. Verified 2026-12-20 from the installed binaries:
  Claude Code 2.1.336 builds hook inputs `{session_id, transcript_path, cwd, prompt_id?, permission_mode,
  hook_event_name, …}` (SessionStart `source, agent_type, model`; UserPromptSubmit `prompt`; Stop
  `stop_hook_active, last_assistant_message`; SubagentStop `agent_id, agent_transcript_path, agent_type`;
  Notification `message, title, notification_type` ∈ permission_prompt / idle_prompt / auth_success /
  elicitation_dialog; SessionEnd `reason`); Codex CLI 0.179.0 embeds `*.command.input` JSON schemas (events
  SessionStart, UserPromptSubmit, PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact, Stop,
  SubagentStart, SubagentStop, Interrupt, SessionEnd; all carry `session_id, cwd, transcript_path (nullable)`, most
  `model, permission_mode, turn_id`) and `*.command.output` schemas where SessionStart / UserPromptSubmit accept
  `hookSpecificOutput.additionalContext`; hooks are read from `$CODEX_HOME/hooks.json` (feature `hooks`, stable).
- Board: a beat younger than 10 min (`collab.LIVE_S`) sets the session's state, needs and model over inference
  (`workspace.state_source: "hook"`); SessionEnd (done) holds until the transcript is newer. A self-reported state
  (`hub status --state`, MCP set_status) counts the same way (`"agent"`); the newer of the two wins. Otherwise
  `"record"` (Claude Desktop's own record) or `"inferred"`. `issue.state_source` = best of its live sessions.
- Claims (`hub claim`, MCP claim_task / link_requirement): `issue` = `HUB-1` (current or older number) or an issue
  id; `requirement` = id, key or exact title (the task's space first); `new_requirement` = title (an existing one with
  the same title is reused; else a pinned requirement "created by an agent"); `theme` = broad theme stored on the requirement
  (`project.theme`, board and MCP). Board: after grouping, a claimed session moves into its claimed task, a claimed
  requirement becomes its task's requirement (`membership {source: "agent", evidence: "Declared by the agent…", locked:
  false}`); the user's manual locks and moves win. A requirement takes the space of its tasks, so one created by a
  claim lands in the claiming task's space. `issue.claims: [Claim]` (session, agent, issue_key, requirement, theme,
  text, state, updated_at, live, stale). A second live session claiming a held task gets 409 / exit 3 naming the
  holder; `force` takes it over (the previous holder's task claim is cleared). Live = fresh beat not SessionEnd, fresh
  self-reported state not done, or running / waiting at the last build.
- Routes: `POST /api/v2/hooks`, `GET /api/v2/claims`, `POST /api/v2/claims {session, issue? | requirement? |
  new_requirement?, theme?, agent?, force?}`, `POST /api/v2/claims/status {session, text?, state?}`, `POST
  /api/v2/claims/release {session}`; writes need `X-Agent-Hub-Caller` mcp / cli / hook (a marker, not security).
  CLI: `hub claim`, `hub status`, `hub release --session`, `hub claims` write the store directly (no hub needed);
  `--session` defaults to CLAUDE_CODE_HOST_SESSION_ID (local_…), CLAUDE_CODE_SESSION_ID, CODEX_THREAD_ID.
- Context for the agent: on SessionStart / UserPromptSubmit, when the board knows the session (cached board, or a
  rebuild waited for ≤ 1 s), the reply carries ≤ 5 lines: its task ID and space, that it has no requirement
  yet, the space's requirements, and to call `link_requirement` (or `hub claim`) and `set_status` at the end of each
  turn. Said once per state (`hook_beat.told`); when the requirement later changes, the next prompt is told the new
  one; a task filed from the start gets nothing.
- MCP (`bin/hub mcp`, same server as § H): `board_overview` (columns, spaces with counts per column and requirement
  counts, waiting_for_user, running_sessions with agent / model / state_source), `list_tasks {space?, column?,
  requirement?, text?, limit?}` (id HUB-1, title, column, agents, requirement, updated), `get_task {task}` (sessions
  with PRs / CI and the last progress steps, docs, claims), `whoami {session?}`, `claim_task {task, force?,
  session?}`, `release_task {session?}`, `set_status {text, state?, session?}`, `link_requirement {requirement? |
  new_requirement?, theme?, session?}`, `list_unclaimed {space?, limit?}` (To do without a live claim or session; a
  suggestion only — nothing is dispatched, `auto_pick` stays off). Reads use `GET /api/v2/board`, or a board built
  in-process when no hub answers; claim writes fall back to the store with the same rules.
- Installer `hub agents install|uninstall [--claude] [--codex] [--dry-run] [--hub PATH] [--python PATH]`: Claude Code
  `~/.claude/settings.json` hooks (SessionStart and UserPromptSubmit synchronous, the rest `async`), timeout 5, command
  `"<python3>" "<hub>" hook claude <Event> 2>/dev/null || true`, plus `claude mcp add -s user agent-hub -- <python3>
  <hub> mcp`; Codex `$CODEX_HOME/hooks.json` (same command with `codex`) and `[mcp_servers.agent-hub]` in
  `config.toml` (`notify` untouched). Other entries are kept as they are; files are backed up to
  `<file>.agent-hub-backup-<time>`; install twice changes nothing; uninstall removes only our entries. `hub agents
  check` lists configured hooks / MCP per agent and when each agent's hooks last reached the hub.
- Title, category, priority and tags by the agent (design H1): MCP `set_meta {title?, category?, priority?, tags?, task?,
  session?}`, CLI `hub meta [--session ID | --task HUB-1] [--title T] [--category C] [--priority P] [--tags "a,b"]`,
  HTTP `POST /api/v2/claims/meta {session, task?, title?, category?, priority?, tags?}` (caller-gated like the claim routes) -> `{meta: {issue_id, issue_key, set, kept, title,
  category, priority, tags, note?}}`. Untitled tasks: `POST /api/v2/issues` accepts an empty title; the task shows
  Untitled until the agent that takes it (claim, `list_unclaimed` pick, or a dispatched run) names it — the claim reply's
  `note`, the runner prompt and the hook note ask for `set_meta title` first. The agent may rename a title it set; a
  title the user typed (`issue.title_by = 'user'`, or any older manual title) is never replaced.
- Requirement names are written by an agent, not copied from a conversation: a requirement the board groups from a
  spawn tree starts with no name (`project.title` '', shown Untitled requirement; its evidence names the root conversation).
  The agent working in it names it with `set_meta requirement_title` (CLI `hub meta --requirement-title`, HTTP
  `claims/meta {requirement_title}`); the hook note, the Stop nudge and the claim reply ask for it while it is missing.
  `link_requirement new_requirement=…` already names new ones. A name the user set (`project.title_by = 'user'`, or
  any older manual title) is never replaced. Ticket requirements keep their ticket key and title. A requirement an
  older build already titled keeps that title until someone names it (the snapshot never blanks a stored title). The task is `task` when given, else the session's claimed task, else the task it sat in
  at the last build. Categories: pm / design / data / backend / frontend / qa / ops / docs / research / bug /
  refactor / security / misc (labels PM, Design, Data, Backend, Frontend, QA, Ops, Docs, Research, Bug fix, Refactor, Security, Misc; agent_hub/categories.py).
  Tags are names: an existing tag is reused (case-insensitive), a new one is created; at most 6. A field the user set
  by hand (`issue.category_by` / `priority_by` / `tags_by` = user) is kept and listed in `kept`.
- What is still missing (agent_hub.hierarchy.missing): requirement (no requirement), category (none chosen by the
  user or the agent — a derived one does not count), priority, tags. The SessionStart / UserPromptSubmit note adds one
  line asking for the missing category / priority / tags with the space's most used tags; `told` remembers what was
  asked (`has:<issue>:<project>|m:category,tags`), so filling a field in says nothing new and only a new gap is asked.
- Stop nudge (Claude Code only): once per session (`#stop` in `told`), when the task still lacks any of requirement /
  category / priority / tags, the Stop hook answers `{"decision":"block","reason"}` with one short message
  naming exactly those (link_requirement / set_meta, or `hub claim` / `hub meta`), ending "When done, your last message is still your
  answer to the user (repeat it as it was); do not mention these steps.". `stop_hook_active` prevents a loop. Codex gets the note only: its Stop output schema
  (Codex CLI 0.179.0, `stop.command.output`) does accept `decision: "block"` + `reason` and its input carries
  `stop_hook_active`, but this round keeps Codex on the note as briefed (see docs/design-h1.md, open question).

## N · Today and the PRs page (agent_hub/today.py, server/routes_today.py)
- `GET /api/v2/today[?since=<epoch seconds>][&space=<KEY>]` -> `{now, seen_at, since, counts: {needs, running, done,
  stuck, spend_usd}, needs: [...], done: [...], running: [...], spend: {total_usd, by: [{vendor, label, usd}]}}`,
  built from the board the server already has (shared/types.ts `Today`).
  - `needs` (current, not cut by `since`), in this order: `approval` (a pending tool approval: `tool`, `summary`) and
    `dispatch` (a pending run request: `profile`), `question` (a session waits on the user: `text`), `ci_failed` (an
    OPEN PR with failed checks: `pr`, `fail`, `failed` names), `stuck` (`minutes`). `counts.needs` leaves the stuck
    rows out; they are `counts.stuck`.
  - `done`, newest first, one row per task, only what happened after `since`: `merged` (a PR went OPEN -> MERGED),
    `done` (the task moved to Done and is still there), `review` (it entered In review and is still there, with the
    PR it waits on). A conversation turn ending is none of these. A task with a merge shows the merge only. The
    board build keeps the log (config_kv `today.log`, 7 days, 300 entries; `today.columns` is the last build's
    columns); a task or workspace seen for the first time logs nothing.
  - `running`: tasks in In progress with a running session that are not stuck: `vendor` / `model` of that session,
    `progress` ("60" or "3/5", the agent's own), `status` (the agent's latest status line, else the last step),
    `last_at`.
  - `spend`: the Spend page's local day (§ P): `total_usd`, a line per agent (`by`), 24 `hours`, `estimated`, and
    `scanning` while the transcripts have not been read through once. The request starts the same background scan as
    `/api/v2/spend` (at most one a minute), and waits for it as that one does.
  - `since` defaults to the stored `seen_at`; never marked = the last 24 hours. `space` keeps one project's tasks
    (spend stays the whole hub's). 400 for a `since` that is not a time.
- `POST /api/v2/today/seen` -> `{ok, seen_at}`: "Mark all as seen". `seen_at` (config_kv `today.seen_at`, one value:
  the hub has one user) becomes now and every notification counts as read. Reading the page never moves it.
- Maybe stuck (board): an issue in `running` with a session in state running whose workspaces all had no activity
  (`last_at`: transcript change, hook beat, run log) for `board.stuck_minutes` (config, a number of minutes, default
  30) carries `stuck: true` and `stuck_min`. Derived on every build, never stored; other issues carry neither key.
  It does not change the column and is not part of "Needs me".
- PRs page (board): `merged_prs` lists the PRs merged in the last 7 days, newest first, shaped like `prs` (with
  `issue_id`, `owner`) plus `merged_at`; a merged PR gh never read (the hub never saw it open) is left out, since
  its merge time is unknown. A PR read by gh also carries `additions` / `deletions`, and its
  `ci` names the failed checks (`failed`, at most 5) with the first one's page (`log_url`). `owner.vendor` is the
  owner session's vendor. The board never merges: the page's "Merge…" opens the PR on GitHub.

## O · Setup check (agent_hub/setup_check.py, server/routes_setup.py; page `/setup`)
`hub agents check` and `hub doctor` as a page. Nothing is installed without a click; uninstall stays CLI-only.
- `GET /api/v2/setup[?fresh=1]` → `SetupStatus` `{checked_at, now, counts: {ok, attention, missing}, hooks_installed,
  groups: [{id, label, vendor, rows: [SetupRow]}]}`. Groups and rows, in this order: `claude` (claude.hooks,
  claude.mcp, claude.runs), `codex` (codex.hooks, codex.mcp, codex.runs), `antigravity` (antigravity.hooks,
  antigravity.mcp, gemini.cli: the Gemini CLI's hooks, MCP server and CLI in one row), `hub` (hub.data, hub.proxy,
  hub.github). A row is `{id, kind, state: ok | attention | missing, reason?, action?: install | test | how}` plus
  the facts of its kind (the page words the row from them): hooks `events, file`; mcp `name, tools?, pre_approved?,
  shared?`; runs `binary, version?, tested_at?, test_ok?, note?, executor`; gemini `events?, mcp?, version?,
  tested_at?`; data `path, db_version, size_bytes`; proxy `ports: [first, last]`; github `cli, signed_in,
  refreshed_at?`.
- Reasons: `not_installed` (Install), `partial` (some of our events or the MCP server are missing: Install again),
  `no_app` (the app has no settings on this machine: nothing to install into), `trust` (Codex has not been told to
  trust our hooks), `hooks_off` (`[features] hooks = false`), `restart` (the Antigravity plugin is installed and no
  hook has arrived since), `migrated` (the settings migration's `claude-agent-hub` group is still there),
  `not_configured`, `not_found` (no CLI / no gh), `test_failed` (the last executor check failed; `note` says why),
  `bad_settings`, `no_data`, `not_running` (live proxy), `sign_in` (gh).
- Codex trust is read from `config.toml`: one `[hooks.state."<hooks.json>:<event>:<group>:<hook>"]` table per trusted
  hook (Codex 0.177–0.179). Our hooks are trusted when each has one, or when a Codex hook reached the hub after
  hooks.json was written. The hash inside is not checked.
- Cost: the file checks run on every request; CLI versions (`--version`, cached per binary file), `gh auth status`
  and the proxy's process are cached for 30 s. `fresh=1` ("Check again") reads them again.
- `hooks_installed: false` (no agent has our hooks) makes the board show a one-line banner that links to `/setup`.
- `POST /api/v2/setup/install {agent: claude | codex | antigravity | gemini, dry_run?: true}` → `{ok, agent, dry_run,
  files: [{path, change: create | update | none, backup}], commands: [..], notes: [..], done?: [..], failed?: [..]}`. With
  `dry_run` true (the default) it is the installer's dry run and writes nothing: the page lists `files` in a confirm
  dialog. `dry_run: false` runs the same installer as `hub agents install --<agent>` (a backup
  `<file>.agent-hub-backup-<time>` before every changed file) and returns its lines in `done`; `failed` repeats the
  lines of steps that did not work (the `claude mcp add` command), and the page shows the first one.
- "Test" is the existing `POST /api/v2/executors/<name>/check` (§ I).

## P · Usage (agent_hub/spend.py, server/routes_spend.py; page `/usage`)
Read only: no limits and no alerts (the budget cap stays in dispatch).
- `GET /api/v2/spend?range=today|7d|30d` (default 7d; anything else is a 400) → `SpendReport` `{range, days, from,
  to, totals: {cost, daily_average, tokens, estimated, top_task: {id, key, title, cost, estimated} | null},
  by_day: [{day, cost, tokens, vendors: {claude, openai, gemini}}], by_requirement: [{id | null, title, key, tasks,
  tokens, cost, estimated}], by_tier: [{tier, label, vendor, conversations, tokens, cost, estimated}],
  not_counted: [{source, label, reason: no_price | no_usage, count, tokens}], scanning, updating, scanned_at}`. Days are local
  calendar days, oldest first, every day of the range present. `by_requirement` ends with `id: null` (Unsorted). The
  requirement page reads its own row of it (`range=7d`); a requirement without a row cost nothing in the range.
- Source: the token usage the agents' own transcripts hold (numbers and model names only): Claude Code
  `message.usage` per assistant line (a response counts once, by message id and request id, also across a resumed
  or forked session's file), Codex `token_count` events (`last_token_usage` whenever the running total moved),
  Antigravity `PLANNER_RESPONSE` token fields. Tokens = input + output + cache read + cache write.
- The transcripts are not rescanned per request: `spend_scan` keeps a byte offset per file, `spend_day` the counts
  per (conversation, local day, model), `spend_hour` the counts per (local day, hour, model) for the last 35 days,
  `spend_seen` the Claude responses already counted. `agent_hub.spend.today(cfg, store)` (for the Today page, no
  route of its own) reads them: `{day, cost, tokens, estimated, vendors: {claude, openai, gemini}, hours: [24 costs],
  hour_tokens: [24], scanning}`; it starts no scan, and its hours add up to `cost`. A background pass runs at
  most once a minute when the page asks; `scanning: true` only while the first pass of a data dir is still running.
  When the last pass is older than 150 s (nobody looked for a while) the request waits up to 2 s for the new one;
  `updating: true` = it is not through yet and the figures are still the old ones: ask again in a moment.
- `by_day[].models`, `by_model` (input / output / cache read / cache write, conversations, a colour `slot` that is the same
  for every range), `by_session` (the 100 most expensive conversations; `sessions` counts all). A model's reasoning
  effort suffix is dropped. `GET /api/v2/spend?day=YYYY-MM-DD` is one local day by hour and model (`kept: false` when the
  hourly counts are gone, after 35 days).
- Plan quota (`plan` next to every `cost`, and `quota[]`; agent_hub/quota.py): the weekly percentage the tools leave on
  disk (Codex rollout `rate_limits`, Claude Desktop's `plan-usage-history.json`, the tier in `~/.claude.json`) against the
  list-price cost of the same hours gives a rate per week; priced with config `pricing.plans.usd` (what the tier costs a
  month). Null / 0 for a vendor without readings.
- Cost: config `pricing.models` (config/defaults.json; USD per million tokens `input`, `output`, `cache_read`,
  `cache_write`, `cache_write_1h`; the longest key a model id starts with wins). Every figure priced from the table
  has `estimated: true` (the page shows "est."). A hub run or a board chat whose CLI reported its cost
  (stream-json `total_cost_usd`) uses that figure for its conversation, spread over its days by estimated share,
  and is not an estimate.
- `not_counted`: a model without a price (`no_price`, with its tokens) and a source whose conversations hold no
  usage the hub reads (`no_usage`: Gemini CLI sessions). They are listed, never added as $0.

## Q · Timeline (agent_hub/timeline.py, server/routes_events.py; page `/timeline`)
- `GET /api/v2/events[?kinds=merged,ci_red][&space=<KEY>][&project=<id>][&issue=<id>][&before=<next>][&limit=100]` →
  `{events: [TimelineEvent], next}`: the events of the board's tasks, newest first, read only. `next` goes back in as
  `before` for the older page, null when there is none; `limit` is 1..500 (default 100); an unknown kind, a bad
  `before` or a `limit` that is not a number is a 400. The board payload keeps carrying only the 50 newest bell events.
- Kinds: `merged`, `ci_red`, `needs_attention`, `review` (moved to In review), `done` — the page's "Important" — and
  `turn_done`, `progress`, `start`, `run_done`, `run_failed`, `pr_ready`, `major`, `ai_filed`.
- `TimelineEvent`: `{id, ts, kind, issue_id, text}` plus what the event is about, when known: `pr {url, repo, number,
  title}`, `ci {fail, pass, failed: [names]}` (the checks when they failed), `wants {kind: approval | dispatch, tool,
  summary}`, `by` + `claimed` (start: the agent that claimed the task, or the hub run's profile), `progress` ("72" or
  "3/5"), `detail` (what the agent asked or reported, or the error).
- Where they come from: the `event` table. The board build's snapshot diff, dispatch and approvals write most kinds as
  before. After it, `timeline.record` adds, each once (`dedupe`): `merged` from the board's `merged_prs` at GitHub's
  merge time (also a merge the hub was off for), `review` / `done` from `today.log` (§ N), `start` and `progress` from
  the agents' claims (§ M) at the claim's and the report's time. So the first build after an update fills in what those
  sources still hold: 7 days of merges, up to 300 moves, each conversation's claim and its latest report. A hub run's start is stored as `major` (key `run|<id>|1|start`) and read back as `start`. These
  five kinds are not in the board payload, the bell or the 24-hour count.
- Store v13: `event.data` (JSON). Events stored before it have no failed checks and no "what it waits for"; their PR,
  approval and run request are found by their `dedupe` key.

## R · Split into tasks (agent_hub/plans.py, server/routes_plans.py; on the requirement page)

One read-only agent call reads the code and answers with 1 to 12 tasks; the user edits them and agrees once; then the hub
works them off in order. Table `plan`, one row per plan, its tasks as JSON; `rev` makes each write a compare-and-set.

- `GET /api/v2/projects/<pid>/plan` → `{plan | null}`: the newest plan that was not dropped. `state`: `splitting`, `failed`
  (`error`), `ready` (waits for the user), `running`, `paused`, `done`, `saved`. Each task carries `status` (`waiting`,
  `queued`, `running`, `merge`: its PR waits for the user, `done`, `skipped`, `stopped`, `asks`), `text`, `pr`, `cost_usd`.
- `POST /api/v2/projects/<pid>/plan` `{goal, repos, profile}` starts the split. Claude runs with the tools Read, Grep and Glob
  only and a cap of $1; Codex with `-s read-only` (it has no spending cap). Other executors are refused. The prompt carries
  the requirement's documents (PRD first, 12,000 characters) and the tasks it already has.
- `PATCH /api/v2/plans/<id>` `{tasks?, par?, start_when?, rework?}` while `ready`. Refused: a circle, an unknown repo or agent,
  no title, no budget. `par` is at most `dispatch.caps.global`.
- `POST …/start` creates the tasks (with `blocked_by` relations) and sends the first ones; `…/save` only creates them;
  `…/drop` throws the plan away or cancels the split; `…/pause` `{on, stop?}`: nothing new starts, with `stop` the agents at
  work stop too and go on when the pause ends.
- `POST …/tasks/<tid>/resume` `{add_usd?}`: a stopped task goes on in its own conversation, or its PR is tried again;
  `…/skip`: the tasks behind it no longer wait for it.

The background loop (every 20 s) does the rest: a run that ended with commits is pushed and gets a draft PR from the hub
itself (the agent is told not to), one without commits is finished, and a task starts once everything in its `deps` is
settled. `start_when: "merged"` counts a task as settled when its PR is merged, so every branch starts from the default
branch; `"done"` goes on at once and cuts the next branch from the finished one in the same repo. The PR's base is always the
default branch. Nothing is merged by the hub.

## Where wave-3 routes live
Each track adds `agent_hub/server/routes_<track>.py` exposing `READ`, `WRITE` (POST / PATCH / DELETE) and, for SSE,
`STREAM` lists (see agent_hub/server/plugins.py). app.py and writes.py are not edited by feature tracks.
