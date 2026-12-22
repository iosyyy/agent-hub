# Docs space, design D1

Ask: besides requirements, the pages agents write (PRDs, specs, meeting minutes, reports, designs)
belong in Agent Hub too, like Jira's Docs / Confluence pages and blog.
Drafts: `design/docs-d1-tree.dc.html` (picked),
`design/docs-d3-feed-blog-reference.dc.html` (D3, used ONLY for the blog card style, which D1 does not draw).

## Screen (D1)
Sidebar gains Docs with a count, after Unsorted. Page Docs: crumb Docs / <requirement> / <type>, title Docs, tabs Pages | Blog.
Pages tab: left a 300 px tree (filter box, then per requirement a group header with caret + colour square + name, then
its docs: type chip + title, selected row blue), Unsorted last. Right: reader on the column colour, radius 12:
type chip, source path, Open the original file, File under a requirement…; title 24/30; byline (author avatar, model, "written in conversation \"<title>\"", date,
Requirement link, "Referenced by N tasks"); rule; body. On wide screens a right rail: Contents, Linked tasks, Other docs of this requirement, History.
Blog tab (not drawn in D1): a single column of D3's blog cards, newest first: one "What the agents did today" per day plus
one post per meeting minute.
Type chips (bg / fg): PRD #1c3329/#7ee2b8 · meeting minutes #2a2440/#b8acf6 · Codex review #3d2a1a/#fea362 · report #1c2b41/#85b8ff ·
design #3a1f2c/#f797d2 · spec #2e2f32/#cecfd2 · progress page #13302f/#6cc3e0. Other values as in design B (docs/design-b.md).

## Data
- Discovery, read-only, no copying: roots from config `docs.roots` (default: ~/.claude/reports,
  the live progress dirs the hub knows, and `docs/` + `design/` under the git repos agent sessions worked in, skipping
  .claude/worktrees/ copies and node_modules; dedupe by real path and content hash). Files: .md .html .htm .txt (.dc.html
  counts as design). The settings page lists the roots and can add / remove one.
- Type by path / name: *meeting* → meeting minutes, *codex* → Codex review, *prd* → PRD, specs/ plans/ → spec, design/ or
  .dc.html → design, a progress dir → progress page, else report.
- Author: the session that wrote the file, found from transcripts' Write / Edit tool calls (Claude Desktop + CLI) and
  Codex apply_patch, indexed incrementally by transcript mtime; else "you" for files no agent wrote.
- Requirement, only on strong evidence: a link made by hand (File under a requirement… → doc_link) or by an agent's
  add_doc always wins; then a ticket key (prefix whitelist) in path / title; then "a conversation of the requirement
  wrote it and the file lives in a repo of the requirement's project, or outside every repo". Anything else has no
  requirement and is listed under its project as "No requirement". (Until 2026-12-22 the author's task alone, or a file merely lying in a folder
  a requirement's conversation ran in, attached it: a long-running conversation collected hundreds of unrelated docs.)
- Project (space) of a doc: its requirement's; else the project of the repo or folder it lives in; a file outside
  every repo follows the task whose conversation wrote it; else Other.
- Referenced by N tasks: issues whose sessions read or linked the file.
- Body: Markdown rendered (headings, lists, tables, code, links); HTML shown in the sandboxed content port as today
  (`/d/...`, CSP sandbox), served from the file in place so a live progress page stays current.
- History: git log of the file when it is in a repo, else mtime.
- Search: doc text goes into the FTS index; ⌘K finds docs.
- Blog: deterministic, no model call: per day the docs written, PRs opened / merged, needs-attention items, from
  events already stored. Meeting minutes also appear as their own posts with their first conclusion paragraph.

## U2: the docs page, redrawn (picked 2026-12-22)
Replaces the Pages tab of D1 above; the Blog tab is unchanged. Code: `packages/web/src/features/docs/` (`docs.css` for
both skins).
- No breadcrumb and no big title: the tabs, then a 340 px list and the reader card.
- List, top: the text filter; type chips with counts (All, Spec, Report, Minutes, Design draft; the other types behind
  "More", whose menu shows their counts, and the one picked there takes the chip's place). The text filter is `?q=`, the
  type `?type=`; the counts follow the text filter and the project.
- "Last 7 days": 8 rows, then "Show all N". Then "By requirement": folded groups with counts, requirements first, one
  "No requirement (<project>)" group per project. The open groups are remembered in this browser. A group shows 30 docs,
  then 100 more per click. A selected doc that is in no visible list opens its group.
- A row has two lines: type and title; "task ID · who wrote it · when". A doc of no task says its project instead; the
  writer is left out when no conversation is known to have written the file (the hub cannot tell a person from an agent
  that wrote through the shell).
- With no doc in the URL the most recent one is shown; it is chosen once, so a newer doc never replaces what is being
  read. On a phone the list comes first and nothing opens by itself.
- Reader: type chip, task ID · author · time · path (the full path is the tooltip), Full screen, Open the original, File
  under…; the title; the body with a 180 px rail at its right: Contents, Related items (requirement, tasks, and the PRs of
  the tasks that wrote it or were linked), Same requirement, History. A card narrower than 640 px puts the rail under
  the body.
