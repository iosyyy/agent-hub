# Copy style guide

How Agent Hub talks to people: every label, hint, toast, error and empty state in the web UI, the CLI output and the
API errors the UI shows. Models for the tone: Linear, GitHub, Vercel, Notion. Short, plain, the same word for the
same thing everywhere.

Not covered here: the notes the hooks send to agents, the MCP tool descriptions and the runner prompt. Those are
instructions for models and are written for clarity to a model, not for brevity.

Strings are written in English in the code (`t('New task')`, `tr('Task archived')`) and translated in
`packages/web/src/i18n/zh.ts` and `agent_hub/i18n_zh.py`. Both languages follow the rules below.

## Rules by kind

| Kind | English | Chinese | Example |
| --- | --- | --- | --- |
| Button, menu item | Verb or verb + object, 1–3 words, sentence case | 2–4 字，动词开头 | New task / 新建任务, Archive / 归档 |
| Field label | Noun, 1–3 words | 2–4 字 | Priority / 优先级 |
| Field hint, picker note | ≤ 6 words; no "you", "please", "click to" | ≤ 8 字 | Locked / 已锁定, Optional / 选填 |
| Tooltip | One short sentence, no full stop | 一句，不加句号 | Open in a new tab / 在新标签页打开 |
| Empty state | One short line, optional action | 一句 | No tasks yet / 还没有任务 |
| Toast | Past tense, ≤ 6 words | ≤ 8 字，"已…" | Task archived / 已归档 |
| Error | What failed + what to do, ≤ 12 words | 出了什么事 + 怎么办 | Couldn't reach the hub. Retry / 连不上 hub，请重试 |
| Loading | "Loading …" + ellipsis | "正在加载…" | Loading changes… / 正在加载改动… |
| Confirmation | Question with the object; buttons named by the action | 同左 | Delete 3 worktrees? → Delete / Cancel |

## General rules

- Say it once. Drop explanations of the obvious ("click to change", "(link can be copied)", "for safety").
  When a longer explanation matters, put it in a tooltip (`title`) and keep the visible text short.
- No full stops in labels, hints, buttons, toasts or tooltips. Full sentences in empty states and dialogs may end
  with one only when there are two sentences.
- No parenthetical asides in labels: "Budget (dollars)" → "Budget ($)"; "Title (optional)" → "Title" with an
  "Optional" placeholder.
- Numbers with units: "3 tasks", "10 MB", "6 h". Chinese keeps a space between 汉字 and Latin letters or digits:
  "3 个任务"、"10 MB"、"Claude 对话".
- English: sentence case ("Open in Claude", not "Open In Claude"); contractions are fine in errors ("Couldn't",
  "isn't"); "can't" over "cannot be".
- Chinese: natural 中文 punctuation (，：；“”「」), no 翻译腔 ("被…了" only when it is passive in Chinese too),
  no 「的的」, no "点一下…" (the cursor already says it is clickable), "请" only in errors that ask for an action.
- Keyboard shortcuts in a tooltip, after the label: "New task (C)" / "新建任务 (C)". Shortcuts use half-width
  parentheses in both languages.
- No emoji except the existing glyph icons (▶ ↗ ✕ ⤢).

## Glossary

One word per concept, in both languages. Do not mix synonyms.

| Concept | English | 中文 | Not |
| --- | --- | --- | --- |
| A card on the board | task | 任务 | issue, 卡片 (in copy), 工单 |
| A group of tasks | requirement | 需求 | project (in copy), 项目需求 |
| A group of requirements | theme | 主题 | topic, 大类 |
| A top-level space (HUB, SHOP) | project | 项目 | space (in copy), 空间 |
| One agent process started by the hub | run | 执行 | 运行 (as a noun) |
| A git worktree the hub made | worktree | worktree | 工作树 |
| The directory and git state of a run | workspace | 工作区 | |
| Claude Code / Codex / Gemini process | agent | agent | 智能体, 代理 |
| An agent profile (model + limits) | profile | 档位 | 配置档 |
| A chat with an agent | conversation | 对话 | 会话 (except "session" in CLI flags) |
| Sending a task to an agent | dispatch | 派发 | 分派, 下发 |
| Tasks that wait for the user | Needs me / needs you | 等我处理 / 等你处理 | 待我处理 |
| Tasks with no requirement | Unsorted | 未归类 | 未分组, 收件箱 |
| Column "done" | Done | 已完成 | 完成了 |
| Column "in review" | In review | 待评审 | 待 review |
| Column "running" | In progress | 进行中 | 在跑 (in labels) |
| Column "todo" | To do | 待办 | |
| Category of a task | type | 类型 | 类别 (in UI) |
| Approve a tool call or a dispatch | approve / deny | 批准 / 拒绝 | 同意, 允许 (for dispatch) |
| A doc attached to a task | doc | 文档 | 文件 (unless it is a file) |
| Read-only port that serves docs | content port | 内容端口 | |
| A code review note | comment | 评审意见 | 评论 (for PR comments use "PR 评论") |
| Story points | estimate, pts | 估算, 点 | |
| Set by the user, not automatic | pinned / locked | 已锁定 | 手动固定 |
| Hand back to the rules | Auto | 自动 | 跟随自动, 放回自动归类 |

## Checklist for a new string

1. Is there already a string that says this? Reuse its key.
2. Is it the shortest form that still says what happens?
3. Does it use the glossary words?
4. Is the Chinese natural when read aloud?
5. Does the Chinese keep every `{placeholder}` of the English key?
