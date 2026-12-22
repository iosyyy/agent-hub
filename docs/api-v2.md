# API v2 contract (phase 1)

The contract between the server (A), discovery + store + grouping (B) and the web front end (C). All user-visible
strings follow the interface language (config `ui.lang`, English by default).

## Ports
- `127.0.0.1:18800` app: the board UI (`/`, `/web/*`), JSON API (`/api/*`). Host must be `127.0.0.1:18800` or
  `localhost:18800`, else 403. No CORS headers. Write endpoints (phase 2) also require `Origin` to match and the header
  `X-Agent-Hub: 1`.
- `127.0.0.1:18801` content (read-only): progress pages `/p/<id>/...` and docs `/d/<id>/...`. Host must be
  `127.0.0.1:18801` or `localhost:18801`, else 403. No API here. The board embeds these in iframes.
- `18810-18889` live proxy ports (unchanged, `src/live-proxy.cjs`).
- `18900` dev instance (`AGENT_HUB_PORT=18900 AGENT_HUB_CONTENT_PORT=18901 AGENT_HUB_DATA=<copy dir>`).

Legacy endpoints stay until the old page is removed: `GET /api/state` (current shape) and `/p/<id>/` on 18800
(redirect 302 to 18801 once the new UI ships).

## GET /api/v2/board
```json
{
  "now": 1797607200.0,
  "version": "0.2.0.dev0",
  "health": [{"source": "desktop", "ok": true, "count": 37, "note": "Desktop 37  conversations"},
             {"source": "codex", "ok": false, "count": 4, "note": "Codex session format changed; skipped 2 files"},
             {"source": "github", "ok": true, "count": 6, "note": "PR state from 1 min ago"}],
  "agents": [{"profile": "opus", "label": "Opus 5.5", "running": 1, "cap": 1},
             {"profile": "sonnet", "label": "Sonnet 5.5", "running": 0, "cap": 1},
             {"profile": "codex", "label": "Codex gpt-6.3", "running": 0, "cap": 1}],
  "projects": [{"id": "p_ACME-1949", "key": "ACME-1949", "title": "V3 release", "color": "#9f8fef",
                "source": "auto:ticket", "evidence": "ticket ACME-1949", "pinned": false, "issue_count": 6,
                "repos": ["backend", "h5", "data"], "last_at": 1797607000.0, "archived": false}],
  "issues": [{
    "id": "i_local_0f0f0f0f", "key": "ACME-1949", "title": "Why h5 PR #3123 cannot merge",
    "type": "task",                       "_type": "story | task | bug",
    "project_id": "p_ACME-1949",          "_project_id": "null = Unsorted",
    "repo": "h5",
    "column": "attention",                "_column": "todo | attention | running | review | done",
    "column_source": "derived",           "_column_source": "derived | manual",
    "needs": "Put #3123 back into the merge queue",
    "ci_red": false,
    "last_step": "re-add #3123 to the merge queue",
    "context": {"used": 76000, "window": 200000},
    "membership": {"source": "ticket", "evidence": "title contains ACME-1949", "locked": false},
    "state_guessed": false,
    "workspaces": [{
      "id": "w_local_0f0f0f0f", "source": "desktop", "native_id": "local_0f0f0f0f-…", "model": "Sonnet 5.5",
      "state": "waiting", "live": false, "branch": "fix/3123-corepack", "worktree": "",
      "open_url": "claude://claude.ai/epitaxy/local_0f0f0f0f-…",
      "progress": {"id": "be-release", "title": "Backend · merge and release", "url": "http://127.0.0.1:18801/p/be-release/",
                   "counts": {"PASS": 3, "FAIL": 0, "RUNNING": 0, "DONE": 2, "PENDING": 1}, "total": 6,
                   "recent": [{"ts": "…", "step": "3-hour price check", "status": "PENDING", "text": "…", "major": false}],
                   "idle_h": 11.3, "stale_prs": [{"label": "backend#3078", "url": "…", "state": "MERGED"}]},
      "prs": [{"url": "https://github.com/acme/acme-h5/pull/3123", "repo": "acme/acme-h5",
               "number": 3123, "title": "…", "state": "MERGED", "draft": false, "ci": {"pass": 7}, "review": "",
               "merge_state": "", "branch": "…", "updated_at": "…"}],
      "report": "fix 1db9f3b on #3123; re-queue to test past corepack",
      "last_at": 1797556694.5
    }],
    "docs": [{"id": "d_3", "title": "Catalog card on two lines at narrow width", "kind": "design", "url": "http://127.0.0.1:18801/d/d_3/"}],
    "archived": false,
    "last_at": 1797556694.5
  }],
  "prs": [ "... every OPEN PR of any workspace, same shape as workspaces[].prs[] plus \"issue_id\" and \"owner\": {\"title\",\"model\",\"native_id\"}" ],
  "events": [{"id": 991, "ts": 1797607100.0, "kind": "major", "ref": "issue:i_…", "text": "Breakthrough · multi-currency tests all pass",
              "major": true, "seen": false}],
  "inbox_suggestions": [{"issue_id": "i_…", "project_id": "p_…", "evidence": "same branch feat/orders-count"}]
}
```

### Derived rules (track B owns them, track C only displays)
- Column: `attention` if any workspace waits on the user or CI is red; else `running` if any workspace runs; else
  `review` if an OPEN PR exists; else `todo` if the issue has no workspace yet (created by hand, phase 2); else `done`.
  A manual column (`column_source: manual`) is kept until the user releases it.
- Grouping order: manual lock > ticket (prefix whitelist from config) > spawn tree root > same PR / branch > inbox.
- Auto project creation: a whitelisted ticket, or a spawn tree whose child carries a different ticket or that has
  ≥2 children. A lone session becomes an issue only.
- `state_guessed: true` for CLI and Codex workspaces (no explicit waiting signal). UI shows "inferred".

## GET /api/v2/search?q=… (phase 1: titles, keys, branches, PR titles; phase 2 adds transcript text)
`{"results": [{"kind": "issue|project|pr|doc|action", "id": "...", "title": "...", "sub": "...", "hit": "..."}]}`

## CLI (all existing `hub.py` commands keep working through `bin/hub` and the shim)
`ensure | serve | register | owner | keep | archive | release | unarchive | unregister | live | check`, plus new
`version`, `install`, `doctor` (prints source health).

---

# Phase 2 additions (2026-12-19) — writes, dispatch, docs, search

Goal: the board is usable as a workspace — create a task, send it to an agent, steer it, move it, archive it,
find it, attach a design or report page to it. Decided in the 2026-12-18 meeting; defaults in config/defaults.json.

## Write rules (app port only, never 18801)
- Every write is `POST` or `PATCH` with a JSON body, header `X-Agent-Hub: 1`, and, when the browser sends one,
  `Origin` equal to `http://127.0.0.1:<app port>` or `http://localhost:<app port>`. Otherwise 403.
- Reply `{"ok": true, ...}`; errors `{"ok": false, "error": "<message for people>"}` with 400 / 404 / 409 / 501.
- Manual state always wins over discovery and is kept until released (`null` releases).

## Endpoints (track D wires all routes; dispatch routes call track E's `agent_hub.dispatch`)
| Method + path | Body | Effect |
|---|---|---|
| `POST /api/v2/issues` | `{title, body?, project_id?, repo?, then: "todo"|"dispatch", profile?, budget_usd?, permission_mode?}` | Creates a hand-made issue (`created_by: "user"`, column `todo`). `title` may be empty: the task shows Untitled until its agent names it (api-v3 § M `set_meta title`). `then: "dispatch"` also starts a run. Reply `{ok, issue_id, run?}` |
| `PATCH /api/v2/issues/<id>` | any of `{title, body, column: <col>|null, archived: bool|null, project_id: <id>|null|"inbox"}` | Manual column / archive / title; `project_id` locks every member session of the issue to that project (`"inbox"` = back to Unsorted, `null` = release the locks) |
| `POST /api/v2/sessions/move` | `{session: "<source>:<native_id>", target: "issue:<id>"|"project:<id>"|"inbox"|null}` | Moves one conversation (store.lock_membership / release_membership) |
| `POST /api/v2/projects` | `{title, key?}` | Creates a hand-made requirement (pinned by default). Reply `{ok, project_id}` |
| `PATCH /api/v2/projects/<id>` | `{title?, pinned?, archived?}` | |
| `POST /api/v2/inbox/accept` | `{issue_id, project_id}` | Accepts a suggestion: same as PATCH issue project_id |
| `POST /api/v2/inbox/classify` | `{}` | One AI pass over Unsorted in the background (`agent_hub/inbox_ai.py`): one `claude -p` on the sonnet tier, no tools, no MCP, no saved session, $0.60 cap, JSON schema; sees only titles (for an unnamed conversation that is the 60-character excerpt of its first prompt), sources, repo, branch, folder names and age. Answers become `inbox_suggestions` with `source: "ai"` and `action` project / new / archive (rule suggestions win); `board.inbox_ai` holds state, cost and error. Each answer has a `confidence` (high / medium / low). Nothing is applied until a person confirms, except the autofile fallback below. 409 while a pass runs |
| `POST /api/v2/inbox/autofile/undo` | `{issue_id}` | `agent_hub/autofile.py`: a task still Unsorted 10 minutes after its agent was asked at Stop to file it (or after the conversation ended) is filed by the hub from a high-confidence AI suggestion (existing requirement, or a new one with the suggested name; a due task without any suggestion starts one AI pass, at most hourly). It shows `membership: {source: "ai", evidence: "Filed by AI: …", filed_at}` and an `ai_filed` event; the user's or the agent's own placement always wins. This undoes it: back to Unsorted, never filed by the hub again. Reply `{ok, undone}` |
| `POST /api/v2/issues/<id>/dispatch` | `{profile, budget_usd?, permission_mode?, repo?, note?}` | Starts (or queues) a run for the issue. Reply `{ok, run}` |
| `POST /api/v2/runs/<id>/stop` | `{}` | Stops a queued or running run |
| `POST /api/v2/runs/<id>/message` | `{text}` | Continues a finished run's conversation in the same worktree (`claude -p --resume`). 409 while it runs |
| `GET /api/v2/runs/<id>?tail=200` | | `{run, log: [{ts, kind: "text"|"tool"|"result"|"error"|"system", text}]}` (summarised stream, no raw tool output beyond 400 chars) |
| `POST /api/v2/docs` | `{title, kind: "design"|"spec"|"report"|"note", issue_id?, project_id?, path?, content?, format?: "html"|"md"}` | A file is not copied: `<data>/docs/<id>/` gets a link to the original — a hard link for `spec` / `design` and any title or file name that says PRD (survives the original being moved or deleted), else a symbolic link; a hard link that is impossible (another file system) falls back to a symbolic link and `note` says so. `with_dir` links every file the same way. Pages made here (md / txt / image wrapper, `content`) are written. Reply `{ok, doc_id, url, linked, storage?: "hardlink"\|"symlink"\|"mixed"\|"generated", note?}` (storage only for a path) |
| `POST /api/v2/docs/<id>/link` | `{issue_id?|project_id?, unlink?: bool}` | |
| `POST /api/v2/events/seen` | `{ids: [..]}` | Marks bell events read (kept in the store's `event.seen`, so it holds across reloads and browsers). The bell counts three kinds while unread: `needs_attention` and `ci_red` (only while the task still waits for the user or its CI is still red, the same rule as the sidebar's Needs me), and `run_done` / `run_failed` (a hub run or a progress page finished / failed). `turn_done` (a conversation ended a turn; stored as `run_done` with a `done\|…` dedupe key and told apart on read), `pr_ready`, `major` and `ai_filed` are listed under Other and never counted |
| `POST /api/v2/projects/<id>/suggest-name` | `{}` | "Rename with AI" (`agent_hub/inbox_ai.py` `suggest_name`): one `claude -p` call with the inbox AI's limits (sonnet tier, no tools, $0.60 cap, 90 s) proposes a short name from the requirement's task titles and one-line summaries. Reply `{ok, name, cost}`; nothing is saved until the user accepts (`PATCH /api/v2/projects/<id>` `{title}`). 404 unknown, 409 no tasks or another request in flight, 503 no `claude`, 502 / 504 no answer |

`GET /api/v2/docs/<id>` → `{doc, links}`; the page itself is `http://127.0.0.1:18801/d/<id>/`.

## Board additions
- `capabilities`: `{"write": true, "dispatch": bool, "profiles": [{"name","label","model","cap","running","queued","blocked"}],
  "permission_modes": ["default","acceptEdits","plan","auto","approve"], "default_profile", "default_budget_usd",
  "default_permission_mode", "repos": [{"name","short","side","path": <local path or null>}],
  "switches": {name: bool}}` — `dispatch` is false when no local repo path or no runner binary is found.
- issue: `created_by: "user"|"auto"`, `body`, `docs: [{id,title,kind,url}]`, `runs: [run]` (hub runs only).
- workspace: optional `run` (when the workspace is a hub run): `{id, state: "queued"|"running"|"done"|"failed"|"stopped",
  profile, model, cost_usd, budget_usd, permission_mode, worktree, branch, started_at, ended_at, error, session_id}`.
- projects: hand-made ones carry `source: "manual"`.
- projects: `title_source: "user"|"agent"|"auto"` — who named the requirement; `auto` is a conversation's title, which
  the web flags for "Rename with AI".
- titles: a conversation without a name of its own (a Codex rollout, an unnamed CLI or Desktop session) is called by
  an excerpt (≤ 60 characters) of the first thing the user asked, read once from the start of its transcript; the
  folder name ("Codex · repo", a worktree name) is the fallback when nothing was asked yet.
- `inbox_suggestions`: the folded one-off Codex runs get `{issue_id: "i_codex_oneoff", action: "archive",
  confidence: "high"}`; `confidence` is present on AI answers too.

## Search
`GET /api/v2/search?q=` — SQLite FTS5 (trigram tokenizer) over issue titles / keys / bodies, workspace titles /
branches / reports (the Desktop turn summary), PR titles, doc titles and doc text; LIKE fallback under 3 characters.
Reply `{"results": [{"kind": "issue|project|pr|doc", "id", "title", "sub", "hit", "href"}]}` (≤ 30). Conversation
transcripts are NOT indexed in phase 2 (privacy; revisit with the user).

## Dispatch (track E) — what a run is
1. Repo: the issue's repo (or `repo` in the request) → local path from `config.repos[name].path`, else inferred
   from discovered sessions whose cwd is a git checkout with a matching `origin`. No path → 400 "No local checkout of <repo> found".
2. Worktree: `<repo>/.claude/worktrees/hub-<slug>` on branch `hub/<slug>` from `origin/<default branch>` after
   `git fetch origin <default>`; a repo without `origin` uses its local default branch.
3. Progress dir `<worktree>/.live-progress/` with the progress template, `config.json` (`kind` from the repo side:
   Frontend → ui, else backend) and an empty `progress.jsonl`; discovery picks it up like any session's.
4. Prompt: `config/runner-prompt.md` filled in (`{open_pr_rule}` from `open_pr_needs_approval`).
5. Process, started detached (own process group), cwd = worktree, prompt on stdin:
   - claude profiles: `claude -p --session-id <uuid> --output-format stream-json --verbose --model <model>
     --permission-mode <mode> [--max-budget-usd <budget>]` (+ `--permission-prompts none` if the CLI supports it,
     so a run never hangs on a prompt). `budget_usd` is optional: empty / null falls back to `dispatch.budget_usd`,
     and when that is null too (the default) the run has no cap and gets no `--max-budget-usd`. Never `--dangerously-skip-permissions`; `bypassPermissions` is refused.
   - codex profile: `codex exec --json -m <model> -C <worktree> -s workspace-write -o <data>/runs/<id>/last.md -`.
   Stream → `<data>/runs/<id>/stream.jsonl`, stderr → `stderr.log`.
6. Caps: `dispatch.caps.global` running at once, `dispatch.caps.per_repo_writer` per repo; extra runs wait as
   `queued` and start in order when a slot frees (a scheduler thread in the server process; runs survive a server
   restart because state is in SQLite and the pid is checked on start-up).
7. The run's session is locked to its issue (`store.lock_membership("hub-run:<run id>", "issue:<id>")`) and shown
   through a discovery adapter `discover/runs.py` (source `hub-run`); the claude-cli adapter skips session ids that
   belong to runs.
8. Events: run start, finish (`run_done`), failure (`run_failed`), budget hit, and the agent's "Needs you:" lines
   (`needs_attention`) — the stream's last assistant text starting with the needs-you marker marks the workspace `waiting`.
9. Never: push, open a PR, merge, or run anything for the agent outside its own process. Opening a PR is the agent's
   own step after the user says so through `message`.

### Tier health (2026-12-20)
`capabilities.profiles[].blocked`: `{reason, at}` or null. Set when that tier's CLI last failed for an account reason
(spend cap, usage limit, quota, credit — `agent_hub/health.py`), cleared by its next success or after 6 h. The
new-task dialog skips a blocked tier for "Send to a free tier" and shows "Unavailable: <reason> (<how long ago>)"; it can still be
picked by hand (the cap may have been raised).

---

# Docs space (design D1, 2026-12-20) — back end

Spec: `docs/design-d1.md` "Data". Code: `agent_hub/doc_scan.py` (discovery, background), `agent_hub/doc_api.py`
(reads), `agent_hub/server/routes_docs.py`. Types: `DocsTree`, `DocDetail`, `BlogReply`, `DocsRootsReply` in
`scripts/api_schema.py`. No model call, no network; nothing is copied.

## Discovery
- Roots: config `docs.roots` (default `~/.claude/reports`, `@progress`, `@repos`).
  `@progress` = registry.json dirs + `<session cwd>/.live-progress`; `@repos` = `docs/` and `design/` of every git
  repo a session ran in or wrote a doc file into, a linked worktree (incl. `.claude/worktrees/`) counting as its main
  checkout. Walks skip dot dirs and `node_modules`. Files `.md .html .htm .txt`.
- Ids: `f_<sha1(real path)[:12]>` — stable, so a manual link survives rediscovery. Copied docs keep `d_…`.
- Dedupe: real path, then content hash (oldest mtime stays; a progress dir's `index.html` is never folded).
- Authors: Claude transcripts (`~/.claude/projects/*/<id>.jsonl` and `<id>/subagents/**`, folded into the session)
  Write / Edit / MultiEdit = write, Read = reference; Codex rollouts' `apply_patch` paths (custom_tool_call /
  function_call input). Only tool name, `file_path`, time and model are taken. Earliest write = author.
- Incremental: transcripts by byte offset, files by (size, mtime). The server runs a pass at start and every 60 s
  (`run._docs_loop`); `GET /api/v2/docs` / `blog` also start one when the last is older than 60 s. Requests never scan.

## Endpoints
| Method + path | Reply |
|---|---|
| `GET /api/v2/docs` | `{scan: {at, took_s, docs, error, scanning}, types: [{id, label, bg, fg}], total, groups: [{project_id \| null, key, title, color, count, docs: [DocItem]}]}` — board project order, Unsorted last |
| `GET /api/v2/docs/<id>` | `{doc: DocItem, body_html \| null, frame_url, toc: [{level, text, anchor}], linked_issues: [{id, title, column, project_id, how: linked\|read\|wrote}], siblings: [DocItem], history: [{kind: git\|mtime, at, sha, who, text}], copies: [path], links, types}`. Copied docs (`d_…`) answer the same shape; their `doc` also keeps the stored row fields |
| `POST /api/v2/docs/<id>/link` | `{project_id \| issue_id}` places a found doc (replaces its manual place); `project_id: "inbox"` pins it to Unsorted; `{unlink: true}` (no target) back to automatic |
| `GET /api/v2/blog?before=YYYY-MM-DD&days=7` | `{posts: [BlogDaily \| BlogMeeting], next_before}` newest first. Daily: docs written that day (author's first write, else mtime), PRs opened (Claude `pr-link` lines), PRs merged (pr_cache `MERGED` at `updated_at`, Desktop `mergedSeenAt`), `needs_attention` events. Meeting: a meeting-minutes doc whose file name says meeting / minutes (or the Chinese word for minutes), with its first conclusion paragraph |
| `GET /api/v2/settings/docs-roots` | `{roots: [{value, kind: path\|progress\|repos, label, exists, default, dirs, docs}], defaults, scan}` |
| `POST /api/v2/settings/docs-roots` | `{path}` adds an absolute dir (not `/`, not the home dir) or `@progress` / `@repos`; written to `<data>/config.json` |
| `DELETE /api/v2/settings/docs-roots` | `{path}` removes an entry (defaults included) |

DocItem: `{id, title, type: prd|meeting|codex_review|report|design|spec|progress, type_label, source: found|copied,
path, rel, root, format: md|html|txt, date, url, author: {name, model, session_title, session_id, source, at},
project_id, requirement: {how: manual|ticket|author|null, evidence}, ref_count, task: {id, key} | null}`. `author.name` is `you` when
no agent wrote the file. `task` is the board's task it was linked to by hand, else the one whose conversation wrote it. `ref_count` = tasks whose sessions read it + tasks it is linked to by hand.

Board: `docs_count`. Search: found docs live in `doc_fts` (kept by the scan) and come back as `kind: "doc"`,
`href: "#/d/<id>"`. Since store v8 the index keeps no text (contentless FTS5, `doc_found.text` NULL): `hit` is read
from the file; a query with a term under 3 characters reads the files newest first for at most 1.5 s.

Content port: `/d/f_<id>/` serves the file in place (Markdown and text rendered, HTML as is) with the sandbox CSP;
`/d/f_<id>/<rel>` serves a sibling file under the same configured root. Refused: anything whose real path leaves the
root (symlinks, `..`), dot files, a root no longer configured.

## Spaces and task IDs (store v5, 2026-12-20)

Tasks are numbered per space, like Jira projects: `SHOP-12`, `LAB-3`, `HUB-8`. Code: `agent_hub/spaces.py`.

- **Space of a task**: the git repos its sessions edit (Write / Edit / MultiEdit / Codex apply_patch paths, read from the
  transcripts by the docs scan into `edit_file` → `session_edit`; a linked worktree, a removed one included, counts as
  its main checkout), counted per space; else the space of its sessions' cwd / worktree repo; else the repo named on a
  hand-made task; else the space most tasks of its requirement have; else `MISC` ("Other").
- **Repo → space**: config `spaces` = `[{key, name, color?, repos: [globs on the main checkout path]}]`, first match
  wins. Example: `[{"key": "SHOP", "name": "Shop", "repos": ["~/code/shop-*"]}]`. None are configured by default
  (`spaces.DEFAULT_SPACES` is empty). Any other repo gets its own space (key from its name, e.g. `gardenplan-replica` → `GARDEN`, unique, remembered in
  config_kv `spaces.auto`).
- **Numbers**: `issue_seq` gives `(issue, space)` the next number the first time the task is seen in that space (existing
  tasks backfilled in created_at order). Never renumbered. A task that moves gets a new number in the new space and keeps
  the old ID as an alias (`space_aliases`); moving back reuses the old number. A ticket key (`issue.key`, e.g. Jira
  SHOP-033) is separate.
- **Board**: `issue.space`, `issue.seq`, `issue.space_aliases`, `issue.space_evidence`; `project.space`;
  `spaces: [{key, name, color, issue_count, waiting, running}]` (configured spaces always, auto ones with tasks, MISC
  when used).
- **Docs** (`GET /api/v2/docs`): every doc and group has `space` (its requirement's, else its repo's, else MISC); Unsorted
  docs form one group per space; `spaces: [{key, name, color, count}]`.
- **Search**: `SHOP-12` (or an alias) returns that task first.
- **Settings**: `GET /api/v2/settings/spaces` → `{spaces, auto, misc, defaults, is_default}`;
  `PUT /api/v2/settings/spaces {spaces: [...]}` (write rules as above) stores the list in `<data>/config.json`.
- **Parents** (Jira sub-tasks): a task whose session was spawned by a session of another task gets that task as
  `parent_id` (nearest ancestor in another task; `children` mirror it). A parent set or cleared by hand
  (`issue.parent_manual`) wins and sticks; an automatic parent that would close a loop is dropped. Space and requirement
  are not inherited.
