# Design H1 — 主题 → 需求 → 按角色拆的子任务

Source of truth: `design/hierarchy-h1.dc.html` (the picked artboard). Modelled on a typical Jira hierarchy: ACME-1850 (Initiative,
"V3 - Catalog") → ACME-1924 (Epic) → child work items typed PM Task / Design / Machine Learning / BackEnd /
FrontEnd / QA, summaries "[PM] / [DESIGN] / [ML] / [BE] / [FE] / [QA] <epic short> - <what>", a segmented
完成 / 进行中 / 待办 progress bar, every key a link, breadcrumb "Acme Agent / ACME-1850 / ACME-1924".

## Model
- 主题 (theme) = Initiative: `project.theme` (text, set by agents through `link_requirement(theme=…)` or by hand).
- 需求 (requirement) = Epic: a project. Gets a per-space requirement ID `<SPACE>-R<n>` (stable, like task seq).
- 子任务 = work item = a task (issue). Role became a category set:
  产品 PM, 设计, 数据/ML, 后端, 前端, 测试/QA, 运维/部署, 文档, 调研, 修 bug, 重构, 安全, 杂项 — `issue.category` +
  `category_by` (store v7, agent_hub/categories.py). Order: the user's own pick (panel / table chip) > the agent's own
  (MCP `set_meta`, `hub meta`) > the inbox AI pass (让 AI 分类, same button) > title prefix "[FE]" / "[前端]" … > repo
  side > 杂项. Chip colours and labels as in the artboard (PM, 设计, 数据, 后端, 前端, 测试); the other seven use the
  same Jira palette. Each category has an inline SVG icon (features/hierarchy/bits.tsx), the card's left icon in
  both skins, titled "类型：前端（由 agent 选）".
- Priority and tags: the agent sets them with the same `set_meta`; the hook note asks for what is missing, the Claude
  Stop nudge asks once at the end for everything still missing (requirement, category, priority, tags).

## Requirement page (/project?id=…) — replaces the current one
- Left 260 px: "<SPACE> 的主题和需求" tree: theme rows (caret, colour square, name, "主题"), requirements under them
  (selected one blue), requirements without a theme under "未分主题".
- Centre: crumb 项目 / 主题 / 需求 ID (links); icon + title 24 px; description (project description or the first
  agent's summary); "子任务（按角色拆）" header with "N% 完成 · ＋ 新建子任务"; segmented bar 完成 (green) / 进行中 (blue)
  / 待办 (grey), flex by count; table: 类型 chip, 编号 (link, opens the task panel), 内容, 状态 chip, 处理的 agent (logo
  avatar, dashed circle when none).
- Right 280 px panel on the column colour: 状态 dropdown (进行中 / 完成 …), 主题 chip (editable), 项目, 负责人,
  优先级, 文档 (counts by type, link to docs filtered), PR (count).
- Sidebar requirement cards and the board's requirement lanes show the theme as a small label before the title.

## Keep the home board
The board at / stays the home page exactly as now. H1 only replaces the requirement page and adds the theme label;
nothing on the board is removed.

## Copy what Jira has where it fits — this round
Taken from the user's ACME-1924 page and the Acme Agent board; each must reuse existing data, no new switches:
1. Child work items: "＋ 新建子任务" opens 新建任务 prefilled with the requirement and a role; inline status change
   from the table's 状态 chip (same choices as the panel).
2. Details panel ETAs like "Set PRD ETA / Design ETA / Dev ETA": 计划完成日期 per role on the requirement (optional
   dates, shown as a small row; overdue in red). Stored on the requirement.
3. Activity / history tab on the requirement and the task panel (events already in the board: state changes, PRs,
   claims, docs), newest first, like Jira's Activity → History.
4. Linked work items: the existing relations (blocks / relates) shown as "关联任务" on the requirement page.
5. Story points → 估算 (optional number per task), summed per requirement, shown in the table header like Jira.
6. Column WIP limit on the board (optional per column in settings; the column header turns red when over), like
   Jira board column constraints.
Anything else from Jira is listed in docs as "以后可以抄" rather than built now.

## Built (2026-12-20, branch feat/h1-hierarchy)
- Requirement IDs `<SPACE>-R<n>` (project_seq); crumb, tree and `hub claim --requirement HUB-R3` all use them.
- The page at /project: left tree (collapsible themes), centre crumb / ⚡ title (click to rename) / description (click
  to edit; else the first agent's claim text) / 子任务 table (chip opens the category picker, ID opens the task panel
  beside the page, 状态 chip changes the column) / 关联任务 / 活动; right panel 状态 (跟随子任务 or manual), 主题
  (picker, new theme by typing; a hand-set theme is never changed by an agent), 项目, 负责人 (你 · 本机), 优先级,
  计划完成 per category (overdue red unless that category's tasks are all done), 文档 counts, PR counts, then 置顶 /
  归档 / 在看板里看. Narrower than the artboard (a panel open) the tree hides, then the details stack.
- Extras: 1 ＋ 新建子任务 (pick a category, then 新建任务 with requirement + 类型) and inline status; 2 计划完成;
  3 活动 on the page and in the task panel; 4 关联任务; 5 估算 per task (panel) summed in the table header; 6 列上限 in
  设置 (column head red when over).

## 以后可以抄 (not built this round)
- Jira's Activity → Comments (needs a comment store), Worklog / time tracking, Fix versions / releases, Sprint,
  Components, Watchers, Story-point burndown, Roadmap (timeline of requirements with ETAs), Initiative-level page
  (a page per theme), bulk edit of child items, Swimlanes by category on the board.

## Open
- Codex's Stop hook can block (Codex CLI 0.179.0 `stop.command.output` has `decision: "block"` + `reason`, input has
  `stop_hook_active`); this round Codex only gets the note, as briefed. Turning the end-of-turn ask on for Codex is a
  one-line change in routes_collab.hooks_post / hooks.run — needs the user's yes.
