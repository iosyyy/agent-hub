# Design H1 — Theme → Requirement → subtasks split by role

Source of truth: `design/hierarchy-h1.dc.html` (the picked artboard). Modelled on a typical Jira hierarchy: ACME-1850 (Initiative,
"V3 - Catalog") → ACME-1924 (Epic) → child work items typed PM Task / Design / Machine Learning / BackEnd /
FrontEnd / QA, summaries "[PM] / [DESIGN] / [ML] / [BE] / [FE] / [QA] <epic short> - <what>", a segmented
Done / In progress / To do progress bar, every key a link, breadcrumb "Acme Agent / ACME-1850 / ACME-1924".

## Model
- Theme = Initiative: `project.theme` (text, set by agents through `link_requirement(theme=…)` or by hand).
- Requirement = Epic: a project. Gets a per-space requirement ID `<SPACE>-R<n>` (stable, like task seq).
- Subtasks = work item = a task (issue). Role became a category set:
  PM, Design, Data/ML, Backend, Frontend, QA, Ops/Deploy, Docs, Research, Bug fix, Refactor, Security, Misc — `issue.category` +
  `category_by` (store v7, agent_hub/categories.py). Order: the user's own pick (panel / table chip) > the agent's own
  (MCP `set_meta`, `hub meta`) > the inbox AI pass (Let AI sort, same button) > title prefix "[FE]" / "[Frontend]" … > repo
  side > Misc. Chip colours and labels as in the artboard (PM, Design, Data, Backend, Frontend, QA); the other seven use the
  same Jira palette. Each category has an inline SVG icon (features/hierarchy/bits.tsx), the card's left icon in
  both skins, titled "Type: Frontend (picked by the agent)".
- Priority and tags: the agent sets them with the same `set_meta`; the hook note asks for what is missing, the Claude
  Stop nudge asks once at the end for everything still missing (requirement, category, priority, tags).

## Requirement page (/project?id=…), design U4 (2026-12-22, replaces the three-column page)
- No tree of all themes and requirements; two columns, the content and 300 px of details.
- Head: crumb project / theme / requirement ID, title 24 px, + Subtask (pick a type), View on board, "⋯" (Rename, Rename
  with AI, Pin / Unpin, Archive / Unarchive), one line of description (a click edits the whole text).
- Four numbers: done / total, In progress (Needs you and In review count here), PRs merged so far, spend in the last
  7 days. PRs are what the hub knows: the PRs of the tasks' conversations plus the board's `prs` / `merged_prs`, each
  URL once, archived tasks included. The spend is the requirement's row of `GET /api/v2/spend?range=7d` with the Spend
  page's "est." mark; a dash until the first scan is through.
- One bar (done / in progress / rest), then the subtasks: type, number, content, status, planned finish, agent. The
  planned finish is stored per type on the requirement (`eta`), so tasks of one type share it; a click opens the
  calendar, a picked day saves at once. The row opens the task panel. Linked tasks follow when there are any.
- Tabs: Activity, Docs N (the docs space's docs filed here), PRs N (open ones first, then the past ones, "N more").
- Details: Status, Theme, Project, Priority ("from subtasks" when derived), Planned finish (the latest date; Change
  lists every type), Pinned.
- By the page's own width (a task panel open narrows it): up to 860 px the details go under the title; up to 600 px a
  subtask takes two lines and the numbers two per row.
- Sidebar requirement cards and the board's requirement lanes show the theme as a small label before the title.

## Keep the home board
The board at / stays the home page exactly as now. H1 only replaces the requirement page and adds the theme label;
nothing on the board is removed.

## Copy what Jira has where it fits — this round
Taken from the user's ACME-1924 page and the Acme Agent board; each must reuse existing data, no new switches:
1. Child work items: "+ New subtask" opens New task prefilled with the requirement and a role; inline status change
   from the table's Status chip (same choices as the panel).
2. Details panel ETAs like "Set PRD ETA / Design ETA / Dev ETA": Planned finish date per role on the requirement (optional
   dates, shown as a small row; overdue in red). Stored on the requirement.
3. Activity / history tab on the requirement and the task panel (events already in the board: state changes, PRs,
   claims, docs), newest first, like Jira's Activity → History.
4. Linked work items: the existing relations (blocks / relates) shown as "Linked tasks" on the requirement page.
5. Story points → Estimate (optional number per task), summed per requirement, shown in the table header like Jira.
6. Column WIP limit on the board (optional per column in settings; the column header turns red when over), like
   Jira board column constraints.
Anything else from Jira is listed in docs as "could copy later" rather than built now.

## Built (2026-12-20, branch feat/h1-hierarchy)
- Requirement IDs `<SPACE>-R<n>` (project_seq); crumb, tree and `hub claim --requirement HUB-R3` all use them.
- The page at /project (until U4 replaced it, see above): left tree (collapsible themes), centre crumb / ⚡ title (click to rename) / description (click
  to edit; else the first agent's claim text) / Subtasks table (chip opens the category picker, ID opens the task panel
  beside the page, Status chip changes the column) / Linked tasks / Activity; right panel Status (follow the subtasks or manual), Theme
  (picker, new theme by typing; a hand-set theme is never changed by an agent), Project, Assignee (you · this machine), Priority,
  Planned finish per category (overdue red unless that category's tasks are all done), Docs counts, PR counts, then Pin /
  Archive / View on the board. Narrower than the artboard (a panel open) the tree hides, then the details stack.
- Extras: 1 + New subtask (pick a category, then New task with requirement + Type) and inline status; 2 Planned finish;
  3 Activity on the page and in the task panel; 4 Linked tasks; 5 Estimate per task (panel) summed in the table header; 6 Column limits in
  Settings (column head red when over).

## Could copy later (not built this round)
- Jira's Activity → Comments (needs a comment store), Worklog / time tracking, Fix versions / releases, Sprint,
  Components, Watchers, Story-point burndown, Roadmap (timeline of requirements with ETAs), Initiative-level page
  (a page per theme), bulk edit of child items, Swimlanes by category on the board.

## Open
- Codex's Stop hook can block (Codex CLI 0.179.0 `stop.command.output` has `decision: "block"` + `reason`, input has
  `stop_hook_active`); this round Codex only gets the note, as briefed. Turning the end-of-turn ask on for Codex is a
  one-line change in routes_collab.hooks_post / hooks.run — needs the user's yes.
