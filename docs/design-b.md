# Board design B

Drafts: `design/board-b-swimlanes.dc.html` (B, the picked one), `design/board-a-card.dc.html` (A: the card B is
built on, shown ungrouped).

B = A's restrained card + lanes per requirement (Jira "Group"). Applies to the default skin `board-v2`.

## Measured values to hit (dark)
page #1f1f21 · column #18191a radius 12 padding 10/6/6 gap 4 · card #242528 radius 8 padding 12, inner gap 8,
shadow `0 1px 1px rgba(1,4,4,.5), 0 0 1px rgba(1,4,4,.5)` · card title 14/20 400 #cecfd2 · secondary 12/16 500 #a9abaf ·
column head 12/16 500 #a9abaf "名称 N" · board title 20/24 650 #e6e7ea · avatar 24 (live = 8 px green dot bottom-right).
Borders #2e2f32 / #3d3f43, muted #8c8f97, blue #579dff / selected bg #1c2b41 / selected text #85b8ff, yellow #f5cd47,
green #4bce97. Light theme: not drawn; keep today's light values.

## Card (B, grouped)
title · needs line (yellow, circle-! icon, 2 lines max) · meta row: type icon, meta text (repo, then `· #PR` when an open
PR exists), spacer, avatar with live dot. No project chip (the lane says it), no context ring, no "在跑" text.
Ungrouped (A): same plus the project chip (only when it has a requirement) and a context ring + % in the meta row.
Kept although not drawn (so nothing disappears): CI 失败 line, approvals, user tags, priority icon, key when set, PR CI dot.
Moved to the panel only: 自动归入 / 已手动固定 / 状态为推断 tags, the running card's last step.

## Card changes after Jira comparison
- Bottom row like Jira: side icon in the type slot (16 px rounded square: 前端 browser on #579dff, 后端 server stack on
  #4bce97, other repo folder on #8c8f97, none without a repo; title "前端 · h5"), task ID (`SPACE-seq`, else the ticket
  key, else `#num`), sub-task badge `☰ done/total` on a parent, open `#PR` with its CI dot, spacer, [ungrouped: context
  ring], priority always (unset = muted ＝, 优先级：未定), the handling agent (live workspace, else the latest) as its
  vendor logo (public/agents/claude.png, openai.png; initials Op / So / Ha / Cx / Ge … when there is none) with the
  live dot; title "<model> · <source> · 对话「…」". No type icon on the board-v2 card.
- Requirement chip on every card with a requirement (grouped too): Jira-epic style with a ▾, a button that opens the
  requirement picker. A sub-task shows "↳ <parent ID> <parent title>" above it (opens the parent).
- 分组 picker: 需求 / 子任务 / 不分组 (`?lanes=parent`): one lane per parent (header ID + title + "N 个子任务"), the rest
  in 没有子任务.
- Drag follows the pointer (pointer events, 4 px threshold, opaque clone, Esc cancels, auto-scroll near edges once the
  pointer is brought there); no toasts for drag or column moves.

## Lanes (B)
Filter bar gains "分组：需求 ▾" (default on; picker: 需求 / 不分组). A shared column-head row, then one lane per
requirement with cards in the filtered list, plus 未归类. Lane header: caret, colour square, name, "N 个任务",
"· M 个等你处理" in yellow. Lanes fold; folded state remembered in this browser. Lane order: lanes with work waiting
on the user first, then running, then most recent activity. Cells: column colour, radius 12, padding 6, min-height 40,
cards top-aligned. Drag between columns works inside a lane. "显示更早完成的 N 个" per lane.

## Chrome (B)
View tabs get icons (board, list, PR, clock). Filter bar: filter box, agent avatars (O/S/C, click = filter by tier),
仓库 ▾ (picker), 优先级 ▾, 标签 ▾, 分组：需求 ▾, right side 只看等我的. Sidebar: 全部需求 / 等我处理 (yellow count) /
未归类, then 需求 list with colour squares; the 数据源 list and Agent 档位 block collapse into one footer line
"● 数据源正常 · 详情" (red / yellow when a source fails; 详情 opens the details).
Not drawn but kept: Worktree and 设置 nav, bell, chat, theme and app icons in the top bar, 显示已归档.

## Material 3 as the default, in today's colours
`material3` is the default skin (`config/defaults.json` `ui.skin`,
`<html data-skin>`, `DEFAULT_SKIN`); board-v2 stays in 设置 → 外观 and `?skin=board-v2`.
- Colours: `packages/ui/scripts/generate-m3-tokens.mjs` reads the board-v2 palette from `board-v2.css` (dark and light)
  and maps it to the M3 roles: surface / background = page (#1f1f21), surface-container-low = columns and side sheets
  (#18191a), surface-container = cards (#242528), -high = hover (#2c2d31), outline #3d3f43, outline-variant #2e2f32,
  on-surface #cecfd2, on-surface-variant #a9abaf, primary #579dff on #1f1f21, primary-container #1c2b41 /
  on-primary-container #85b8ff, secondary #b8acf6 (light: the board purple), tertiary = the board green, error = the
  board red, warning = the board yellow. Selected chips, nav items and segments use secondary-container, which is set
  to the board's selected blue (#1c2b41 / #85b8ff) so they look as today. The board-v2 variable names (`--bg`,
  `--green` …) are defined in material3 too, so the shared card icons, rings and avatars draw the same colours.
- Content: the M3 board shows everything design B shows. `IssueCardM3` renders `IssueCardB`'s content in the same
  order with Material parts: Material Symbols for the needs / CI / parent / sub-task marks, an `md-assist-chip` (24 px,
  colour square, ▾) for the requirement picker, the same meta row (side icon, task ID, sub-tasks, #PR + CI dot,
  [ungrouped: context ring], priority, agent logo with live dot). The tier filter is the logo pills (M3 filter-chip
  look), 仓库 / 优先级 / 标签 / 分组 are filter chips that open pickers, the sidebar has design B's entries plus the
  extended FAB and the "● 数据源… · 详情" footer.
- First paint: see docs/frontend-next.md § Material Web loading.

## Sidebar S3 with the project switcher P2
Picked: P2 (左上角项目切换器, canvas SpaceSwitcher.dc.html) and S3 (Splice 式侧栏, canvas SideS3.dc.html). Both skins,
300 px, top to bottom: the switcher button (space square + name + ⇅; menu 全部项目 / `board.spaces` with yellow waiting
and issue counts, the current one highlighted) with a 28 px ＋ = 新建任务; a search box that opens ⌘K; 看板 / 等我处理 /
未归类 / 文档 / Worktree; "置顶需求 ＋" and up to 5 requirement cards of the current space (pinned, then the last 14
days; title, done/total, the agents' logos joined by ›, state: 等你处理 (yellow) > open PR > 进行中 > last PR > 已完成,
a 3 px green bar; "显示全部 N 个" shows every requirement of the space); 近 24 小时 (events, the data-source state that
opens the sources / Agent 档位 popover, a 24-bar chart from `board.activity_24h`); "你 · 本机 · Agent Hub <version>" and
⚙ 设置. The space is the `?space=` filter: board, list, PR, timeline, inbox and docs follow it, a view switch keeps it,
and crumbs start with its name. The old Agent 档位 / health rows and design B's footer line are gone.
