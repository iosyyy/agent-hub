# Board design B

Drafts: `design/board-b-swimlanes.dc.html` (B, the picked one), `design/board-a-card.dc.html` (A: the card B is
built on, shown ungrouped).

B = A's restrained card + lanes per requirement (Jira "Group"). Applies to the default skin `board-v2`.

## Measured values to hit (dark)
page #1f1f21 · column #18191a radius 12 padding 10/6/6 gap 4 · card #242528 radius 8 padding 12, inner gap 8,
shadow `0 1px 1px rgba(1,4,4,.5), 0 0 1px rgba(1,4,4,.5)` · card title 14/20 400 #cecfd2 · secondary 12/16 500 #a9abaf ·
column head 12/16 500 #a9abaf "Name N" · board title 20/24 650 #e6e7ea · avatar 24 (live = 8 px green dot bottom-right).
Borders #2e2f32 / #3d3f43, muted #8c8f97, blue #579dff / selected bg #1c2b41 / selected text #85b8ff, yellow #f5cd47,
green #4bce97. Light theme: not drawn; keep today's light values.

## Card (B, grouped)
title · needs line (yellow, circle-! icon, 2 lines max) · meta row: type icon, meta text (repo, then `· #PR` when an open
PR exists), spacer, avatar with live dot. No project chip (the lane says it), no context ring, no "running" text.
Ungrouped (A): same plus the project chip (only when it has a requirement) and a context ring + % in the meta row.
Kept although not drawn (so nothing disappears): CI failed line, approvals, user tags, priority icon, key when set, PR CI dot.
Moved to the panel only: Filed automatically / Pinned by hand / State inferred tags, the running card's last step.

## Card changes after Jira comparison
- Bottom row like Jira: side icon in the type slot (16 px rounded square: Frontend browser on #579dff, Backend server stack on
  #4bce97, other repo folder on #8c8f97, none without a repo; title "Frontend · h5"), task ID (`SPACE-seq`, else the ticket
  key, else `#num`), sub-task badge `☰ done/total` on a parent, open `#PR` with its CI dot, spacer, [ungrouped: context
  ring], priority always (unset = a muted equals sign, "Priority: not set"), the handling agent (live workspace, else the latest) as its
  vendor logo (public/agents/claude.png, openai.png; initials Op / So / Ha / Cx / Ge … when there is none) with the
  live dot; title "<model> · <source> · conversation "…"". No type icon on the board-v2 card.
- Requirement chip on every card with a requirement (grouped too): Jira-epic style with a ▾, a button that opens the
  requirement picker. A sub-task shows "↳ <parent ID> <parent title>" above it (opens the parent).
- Group by picker: Requirement / Subtask / None (`?lanes=parent`): one lane per parent (header ID + title + "N  subtasks"), the rest
  in No subtasks.
- Drag follows the pointer (pointer events, 4 px threshold, opaque clone, Esc cancels, auto-scroll near edges once the
  pointer is brought there); no toasts for drag or column moves.

## Lanes (B)
Filter bar gains "Group by: Requirement ▾" (default on; picker: Requirement / None). A shared column-head row, then one lane per
requirement with cards in the filtered list, plus Unsorted. Lane header: caret, colour square, name, "N  tasks",
"· M  need you" in yellow. Lanes fold; folded state remembered in this browser. Lane order: lanes with work waiting
on the user first, then running, then most recent activity. Cells: column colour, radius 12, padding 6, min-height 40,
cards top-aligned. Drag between columns works inside a lane. "Show N finished earlier" per lane.

## Chrome (B)
View tabs get icons (board, list, PR, clock). Filter bar: filter box, agent avatars (O/S/C, click = filter by tier),
Repo ▾ (picker), Priority ▾, Tags ▾, Group by: Requirement ▾, right side Only what waits on me. Sidebar: All requirements / Waiting on me (yellow count) /
Unsorted, then Requirement list with colour squares; the Sources list and Agent profiles block collapse into one footer line
"● Sources OK · details" (red / yellow when a source fails; Details opens the details).
Not drawn but kept: Worktree and Settings nav, bell, chat, theme and app icons in the top bar, Show archived.

## Material 3 as the default, in today's colours
`material3` is the default skin (`config/defaults.json` `ui.skin`,
`<html data-skin>`, `DEFAULT_SKIN`); board-v2 stays in Settings → Appearance and `?skin=board-v2`.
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
  look), Repo / Priority / Tags / Group by are filter chips that open pickers, the sidebar has design B's entries plus the
  extended FAB and the "● Sources… · details" footer.
- First paint: see docs/frontend-next.md § Material Web loading.

## Sidebar S3 with the project switcher P2
Picked: P2 (project switcher at the top left, canvas SpaceSwitcher.dc.html) and S3 (Splice-style sidebar, canvas SideS3.dc.html). Both skins,
300 px, top to bottom: the switcher button (space square + name + ⇅; menu All projects / `board.spaces` with yellow waiting
and issue counts, the current one highlighted) with a 28 px + = New task; a search box that opens ⌘K; Board / Waiting on me /
Unsorted / Docs / Worktree; "Pinned requirements +" and up to 5 requirement cards of the current space (pinned, then the last 14
days; title, done/total, the agents' logos joined by ›, state: Needs you (yellow) > open PR > In progress > last PR > Done,
a 3 px green bar; "Show all N" shows every requirement of the space); Last 24 hours (events, the data-source state that
opens the sources / Agent profiles popover, a 24-bar chart from `board.activity_24h`); "you · this machine · Agent Hub <version>" and
⚙ Settings. The space is the `?space=` filter: board, list, PR, timeline, inbox and docs follow it, a view switch keeps it,
and crumbs start with its name. The old Agent profiles / health rows and design B's footer line are gone.

## Board R1: the board, slimmer (picked 2026-12-22)
Eight changes on top of design B, both skins, same markup with per-skin CSS (`packages/web/src/features/board/board-slim.css`):
1. Top bar, right side: the bell and a "⋯" menu. The menu rows are language, light / dark, skin preview and the banner
   toggle; they keep the ids of the buttons they replace (`#langbtn`, `#themebtn`, `#skinbtn`, `#dmbtn`). Theme and
   banners toggle in place (the menu stays open).
2. Board, List, PRs & CI, Timeline: no breadcrumb and no big title (the page name stays as a screen-reader `h1`). The
   view tabs sit on one row with the filter controls: tabs left, the page's own tags after them, controls right.
3. Filter controls, one row: the agent logos as an overlapping stack of round avatars (click = only that agent, a ring
   on the selected one, the tooltip names it); "Filter ▾" with a count of the filters set (agent, repo, priority, tag,
   text), a menu whose first row is the board's text filter (`/` opens the menu and focuses it) and then Repo /
   Priority / Tag (each opens its picker; a set row clears on the next click); "Group: …" on the board; "View" with
   Only in progress and Show archived. Needs me stays a sidebar page.
4. Active filters: a second row, only when something is set. One removable chip per filter ("Gemini ×",
   "Priority: High ×", "Only in progress ×") and "Clear". The project, the Needs me page and the grouping are not chips.
5. Five equal columns; the heads stay on screen and a column without a card only has a quieter name. (The first version
   shrank empty columns to 44 px strips with vertical names; on real boards that made the head row 90 px tall and the
   remaining cards very wide, so it was dropped on 2026-12-22. The agent logos sit side by side for the same reason:
   most have no background, and overlapping cut them.)
6. Lanes: cells draw nothing of their own (no grey placeholder). Lane header: fold chevron, one mark (the project's
   logo, else the requirement's colour square; the inbox sign for Unsorted), title, theme chip (outlined, muted),
   "done/total", a 72 px bar. Whole-row drag, folding of finished lanes and the saved order are as before.
7. Cards: inside a requirement lane no requirement picker (ungrouped, in parent lanes and in the panel it stays). At
   most two tags, then "+N" with the rest in its tooltip.
8. Phone width (≤ 760 px): the tabs and one "Filter" button with the count of everything set; it opens the same
   controls in a sheet from the bottom.
The crumbs of the other pages (Unsorted, Docs, Settings, Worktrees) are unchanged.

## Timeline U1 (picked 2026-12-22)
The board's Timeline tab. Code: `packages/web/src/features/timeline/` (`rows.ts` what a row says, `EventRow.tsx` one row
without page state, `timeline.css` for both skins); data: docs/api-v3.md § Q.
- Under the tabs: Important (default) / All / By task at the left, the filter controls at the right of the same row (the
  tab row has none here). The choice is `?events=all|task` and is remembered like the board's filters.
- Important = merged, CI failed, needs you, moved to In review, done. All adds everything else. By task groups all of a
  task's events under its ID and title: 5 rows, then "N more"; the times name the day.
- A row: the clock time, a dot, the kind in its colour, then the task ID and the subject; a grey second line when there
  is more to say (the failed checks, what the agent asked, "latest 14:20, earliest 11:05" for a fold). Important rows
  have the 10 px dot and bold text, the others a 6 px dot and grey text. Days are headings: Today, Yesterday, the date.
- A task's back-to-back repeats are one row with × N. A change of state ends a run; a progress note or a start does not.
- "Show earlier" loads the next page. A page that the filters leave nearly empty loads up to four more by itself.
