<p align="center">
  <img src=".github/readme/logo.svg" width="72" height="72" alt="Agent Hub 标志">
</p>

<h1 align="center">Agent Hub</h1>

<p align="center">
  本机 coding agent 的看板：每个 Claude Code 和 Codex 对话都按任务和需求归好，连同它们的 PR、进度页和文档——
  不用账号，不上云。
</p>

<p align="center">
  <a href="https://github.com/iosyyy/agent-hub/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/iosyyy/agent-hub/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/iosyyy/agent-hub/actions/workflows/codeql.yml"><img alt="CodeQL" src="https://github.com/iosyyy/agent-hub/actions/workflows/codeql.yml/badge.svg"></a>
  <a href="https://github.com/iosyyy/agent-hub/releases"><img alt="Release" src="https://img.shields.io/github/v/release/iosyyy/agent-hub?include_prereleases&sort=semver"></a>
  <a href="LICENSE"><img alt="许可证：MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="Python 3.11+" src="https://img.shields.io/badge/python-3.11%2B-3776ab.svg">
  <img alt="Node 22+" src="https://img.shields.io/badge/node-22%2B-339933.svg">
  <img alt="Next.js 16" src="https://img.shields.io/badge/Next.js-16-000000.svg">
</p>

<p align="center"><a href="README.md">English</a> · <b>简体中文</b></p>

![演示：打开任务、看 agent 干活、按模型看用量](.github/readme/demo.gif)

## 截图

|                                                                    |                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| ![看板：任务按需求分泳道，横跨五列](.github/readme/board.png)      | ![用量：按天、按模型](.github/readme/usage.png)                          |
| **看板**：需求泳道、五列、谁在做什么                               | **用量**：按天、小时、模型、任务、对话；套餐额度、API 价或 token         |
| ![任务单独一页：描述、子任务、活动和详情](.github/readme/task.png) | ![派发任务的实时对话，全屏，带 markdown 和图片](.github/readme/chat.png) |
| **任务页**：描述、子任务、活动、agent、PR                          | **实时对话**：markdown、图片、全屏、跟着运行看                           |
| ![文档空间：页面树、正文和关联](.github/readme/docs.png)           | ![带语言切换的设置页](.github/readme/settings.png)                       |
| **文档空间**：agent 写的 PRD、规格、报告                           | **设置**：皮肤、明暗、语言、agent 档位                                   |

截图用的都是仓库自带的虚构数据（用 `scripts/dev/readme-media.mjs` 生成），界面是英文；在设置里切到中文后，界面、
命令行和发给 agent 的提示都会变成中文。

## 功能

- **自己找到你的对话**：Claude Code（Desktop 和 CLI）、Codex 和 Google Antigravity（Gemini）的对话不用任何配置
  就会出现；只读记录里白名单内的元数据字段，没有名字的对话用你说的第一句话（最多 60 字）当标题。
- **自动归类**：按单号、派生树、分支或 PR 把对话归成任务、把任务归到需求；归不上的进「未归类」，可以让 AI 给每个
  任务建议去处（每条都要你确认）。
- **Jira 式看板**：五列（待办 · 等你处理 · 进行中 · 待 review · 已完成）、需求泳道、筛选、列表视图、PR 和 CI 状态、
  时间线、⌘K 搜索和快捷键（按 `?` 看全部）。卡片自己换列时有动画，你自己拖的不加。
- **项目空间**：每个仓库自成一个空间，有自己的任务编号（`HUB-12`）；在设置页可以把几个仓库并成一个空间。
- **派发和聊天**：把任务交给 `claude -p` 或 `codex exec`，在独立的 git worktree 里做，可设预算上限；实时看它运行、
  给它发消息、停下它、逐行评审改动、提交、推送并开*草稿* PR。Agent Hub 从不合并。也可以在侧栏直接和本机的
  Claude Code / Codex 聊天；对话支持 markdown 和图片。
- **拆成任务**：agent 读一遍代码，把需求拆成任务流程图。你改完、同意一次，看板就按先后派出去；前面的 PR 你合并后，下一批自动开始。
- **转交**：额度用完或卡住时，换另一个 agent 接着做：同样的提交和未提交文件，加一份「要求过什么、做到哪」的说明。
- **agent 自己汇报**：可选的 hook 和 MCP 服务让每个对话自己上报状态、把任务归到需求、给没标题的任务起名、认领没人
  做的活。
- **进度页和文档**：每个任务可以有进度页（设计稿与实际页面的截图对比、实时页面、测试报告）；磁盘上的 Markdown 和
  HTML 文档可以浏览，并能关联到任务。
- **中英文**：默认英文，在「设置 › 外观 › 语言」里切换；命令行、发给 agent 的提示和 MCP 工具说明跟着同一个设置。
- **两套皮肤**：Material（默认，`material3`）和经典（`board-v2`）；浅色、深色或跟随系统。
- **不打扰**：由 hook 按需启动，空闲 10 分钟自动退出；出了问题跑 `bin/hub doctor`。所有端口只开在 `127.0.0.1`。

## 快速开始

macOS 或 Linux，装有 Python ≥ 3.11（只用标准库）：

```sh
curl -fsSL https://raw.githubusercontent.com/iosyyy/agent-hub/main/install.sh | sh
```

它会下载最新的发布包、核对校验和，装到 `~/.local/share/agent-hub/<版本>/`，然后在 <http://127.0.0.1:18800> 启动。再跑一次就是更新。
它不会动你的 agent 配置。可选：`git`、`gh`（PR 和 CI 状态）、Claude Code 和 / 或 Codex 命令行。

### 从源码安装

另外需要 Node ≥ 22 和 pnpm ≥ 10 来构建前端。

```sh
git clone https://github.com/iosyyy/agent-hub && cd agent-hub
pnpm install
bin/hub install        # 构建前端，把这份代码复制到 ~/.local/share/agent-hub/<版本>/
bin/hub ensure         # 没在跑就启动，打印地址
```

打开 <http://127.0.0.1:18800>，在「设置 › 外观 › 语言」里选「中文」（或者在配置文件里写 `"ui": {"lang": "zh"}`）。
`bin/hub install --skin board-v2` 换另一套皮肤；装了新版本后，`bin/hub ensure` 会在空闲时换到新构建。

## 让 agent 自己汇报

没有 hook 时，看板从对话文件推断每个对话的状态。装上以后，每个 Claude Code / Codex 对话会自己上报状态（在跑 / 等你 /
完成），把任务归到需求，给没标题的任务起个简短标题，还能读看板、认领任务。

```sh
bin/hub agents install --claude --codex --dry-run   # 列出每个文件的改动和要跑的命令，什么都不写
bin/hub agents install --claude --codex             # 先备份，再加 hook 和 MCP 服务
bin/hub agents check                                # 配好了没有？每个 agent 最近一次上报是什么时候？
bin/hub agents uninstall                            # 只删 Agent Hub 自己加的条目
```

同样的检查也有页面：**接入检查**（`/setup`）列出每个 agent 的 hook、MCP 和命令行，以及看板本身的状态；「安装」按钮会先列出要改的
文件，确认后才写。

写到哪里：

| Agent       | Hook                                                                                                                                     | MCP 服务                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/settings.json`：SessionStart、UserPromptSubmit、PostToolUse、Stop、SubagentStop、Notification、SessionEnd                     | `claude mcp add -s user agent-hub -- python3 <hub> mcp`（Claude 自己存进 `~/.claude.json`） |
| Codex       | `$CODEX_HOME/hooks.json`（默认 `~/.codex`）：SessionStart、UserPromptSubmit、PermissionRequest、PostToolUse、Stop、Interrupt、SessionEnd | `$CODEX_HOME/config.toml` 里的 `[mcp_servers.agent-hub]`                                    |
| Antigravity | 自己的插件 `~/.gemini/config/plugins/agent-hub/hooks.json`：SessionStart、PreInvocation、PostToolUse、Stop                               | 插件的 `mcp_config.json`；已有名为 `agent-hub` 的服务时不再加                               |
| Gemini CLI  | `~/.gemini/settings.json`（文件存在时）：SessionStart、BeforeAgent、AfterTool、AfterAgent、Notification、SessionEnd                      | 同一文件里的 `mcpServers.agent-hub`                                                         |

- 每条 hook 命令都以 `2>/dev/null || true` 结尾，最多几秒，看板停了或坏了也不会卡住 agent；看板不在时上报先存下，
  之后补发。用户输入只保留前 200 个字符和一个哈希。改文件前会先备份成 `<文件>.agent-hub-backup-<时间>`。
- **Codex 的信任和批准**：Codex 问是否信任某个项目目录时，信任你希望 agent 汇报的那些目录。Codex 还会在每次没有
  预先批准的 MCP 工具调用前问你；`install` 只把只读工具和 agent 自己的汇报标成预先批准
  （`whoami`、`board_overview`、`list_tasks`、`get_task`、`claim_task`、`set_status`、`link_requirement`、`set_meta`
  等，写成 `[mcp_servers.agent-hub.tools.<工具>] approval_mode = "approve"`）。派发运行、批准和改任务仍然会问你。
- hook 需要 Codex ≥ 0.179（`[features] hooks = true`，默认开启）；关掉时 `agents check` 会提醒。
- **Antigravity 和 Gemini CLI** 不在默认范围里：加 `--antigravity` 和 / 或 `--gemini`（先跑
  `bin/hub agents install --antigravity --dry-run`），装完重启 Antigravity。如果 Antigravity 的设置迁移把 Claude Code
  的 hook 复制成了 `claude-agent-hub` 组，`agents check` 会指出来：它把 Antigravity 对话当成 Claude 上报，还丢掉看板的
  提示。`--replace-migrated` 只删这一组（先备份）。Antigravity 对话在聊天页只读跟随，要继续请回到 Antigravity。
- 没有 MCP 时 agent 也能用命令行：`hub claim --requirement "<标题>"`、`hub status --text "<一句话>"`、
  `hub meta --task HUB-1 --title "<标题>" --category frontend --priority high`、`hub release --session <id>`。

你在看板上手动做的选择，永远优先于 agent 的上报。

## 配置

配置在 `~/.claude/live-hub/config.json`（数据目录，可用 `$AGENT_HUB_DATA` 换位置），只写你要改的项，其余沿用
[`config/defaults.json`](config/defaults.json)；常用的几项在设置页就能改。

```json
{
  "ui": { "lang": "zh", "skin": "material3" },
  "spaces": [{ "key": "SHOP", "name": "Shop", "color": "#579dff", "repos": ["~/code/shop-*"] }],
  "ticket_prefixes": ["SHOP", "OPS"],
  "repos": { "shop-web": { "short": "web", "github": "acme/shop-web", "side": "frontend" } },
  "docs": { "roots": ["~/notes", "@progress", "@repos"] },
  "dispatch": {
    "budget_usd": 3,
    "max_budget_usd": 20,
    "caps": { "global": 2, "per_repo_writer": 1 }
  }
}
```

| 键                    | 作用                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------- |
| `ui.lang`             | `"en"`（默认）或 `"zh"`：界面、命令行、发给 agent 的提示、MCP 工具说明、派发用的提示词 |
| `ui.skin`             | `"material3"`（默认）或 `"board-v2"`                                                   |
| `spaces`              | 把仓库并成空间（按检出路径匹配通配，先匹配先得）；没配的仓库各自成一个空间             |
| `ticket_prefixes`     | 标题、分支或 PR 里出现这些单号（`SHOP-123`）时，相关对话归成同一个任务                 |
| `repos.<名字>`        | 每个仓库的简称、GitHub 路径、前后端（`frontend` / `backend`）、本地路径和工作区脚本    |
| `docs.roots`          | 原地搜索 `.md` / `.html` / `.txt` 的目录；`@progress` 和 `@repos` 是自动的             |
| `board.stuck_minutes` | 运行中的任务多少分钟没有动静就标成「可能卡住」（默认 30）                              |
| `dispatch.budget_usd` | 每次运行 / 对话的默认预算上限（美元，`null` = 不限）；`max_budget_usd` 是最高值        |
| `switches.*`          | 可选行为（通知、提示音、自动派发），默认全关                                           |

会让看板运行程序或复制文件的字段（`editor`、`terminal_app`、仓库脚本、`extra_args`、`mcp_config`）只能在这个文件里
改，接口改不了。

## 工作原理

```
对话记录 ─────► 发现 ─────► 归类 ─────► SQLite ─────► 看板接口 ─────► 网页
(Claude Desktop、 (只读白名单   (单号、派生树、 (任务、运行、   (127.0.0.1:     (Next.js
 CLI、Codex、      字段)        分支、PR)       文档、认领)     18800)          静态导出)
 进度目录)
                               hook / MCP ──► agent 自己的上报优先于推断
```

1. **发现**：读 Claude Desktop、Claude Code CLI、Codex 和 Antigravity 的对话记录和进度目录，只保留白名单字段。
2. **归类**：按单号、派生树、共同的分支或 PR 把对话归成任务、把任务归到需求；hook、MCP 调用和你的手动操作优先。
3. **看板**：Python 标准库服务器 + SQLite，开在 `127.0.0.1:18800`；agent 写的页面（进度页、文档）在
   `127.0.0.1:18801` 只读、沙箱化地提供。

数据只在你自己的机器上：没有账号，没有遥测，不用 CDN（字体和组件都打包在内）。

## 目录结构

| 路径              | 内容                                                                      |
| ----------------- | ------------------------------------------------------------------------- |
| `agent_hub/`      | Python 后端：发现、归类、存储、看板、HTTP 服务、派发、MCP 服务、多语言    |
| `bin/hub`         | 命令行（`ensure`、`install`、`doctor`、`agents`、`claim`、`status` 等）   |
| `config/`         | `defaults.json` 和派发提示词（`runner-prompt.md`、`runner-prompt.zh.md`） |
| `packages/web/`   | Next.js 应用（App Router，静态导出），两种语言在 `src/i18n/`              |
| `packages/ui/`    | 支持皮肤的 React 组件、皮肤 CSS 和 Material 3 token                       |
| `shared/types.ts` | 由 `scripts/api_schema.py` 和 `agent_hub/model.py` 生成的接口类型         |
| `scripts/`        | 开发服务、类型生成、lint 工具、模拟接口（`scripts/dev/`）                 |
| `design/`         | 已确认的界面设计稿                                                        |
| `src/`、`web/`    | 第一期的统筹页和进度页模板（`/classic/`）                                 |
| `docs/`           | 接口约定和设计说明                                                        |
| `tests/`          | Python 测试                                                               |

## 开发和测试

```sh
pnpm install
pnpm dev                 # 后端 + next dev，用空闲端口（从不占 18800 / 18801）
pnpm dev --mock          # 同上，用仓库自带的虚构数据
```

在仓库根目录跑检查：

```sh
python3 -m unittest discover -s tests -t .      # Python
node scripts/ruff.mjs check                     # ruff
pnpm generate-types:check                       # shared/types.ts 是最新的
pnpm check                                      # token、web 和 ui 的 tsc、compileall
pnpm -r --no-bail run lint                      # ESLint，--max-warnings 0
pnpm --filter web test && pnpm --filter ui test # Vitest
pnpm --filter web build                         # 静态导出到 packages/web/out
cd packages/web && ./node_modules/.bin/playwright test   # 对着导出和模拟接口跑 e2e
```

测试用英文跑；中文和语言切换由 `tests/test_i18n.py`、`packages/web/src/i18n/i18n.test.ts` 和 `e2e/lang.spec.ts`
覆盖。`tests/test_no_chinese.py` 保证除语言文件外项目里没有中文。新加的界面文字写成 `t('English text')`，中文放进
`packages/web/src/i18n/zh.ts`；服务端文字写成 `tr('English text')`，中文放进 `agent_hub/i18n_zh.py`。更多见
[AGENTS.md](AGENTS.md)。

## 参与贡献

欢迎提 issue 和 PR。请先读[贡献指南](CONTRIBUTING.md)：改动保持聚焦，新逻辑配测试，提交前跑一遍上面的检查（CI 在
Linux 上跑同样的检查）。参与者都要遵守[行为准则](CODE_OF_CONDUCT.md)。安全问题请按 [SECURITY.md](SECURITY.md)
私下报告；发版见 [RELEASING.md](RELEASING.md) 和 [CHANGELOG.md](CHANGELOG.md)。

## 许可证

[MIT](LICENSE)
