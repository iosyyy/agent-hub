# Docs space, design D1

Ask: besides requirements, the pages agents write (PRDs, specs, meeting minutes, reports, designs)
belong in Agent Hub too, like Jira's Docs / Confluence pages and blog.
Drafts: `design/docs-d1-tree.dc.html` (picked),
`design/docs-d3-feed-blog-reference.dc.html` (D3, used ONLY for the blog card style, which D1 does not draw).

## Screen (D1)
Sidebar gains 文档 with a count, after 未归类. Page 文档: crumb 文档 / <requirement> / <type>, title 文档, tabs 页面 | 博客.
页面 tab: left a 300 px tree (filter box, then per requirement a group header with caret + colour square + name, then
its docs: type chip + title, selected row blue), 未归类 last. Right: reader on the column colour, radius 12:
type chip, source path, 打开原文件, 挂到需求…; title 24/30; byline (author avatar, model, "对话「<title>」写的", date,
需求 link, "被 N 个任务引用"); rule; body. On wide screens a right rail: 目录, 关联任务, 同一需求下的其它文档, 修改历史.
博客 tab (not drawn in D1): a single column of D3's blog cards, newest first: one 「今天 agent 做了什么」 per day plus
one post per meeting minute.
Type chips (bg / fg): PRD #1c3329/#7ee2b8 · 会议纪要 #2a2440/#b8acf6 · Codex 评审 #3d2a1a/#fea362 · 报告 #1c2b41/#85b8ff ·
设计稿 #3a1f2c/#f797d2 · 规格 #2e2f32/#cecfd2 · 进度页 #13302f/#6cc3e0. Other values as in design B (docs/design-b.md).

## Data
- Discovery, read-only, no copying: roots from config `docs.roots` (default: ~/.claude/reports,
  the live progress dirs the hub knows, and `docs/` + `design/` under the git repos agent sessions worked in, skipping
  .claude/worktrees/ copies and node_modules; dedupe by real path and content hash). Files: .md .html .htm .txt (.dc.html
  counts as 设计稿). The settings page lists the roots and can add / remove one.
- Type by path / name: *meeting* → 会议纪要, *codex* → Codex 评审, *prd* → PRD, specs/ plans/ → 规格, design/ or
  .dc.html → 设计稿, a progress dir → 进度页, else 报告.
- Author: the session that wrote the file, found from transcripts' Write / Edit tool calls (Claude Desktop + CLI) and
  Codex apply_patch, indexed incrementally by transcript mtime; else "你" for files no agent wrote.
- Requirement: manual link first (挂到需求… → doc_link), then a ticket key (prefix whitelist) in path / title, then the
  author session's issue → its project, then a requirement whose sessions' cwd holds the file, else 未归类.
- 被 N 个任务引用: issues whose sessions read or linked the file.
- Body: Markdown rendered (headings, lists, tables, code, links); HTML shown in the sandboxed content port as today
  (`/d/...`, CSP sandbox), served from the file in place so a live progress page stays current.
- History: git log of the file when it is in a repo, else mtime.
- Search: doc text goes into the FTS index; ⌘K finds docs.
- Blog: deterministic, no model call: per day the docs written, PRs opened / merged, needs-attention items, from
  events already stored. Meeting minutes also appear as their own posts with their first conclusion paragraph.
