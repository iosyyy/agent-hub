# Copy changes: the 60 most visible strings

Before → after for the strings people see most (board, task panel, task page, chat, settings,
new-task dialog). The rules behind them are in [copy-style.zh-CN.md](copy-style.zh-CN.md). Placeholders such as `{n}` are filled at run time.

| # | English before | English after | 中文 before | 中文 after |
| --- | --- | --- | --- | --- |
| 1 | Once you choose, agents will not change it | Locks once set | 你选了以后，agent 不会再改 | 选后锁定 |
| 2 | A type you chose; agents will not change it | Locked | 你选的类型，agent 不会再改 | 已锁定 |
| 3 | Chosen by this task's agent; once you change it, it will not change it again | Set by the agent; your change locks it | 这个任务的 agent 自己选的；你改了以后它不会再改 | agent 设定的；你修改后锁定 |
| 4 | Follow automatic (agent / AI / rules) | Auto | 跟随自动（agent / AI / 规则） | 自动 |
| 5 | Pinned by hand | Locked | 已手动固定 | 已锁定 |
| 6 | A column you set by hand (click to change) | Column: locked | 你手动放的列（点一下修改） | 列：已锁定 |
| 7 | Follows automatic (click to change) | Column: auto | 跟随自动（点一下修改） | 列：自动 |
| 8 | Requirement: {reqName} (click to change) | Requirement: {reqName} | 需求：{reqName}（点一下修改） | 需求：{reqName} |
| 9 | Type: {v0} (click to change) | Type: {v0} | 类型：{v0}（点一下修改） | 类型：{v0} |
| 10 | Project: {name} (click to switch) | Project: {name} | 项目：{name}（点一下切换） | 项目：{name} |
| 11 | Theme: {v0} (click to switch) | Theme: {v0} | 明暗：{v0}（点一下切换） | 深浅色：{v0} |
| 12 | Banners: on (click to turn off) | Banners on | 弹幕：开（点一下关） | 弹幕：开 |
| 13 | Browser notifications and sound: not on yet (this switch is added only after you agree). | Notifications and sound:  | 浏览器通知和提示音：还没开（要你点头后才加这个开关）。 | 通知和提示音： |
| 14 | One sentence on what to do; leave empty and the agent that takes it names it | One line; empty lets the agent name it | 一句话说清要做什么；不填就由接手的 agent 起名 | 一句话；留空由 agent 起名 |
| 15 | Task description (handed to the agent as written) | Description | 任务说明（原样交给 agent） | 描述 |
| 16 | Background, acceptance criteria, screenshots or reports to attach | Context, acceptance criteria, screenshots | 背景、验收标准、要附的截图或报告 | 背景、验收标准、截图 |
| 17 | Create only, dispatch later | Create only | 只建任务，先不派 | 仅创建 |
| 18 | Dispatch to a free profile | Any free profile | 派给有空的档位 | 任一空闲档位 |
| 19 | Budget cap (dollars; empty = no cap) | Budget cap ($) | 预算上限（美元，留空 = 不限） | 预算上限 ($) |
| 20 | Empty uses the default ${def} | Default ${def} | 留空用默认 ${def} | 默认 ${def} |
| 21 | After dispatch: a worktree is cut from the latest origin/main and the agent works in it; one code-writing task per repo at a time; when done it only opens a draft PR, never merges automatically. "A free profile" = … | Runs in a fresh worktree off origin/main and opens a draft PR.  | 派发后：从最新 origin/main 建 worktree，agent 在里面干活；同一仓库同时只跑一个写代码的任务；做完只开草稿 PR，永不自动合并。"有空的档位"= … | 在基于 origin/main 的新 worktree 里执行，完成后开草稿 PR。 |
| 22 | No repo or runner found on this machine; dispatching is not possible for now | No repo or agent found; can't dispatch | 本机找不到仓库或运行程序，暂时不能派发 | 没找到仓库或 agent，无法派发 |
| 23 | Created; the dispatch is queued | Created, dispatch queued | 已创建，派发在排队 | 已创建，排队派发中 |
| 24 | Press C to create one, or wait for agents to start work and they appear here | Press C to create one | 按 C 新建，或者等 agent 开工后自动出现 | 按 C 新建 |
| 25 | Only those done in the last 24 hours | Done in last 24 h | 只看 24 小时内完成的 | 只看 24 小时内完成 |
| 26 | Show {hidden} done earlier | Show {hidden} older | 显示更早完成的 {hidden} 个 | 显示更早的 {hidden} 个 |
| 27 | No tasks match the filters | No matching tasks | 没有符合筛选条件的任务 | 没有匹配的任务 |
| 28 | Open {id} (⌘ / Ctrl-click opens a new page) | Open {id} (⌘-click for new tab) | 打开 {id}（⌘ / Ctrl 点击在新页面打开） | 打开 {id}（⌘ 点击在新标签打开） |
| 29 | Subtasks: {done} of {total} done | Subtasks: {done}/{total} done | 子任务：{done} 个完成，共 {total} 个 | 子任务：{done}/{total} 已完成 |
| 30 | Not dispatched yet; no agent | Not dispatched | 还没派发，没有 agent | 未派发 |
| 31 | Not under a requirement yet | No requirement | 还没挂到需求 | 未归入需求 |
| 32 | ▶ Dispatch an agent | ▶ Dispatch | ▶ 派一个 agent | ▶ 派发 |
| 33 | Link a doc or design… | Link a doc… | 关联文档或设计稿… | 关联文档… |
| 34 | Open the full progress page (screenshot comparison, live page, reports) → | Open progress page → | 打开完整进度页（截图对比、实时页面、报告）→ | 打开进度页 → |
| 35 | The status is reported by the conversation itself, not inferred from records | Reported by the conversation | 状态来自对话自己上报，不是从记录推断 | 由对话自己上报 |
| 36 | Not reported; the status is inferred from records | Inferred from records | 没有上报，状态是从记录推断的 | 根据记录推断 |
| 37 | Story points like Jira; the requirement page adds them up | Story points, summed per requirement | 像 Jira 的故事点，需求页会加总 | 故事点，按需求汇总 |
| 38 | Reason for denying (optional, passed on to the agent) | Reason for the agent | 拒绝理由（可选，会转告 agent） | 给 agent 的理由 |
| 39 | Always allow in this run | Always allow | 本次运行总是允许 | 总是允许 |
| 40 | Money is spent only after you approve; agents cannot dispatch by themselves | Nothing is spent until you approve | 批准才会花钱；agent 自己不能派发 | 批准后才会花钱 |
| 41 | To continue this … chat, a copy is made (--fork-session) and the original is not written to; or start a new chat in this directory. | Continuing {label} makes a copy; the original is untouched | 接着这个…聊会复制一份（--fork-session），原对话不会被写入；或者在这个目录新开一个对话。 | 接着 {label} 聊会复制一份，原对话不变 |
| 42 | First message… (⌘↵ to send, images can be pasted) | Message… (⌘↵ to send) | 第一句话…（⌘↵ 发送，可粘贴图片） | 输入消息… (⌘↵ 发送) |
| 43 | No messages yet. Say the first thing. | No messages yet | 还没有消息。说第一句话吧。 | 还没有消息 |
| 44 | Sending continues a copy (--fork-session); the original Desktop conversation is not written to | Continues a copy; the original is untouched | 发出后会复制一份接着聊（--fork-session），Desktop 的原对话不会被写入 | 复制一份接着聊，原对话不变 |
| 45 | Commits every change in this workspace (N files, including N new files). Does not push. | Commits {n} changed files{extra}; no push | 会提交这个工作区里的全部改动（N 个文件，含 N 个新文件）。不会推送。 | 提交 {n} 个改动文件{extra}，不推送 |
| 46 | First pushes … , then creates a draft PR with gh into … . Empty fields are filled in: the title is the task title; the description has the task, the latest report and the commit list. The board never merges it. | Pushes {branch} and opens a draft PR into {base}. Empty fields are filled from the task | 先推送…，再用 gh 建草稿 PR 到…。不填的部分自动写：标题用任务标题，说明写任务、最近一次汇报和提交列表。看板不会合并它。 | 推送 {branch}，并向 {base} 创建草稿 PR。留空的字段按任务自动填写 |
| 47 | This repo has no origin remote, so it cannot push or create PRs | No origin remote; can't push or open PRs | 这个仓库没有 origin 远端，不能推送和建 PR | 没有 origin 远端，无法推送或建 PR |
| 48 | Reading this file's changes… | Loading changes… | 正在读取这个文件的改动… | 正在加载改动… |
| 49 | Cannot read this file's changes:  | Couldn't load changes:  | 读不到这个文件的改动： | 改动加载失败： |
| 50 | No unsent review comments yet | No pending comments | 还没有没发出的评审意见 | 没有待发送的意见 |
| 51 | Pick a doc on the left | Select a doc | 从左边选一篇文档 | 选择一篇文档 |
| 52 | No docs found yet. Add directories under Settings → Doc directories. | No docs yet. Add folders in Settings → Doc directories | 还没有收录到文档。可以在 设置 → 文档目录 里加目录。 | 还没有文档，可在 设置 → 文档目录 添加 |
| 53 | The AI reads only titles, sources, repos, branches, directory names and times, never the conversations; it gives suggestions, and each takes effect only after you confirm it. | AI sees titles, repos and branches, not conversations. Nothing applies until you confirm | AI 只看标题、来源、仓库、分支、目录名和时间，不读对话内容；给的是建议，每条要你确认才生效。 | AI 只看标题、仓库和分支，不读对话。确认后才生效 |
| 54 | All off by default; they turn on only with your agreement, and every change is your click | Off by default. Only you can turn them on | 默认都关，要你点头才开；每次改都是你的点击 | 默认关闭，只有你能打开 |
| 55 | Like Jira's column constraints: the column title on the board turns red when it goes over; empty = no limit | Column title turns red when over. Empty = no limit | 像 Jira 的列约束：超过时看板上这一列的标题变红；留空 = 不限 | 超出时列标题变红，留空不限 |
| 56 | Not tried yet: "Try it" really runs one "reply OK" prompt to see whether it starts and is signed in | Not tested. "Test" sends one real prompt | 还没试过：点「试一下」会真跑一句「只回复 OK」，看能不能启动、登录没有 | 未测试。「测试」会真发一条提示词 |
| 57 | Can only be changed in config.json | Set in config.json | 只能在 config.json 里改 | 在 config.json 中设置 |
| 58 | Cannot reach the Agent Hub service (127.0.0.1); showing the last data | Can't reach Agent Hub; showing cached data | 连不上 Agent Hub 服务（127.0.0.1），显示的是上一次的数据 | 连不上 Agent Hub，显示的是缓存数据 |
| 59 | The agent is stopped first and the cleanup script runs, then git worktree remove. The branch is deleted only when merged. Deleted means gone. | Stops the agent, runs cleanup, then removes the worktree. Merged branches are deleted. This can't be undone. | 会先停掉 agent、等清理脚本跑完，再 git worktree remove。分支只在已合并时删除。删了就找不回来。 | 会停止 agent、运行清理脚本后删除 worktree，已合并的分支一并删除。无法撤销。 |
| 60 | In review | In review | 待 review | 待评审 |
