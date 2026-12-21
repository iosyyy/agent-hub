# vibe-kanban parity

Source: BloopAI/vibe-kanban docs (core-features, workspaces, settings, integrations, keyboard shortcuts), read
2026-12-19. Agent Hub is local and single-user, so team / cloud / organisation features are out of scope.

Status as of 2026-12-20 (checked against the code; "(file only)" = set in config.json, no screen):

| # | vibe-kanban feature | Agent Hub now |
|---|---|---|
| 1 | Kanban board, columns, drag between columns | ✓ five columns, drag sets a manual column |
| 2 | List view | ✓ `/list`, group and sort in the URL |
| 3 | Issue priority | ✓ |
| 4 | Tags with colours, tag management | ✓ settings page |
| 5 | Sub-issues, branch inheritance | ✓ |
| 6 | Relationships (blocks / related / duplicate) | ✓ |
| 7 | Description with images | ✓ uploads (10 MB image) and doc pages |
| 8 | Filters in the URL | ✓ repo, mine, archived, text, priority, tag; kept when switching views |
| 9 | MCP server for agents | ✓ `bin/hub mcp` |
| 10 | Workspace = worktree per attempt | ✓ dispatch |
| 11 | Setup / cleanup / dev scripts per repo | ✓ (file only) |
| 12 | Tool approvals in the UI | ✓ `--permission-prompt-tool`; on this Mac PermissionRequest hooks in `~/.claude/settings.json` answer first (`hub doctor` names them) |
| 13 | Commit on finish | ✓ commit button; agents commit themselves |
| 14 | Chat: follow-ups, stop, images, @file, edit | ✓ side pane; edit = fork |
| 15 | Several sessions per workspace | ✓ new session |
| 16 | Slash commands | ✓ listed per agent |
| 17 | Processes / logs | ✓ run log |
| 18 | Changes view with inline comments to the agent | ✓ |
| 19 | GitHub PR comments | ✓ |
| 20 | Git: status, rebase, conflicts, target branch, push | ✓ |
| 21 | Create / update PR | ✓ draft PRs, you click |
| 22 | Merge | off by rule (`never_merge`) |
| 23 | Preview browser for the dev server | ✓ through the live proxy |
| 24 | Terminal / open in editor | ✓ opens Terminal / IDE locally (no web terminal) |
| 25 | Pin / rename / duplicate / archive / delete, disk use, orphan cleanup | ✓ workspace actions and the worktrees page |
| 26 | Multi-repo workspaces | ✓ |
| 27 | Agent configurations, default agent | ✓ settings page |
| 28 | Many agent CLIs | detected and pluggable; only Claude Code and Codex are installed here |
| 29 | MCP servers per agent | ✓ per-profile `--mcp-config` (file only) |
| 30 | Settings (theme, agent, editor, tags, repos) | ✓ |
| 31 | Keyboard shortcuts + help | ✓ `?`, `G B/L/P/T/I`, `C`, `J/K`, `/`, `⌘K` |
| 32 | Command bar with actions | ✓ ⌘K |
| 33 | Notifications and sound | bell and danmaku; browser notifications and sound are built but off until you say yes |
| 34 | Remote / cloud / teams / IDE extension | out of scope (local, single user) |

Already beyond vibe-kanban: AI suggestions for Unsorted, a board timeline, auto-discovery of Desktop / CLI / Codex sessions, auto grouping by ticket / spawn /
branch, standalone progress pages with design-vs-build screenshots, danmaku for breakthroughs.
