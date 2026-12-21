"""English text for the mock server's fictional data (`mock_api.py --lang en`, used for the English README
screenshots and English e2e runs). Development only, never part of the product.

Each pair replaces a Chinese fragment with English, longest first, in every string of the mock's data.
"""

PAIRS = [
    # whole sentences and titles
    ('把本机所有 Claude Code / Codex 对话按需求归到一个 Jira 式看板；agent 自己通过 hook 和 MCP 上报状态、进度、类别。',
     'Group every Claude Code / Codex conversation on this machine by requirement on a Jira-style board; agents report '
     'their state, progress and category through hooks and MCP.'),
    ('看板、卡片、侧栏和文档空间照 Jira 的交互做；任务编号可点，详情里有 项目 / 主题 / 需求 / 任务 的路径。需求由 agent 自己挂上，归不上的进未归类，由 AI 建议归属。',
     'Board, cards, sidebar and docs space work like Jira; task IDs are links and the details show the project / theme '
     '/ requirement / task path. Agents file their own requirement; the rest lands in Unsorted, where an AI suggests a home.'),
    ('报表页加载慢：DATA 目录接口加缓存，冷启动 9.8 秒降到 1 秒以内并补监控',
     'Slow report page: cache the DATA catalog API, cold start from 9.8 s to under 1 s, add monitoring'),
    ('Welcome / 悬停卡：Catalog 写死数据、Analysis 方案 B、未登录进 Shop Analysis',
     'Welcome / hover card: hard-coded Catalog data, Analysis option B, signed-out users land on Shop Analysis'),
    ('卡片的标题在三处渲染。先给空标题加「未命名」占位，再补测试。',
     'The card title renders in three places. First add an "Untitled" placeholder for empty titles, then the tests.'),
    ('按设计稿应两行省略。修完在进度页放 390 / 1024 两个宽度的截图对比。',
     'The design wants two lines with an ellipsis. When fixed, put 390 / 1024 screenshots side by side on the progress page.'),
    ('queued 的执行也要能停（取消排队），不要只看 running。', 'Queued runs must be stoppable too (cancel the queue), not only running ones.'),
    ('stop_run 返回前最好重读一次 run，避免并发时状态过期。', 'stop_run should reread the run before returning, so the state is not stale under concurrency.'),
    ('停止按钮在 queued 状态也应该能点（取消排队）。', 'The Stop button should also work while queued (cancel the queue).'),
    ('先读一下 AGENTS.md 和看板卡片的代码，确认改动范围。', 'Read AGENTS.md and the board card code first to pin down the scope.'),
    ('先看现在的 store.py 有哪些表和调用方。', 'First list the tables in store.py and their callers.'),
    ('两个文件拆好了，import 都改到新位置。', 'Both files are split and every import points to the new place.'),
    ('测试通过了。接着改列表页（第 {n} 步）。', 'Tests pass. Moving on to the list page (step {n}).'),
    ('先读任务说明和相关文件。', 'Reading the task description and the related files first.'),
    ('模拟接口（scripts/dev/mock_api.py），不是真实数据', 'Mock API (scripts/dev/mock_api.py), not real data'),
    ('需要你：预算用完，要不要加到 $6 继续修 CI', 'Needs you: the budget is used up; raise it to $6 to keep fixing CI?'),
    ('第二轮交叉质询：Sonnet 已交，等 Haiku', 'Round two cross-examination: Sonnet is in, waiting for Haiku'),
    ('索引提交卡在写权限，派 Opus 换账号重提', 'The index commit is stuck on write access; Opus is redoing it with another account'),
    ('等你批准：Bash pnpm vitest run src/features/merge-queue', 'Waiting for your approval: Bash pnpm vitest run src/features/merge-queue'),
    ('预算用完（$3.00），没跑完 CI 修复', 'Budget used up ($3.00); the CI fix did not finish'),
    ('后端合并与上线：#3150 Catalog 迁移改号', 'Backend merge and release: #3150 renumbers the Catalog migration'),
    ('后端 · 合并与上线（#3046 / #3077 / DATA #686）', 'Backend · merge and release (#3046 / #3077 / DATA #686)'),
    ('Catalog 卡片在 390px 宽时标题只剩一行', 'Catalog card title shrinks to one line at 390px'),
    ('Agent Hub：P0 底座拆模块 + 安全底线', 'Agent Hub: split the P0 core into modules + security baseline'),
    ('SHOP-033：EUR 订单进结算配置变成 USD', 'SHOP-033: EUR orders turn into USD in the checkout config'),
    ('SHOP-033 · EUR 订单进结算配置变 USD', 'SHOP-033 · EUR orders turn into USD in the checkout config'),
    ('V3 Landing：没登录进 Landing，已登录跳过', 'V3 Landing: signed-out users see Landing, signed-in users skip it'),
    ('Assistant 汇率缺失时回退备用汇率源', 'Assistant falls back to a spare FX source when a rate is missing'),
    ('会议纪要 · Agent Hub（本地 agent 工作台）· 2026-12-18', 'Meeting notes · Agent Hub (local agent workspace) · 2026-12-18'),
    ('[设计] 模仿 Jira 看板 - 方向 B、侧栏 S3、项目切换 P2', '[Design] Jira-style board - direction B, sidebar S3, project switcher P2'),
    ('[后端] 模仿 Jira 看板 - 项目编号、父子任务、文档收录', '[Backend] Jira-style board - project keys, subtasks, doc scanning'),
    ('[前端] 模仿 Jira 看板 - Material 3、S3 侧栏、文档页', '[Frontend] Jira-style board - Material 3, S3 sidebar, docs page'),
    ('[测试] 模仿 Jira 看板 - 和设计稿并排核对 + e2e', '[QA] Jira-style board - side-by-side check against the design + e2e'),
    ('[PM] 模仿 Jira 看板 - 写清需求和验收', '[PM] Jira-style board - write down the requirement and acceptance'),
    ('统筹页自动发现 Desktop 对话和进度目录', 'The hub discovers Desktop conversations and progress dirs by itself'),
    ('Why h5 PR #3123 cannot merge 等你处理', 'Why h5 PR #3123 cannot merge — needs you'),
    ('突破 · 多币种测试 EUR / GBP / JPY 全过', 'Breakthrough · multi-currency tests pass for EUR / GBP / JPY'),
    ('派发 · Claude Opus 5.5 · 预算 不限 · 权限 auto', 'Dispatch · Claude Opus 5.5 · budget no cap · permissions auto'),
    ('给 datalake 开写权限，或换账号提交', 'Grant datalake write access, or commit with another account'),
    ('第三次入队通过，合并 ae1431bfb', 'Passed on the third queue attempt, merged ae1431bfb'),
    ('backend#3150 修复执行失败：预算用完', 'backend#3150 fix run failed: budget used up'),
    ('Agent Hub 设计稿 v2：需求 = 项目', 'Agent Hub design v2: requirement = project'),
    ('Agent Hub 设计稿 · Material 3 皮肤', 'Agent Hub design · Material 3 skin'),
    ('Agent Hub 第一期：三路并行', 'Agent Hub phase 1: three tracks in parallel'),
    ('文案按稿改完，截图已放进度页', 'Copy updated to the design; screenshots are on the progress page'),
    ('第 3 步：面板按钮接上写接口', 'Step 3: wire the panel buttons to the write API'),
    ('独立仓库建好，首个提交 1c1aa56', 'Own repo created, first commit 1c1aa56'),
    ('本地验证：收敛到 4 小时窗口', 'Local check: narrowed to a 4-hour window'),
    ('GitHub 限流，PR 状态 3 分钟前', 'GitHub rate limit; PR state from 3 min ago'),
    ('帮我更新 Codex CLI 到 0.179', 'Update the Codex CLI to 0.179 for me'),
    ('把 #3123 重新加进 merge queue', 'Put #3123 back into the merge queue'),
    ('进度页 be-release 属于 ACME-1949', 'progress page be-release belongs to ACME-1949'),
    ('第二轮交叉质询 · 进行中', 'Round two cross-examination · running'),
    ('#3046 合并，dev 部署成功', '#3046 merged, dev deploy succeeded'),
    ('backend#3150 CI 失败 2 项', 'backend#3150 CI: 2 failed'),
    ('设计稿 v2 · 需求 = 项目', 'Design v2 · requirement = project'),
    ('h5#3144 可以 review', 'h5#3144 ready for review'),
    ('Codex 评审 · 看板方向 B', 'Codex review · board direction B'),
    ('Codex 评审 · 看板 B', 'Codex review · board B'),
    ('corepack 下载 pnpm 超时', 'corepack timed out downloading pnpm'),
    ('Orders 总数改读计数表', 'Orders total reads the counter table'),
    ('同一分支 feat/orders-count', 'same branch feat/orders-count'),
    ('agent 自报状态 + MCP', 'agents report their state + MCP'),
    ('hook 上报和自动归类', 'hook reports and automatic grouping'),
    ('由 agent 自己声明：归入需求', 'declared by the agent itself: filed under requirement'),
    ('由 agent 自己声明', 'declared by the agent itself'),
    ('结算配置按下标取币种', 'the checkout config picks the currency by index'),
    ('顺便把列表页也一起改了', 'change the list page too while you are at it'),
    ('在补画缺的两个项目图标', 'drawing the two missing project icons'),
    ('审查当前分支的改动', 'Review the changes on this branch'),
    ('把需求问清楚并写进文档', 'Pin down the requirement and write it into the docs'),
    ('提交、推送并开 PR', 'Commit, push and open a PR'),
    ('按清单复核一个 PR', 'Check a PR against the checklist'),
    ('按你的规矩不合并 PR', 'By your rules, PRs are not merged'),
    ('派生树有 2 个子会话', 'the spawn tree has 2 child sessions'),
    ('Catalog 卡片窄屏两行', 'Catalog card on two lines at narrow width'),
    ('Agent Hub 本地工作台', 'Agent Hub local workspace'),
    ('Agent Hub 第二期契约', 'Agent Hub phase 2 contract'),
    ('Agent Hub 安装说明', 'Agent Hub install notes'),
    ('后端合并与上线报告', 'Backend merge and release report'),
    ('后端 · 合并与上线', 'Backend · merge and release'),
    ('SHOP-033 EUR 价格变 USD', 'SHOP-033 EUR prices turn into USD'),
    ('EUR 价格变 USD', 'EUR prices turn into USD'),
    ('EUR / GBP / JPY 全过', 'EUR / GBP / JPY all pass'),
    ('看板卡片按 Jira 改', 'Board cards reworked like Jira'),
    ('看板写操作说明', 'Board write operations'),
    ('hub.py register 登记', 'registered with hub.py register'),
    ('acme-data 索引提交', 'acme-data index commit'),
    ('三席第一轮交齐', 'round one is in from all three seats'),
    ('新建时选的需求', 'the requirement chosen at creation'),
    ('本地agent- dashboard', 'Local agent dashboard'),
    ('本地 agent dashboard', 'Local agent dashboard'),
    ('等你重新入队', 'waiting for you to requeue'),
    ('并行切片、复核', 'parallel slices, second checks'),
    ('设计、跨仓库、难题', 'design, cross-repo work, hard problems'),
    ('小修小改、审查', 'small fixes, reviews'),
    ('PR 已开，等 review', 'PR open, waiting for review'),
    ('会议纪要 2026-12-18', 'Meeting notes 2026-12-18'),
    ('模仿 Jira 看板', 'Jira-style board'),
    ('报表页性能', 'Report page performance'),
    ('多币种测试', 'multi-currency tests'),
    ('文档空间 D1', 'Docs space D1'),
    ('V3 上线清单', 'V3 release checklist'),
    ('V3 实施计划', 'V3 implementation plan'),
    ('Welcome 与悬停卡', 'Welcome and hover card'),
    ('第二轮交叉质询', 'Round two cross-examination'),
    ('你手动固定', 'pinned by you'),
    ('按项目编号', 'by project key'),
    ('工作区干净，在 ', 'Workspace clean, on '),
    ('默认档位', 'default profile'),
    ('独立仓库', 'own repo'),
    ('侧栏 S3', 'Sidebar S3'),
    ('V3 上线', 'V3 release'),
    ('CI 修复 #3135', 'CI fix #3135'),
    ('第一轮', 'round one'),
    ('已修改 1 处', '1 change'),
    ('已修改 2 处', '2 changes'),
    # templated fragments
    ('报告 ', 'Report '), (' · DATA 读取延迟排查', ' · DATA read latency investigation'),
    (' 的正文（模拟接口）。', ' body (mock).'), ('示例 HTML 文档（模拟接口，只读内容端口）。', 'Sample HTML doc (mock, read-only content port).'),
    ('示例文档（模拟接口）。', 'Sample doc (mock).'), ('开始：', 'Start: '), (' · 权限 ', ' · permissions '), (' · 预算 不限', ' · budget no cap'),
    (' · 预算 ', ' · budget '), ('标题含 ', 'title contains '), ('分支含 ', 'branch contains '), ('单号 ', 'ticket '),
    ('Desktop 37 个对话', 'Desktop: 37 conversations'), ('Codex 4 个会话', 'Codex: 4 sessions'), ('CLI 2 个会话', 'CLI: 2 sessions'),
    ('#3123 入队', '#3123 queued'), ('#3123 合并', '#3123 merged'),
    ('今天的笔记\n- 一\n- 二', "Today's notes\n- one\n- two"), ('# Repository Guidelines …（84 行）', '# Repository Guidelines … (84 lines)'),
    ('<title>dev 预览</title>', '<title>dev preview</title>'), ('Agent Hub · dev 预览（模拟）', 'Agent Hub · dev preview (mock)'),
    ('面板按钮已接上写接口', 'The panel buttons are wired to the write API'),
    ('这是 dev 服务器返回的页面（scripts/dev/mock_j2.py 模拟）。', 'This page comes from the dev server (mocked by scripts/dev/mock_j2.py).'),
    ('<h2 id="more">更多</h2>', '<h2 id="more">More</h2>'),
    ('做成独立项目 ', 'Make it a project of its own, '), ('：一个本地 Python 进程 + SQLite + 每个视图一张页。数据分层：需求（= 项目）→ 任务（看板卡）→ 执行 Workspace → 对话。',
     ': one local Python process + SQLite + one page per view. Data layers: requirement (= project) → task (board card) → run workspace → conversation.'),
    ('需求 = 项目，卡片归到需求下', 'requirement = project; cards go under requirements'), ('自动派发要你点头', 'automatic dispatch needs your go-ahead'),
    ('文档变成网页，单独进度页保留', 'docs become web pages; per-task progress pages stay'),
    ('<th>谁</th><th>做什么</th>', '<th>Who</th><th>Does what</th>'), ('后端与看板', 'backend and board'), ('<td>评审</td>', '<td>review</td>'),
    ('文档空间放在侧栏「未归类」后面，见 ', 'The docs space goes after "Unsorted" in the sidebar, see '), ('后续步骤示例。', 'Example next step. '),
    ('>结论<', '>Conclusion<'), ('>分工<', '>Who does what<'), ('>待定<', '>Open<'), ('>下一步<', '>Next<'), ('>背景<', '>Background<'),
    ('>做法<', '>Approach<'), ('背景', 'Background'), ('做法', 'Approach'), ('最后修改', 'last modified'), ('>第一步<', '>Step one<'), ('>第二步<', '>Step two<'),
    ("button('停止'", "button('Stop'"), ("button('发消息给 agent'", "button('Message the agent'"), ("button('归档'", "button('Archive'"),
    ("'找不到这个执行'", "'Run not found'"), ("'这个执行已经结束了'", "'This run already ended'"), ('"下一步实现"', '"next step"'),
    # single words
    ('交叉', 'cross'), ('会议纪要', 'Meeting notes'), ('Codex 评审', 'Codex reviews'), ('工作区', 'workspace'), ('进度页', 'Progress pages'),
    ('设计稿', 'Design'), ('规格', 'Spec'), ('报告', 'Report'), ('数据', 'Data'), ('后端', 'Backend'), ('前端', 'Frontend'), ('其他', 'Other'),
    ('协作', 'Collaboration'), ('回归', 'Regression'), ('根因', 'Root cause'), ('上线', 'Release'), ('完成', 'Done'), ('已停止', 'Stopped'),
    ('工具', 'Tool'), ('开 PR', 'Open PR'), ('你', 'you'), (' 上', ''),
]

PAIRS.sort(key=lambda p: -len(p[0]))
ENABLED = False   # set by mock_api.py --lang en


def out(value):
    """What the mock sends: to_en(value) with --lang en, else value as it is."""
    return to_en(value) if ENABLED else value


def to_en(value):
    """A copy of value with every string's Chinese fragments replaced."""
    if isinstance(value, str):
        for zh, en in PAIRS:
            if zh in value:
                value = value.replace(zh, en)
        return value
    if isinstance(value, list):
        return [to_en(v) for v in value]
    if isinstance(value, tuple):
        return tuple(to_en(v) for v in value)
    if isinstance(value, dict):
        return {(to_en(k) if isinstance(k, str) else k): to_en(v) for k, v in value.items()}
    return value
