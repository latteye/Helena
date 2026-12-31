# Helena

**中文** | [English](./README.en.md)

> **当前版本：`v0.3.0`** — 跨平台（**macOS / Windows / Linux**）以**项目**为核心的 AI 编程 Agent 桌面工作区。更新日志详见 [`CHANGELOG.md`](./CHANGELOG.md)。

---

## 为什么做 Helena？（“适我化”的初心）

这是一件 **“适我化”** 的作品。

市面上大多数 AI Agent 编排软件都把焦点放在 **“多 Agent / 虚拟角色（Persona）”** 上：你需要先捏一个虚拟机器人，把 Skill 绑在虚拟角色身上，而代码仓库往往独立游离在角色之外管理。

但在我的日常工程实践中，真正需要被编排的并不是“虚拟员工”，而是 **“项目（Project）”本身**：

- 一个项目往往横跨多个 Git 仓库与独立 Worktree；
- 每个项目需要组合一套可复用的 **Skills**、清晰分层的 **Instructions（全局 → 仓库 → 项目）** 以及按需启用的 **MCP 服务包**；
- 在终端里维护这套配置时，富文本/HTML 产物预览不直观，做 Code Review 又常常要在终端、Diff 工具、编辑器和浏览器之间来回切换。

因此，我创建了 Helena —— 一个彻底从**项目视角**出发的 GUI 工作区：围绕每个项目统一管理它的资产配置、Git Worktree、实时 Agent 对话、跨项目协作与内置代码评审。

> **关于名字**：**Helena** 只是我非常喜欢的一首歌名，没有复杂的缩写或隐喻。

---

## 核心理念与工作流

```text
1. 资产库管理          2. 绑定项目并应用配置        3. 实时对话与协作              4. 内置 Code Review
┌──────────────┐      ┌────────────────────┐      ┌────────────────────┐      ┌────────────────────┐
│ Skills       │      │ 选择 Skills / MCP  │      │ Copilot CLI (ACP)  │      │ Worktree Diff 视图 │
│ L1/L2/L3 指令 ├───▶ │ 映射 L2 仓库指令    ├───▶ │ 流式 MD/Mermaid/HTML├───▶ │ 一键跳至完整源码行  │
│ MCP 包       │      │ 创建独立 Worktrees │      │ 跨项目 Peer 协作    │      │ 行级评注回传 Agent │
│ 本地 Git 仓库 │      │ 安全清单式应用配置  │      │ 会话历史搜索与恢复  │      │ 转发 Diff 给协作项目│
└──────────────┘      └────────────────────┘      └────────────────────┘      └────────────────────┘
```

- **以项目为第一公民**：Skills、三层 Instructions、MCP 配置、关联仓库、Worktree、会话历史与代码评审都归属到具体项目下。
- **不强推多 Agent 角色，但支持自然协作**：你不需要管理虚拟人设；当你同时推进多个关联项目时，可以通过 **跨项目协作（Peer Collaboration）** 让不同项目的 Agent 在可控的隐私授权下互相观察状态或传递任务。
- **安全可逆的本地同步**：配置通过显式 **应用配置（Apply）** 同步到项目工作目录，内置清单追踪与冲突检测，绝不静默覆盖用户已有的非托管文件。

---

## 功能详解

### 1. 以项目为中心的配置与资产库
- **Skills 技能库**
  - 支持 **双模式批量导入**（递归目录扫描 / GNU Stow 风格包与 Bundle 扫描），导入为便携的本地资产库。
  - 内置 `SKILL.md` 实时编辑，以及技能包内附带脚本/文档的只读预览。
- **三层指令体系（L1 → L2 → L3）**
  - **L1 全局指令（Global）**：跨项目通用的工程规范与编码准则。
  - **L2 仓库指令（Repository）**：随项目绑定的代码仓库自动映射，不用每次手动勾选。
  - **L3 项目指令（Project）**：最高优先级的项目专属约束与背景说明，支持直接导入本地 `.md` 文件。
  - 提供 **编辑 / 分屏 / 预览** 三态 Markdown 编辑器，并可在项目页随时 **预览生效指令栈（Effective Instruction Stack）**，清楚看到当前项目究竟生效了哪些层级的指令。
- **MCP 包管理**
  - 统一管理可复用的 MCP Server 包（支持 JSON / stdio / HTTP 配置），按项目勾选后通过清单机制安全合并到项目的 `.github/mcp.json`，保留已有非托管配置。
- **仓库目录与独立 Worktree**
  - 登记本地 Git 仓库并实时探测健康状态（当前分支、默认分支识别、脏工作区检测）。
  - 为每个项目按需创建或复用独立的 Git Worktree，互不干扰源仓库的检出状态与本地修改。
- **接入现有工作区（Adoption Wizard）**
  - 一键打开已存在的项目目录，自动发现其中的 `ai-project.json`、Skills、三层 Instructions 与 Git Worktree，无痛纳入 Helena 管理。

### 2. 实时 Agent 对话工作区（GitHub Copilot CLI via ACP）
> 当前版本聚焦深度打磨 **GitHub Copilot CLI（ACP 协议）**，后续再视实际需要决定是否扩展其他 Agent。

- **单项目多标签页并行工作台（Multi-Tab Workspace）**
  - 同一个项目下可同时打开多个标签页并行推进不同任务：每个标签页拥有独立的 **ACP Agent 会话**、独立的 **Code Review 窗口** 与独立的 **内嵌终端作用域**，切换标签页不丢失上下文与终端进程。
  - 支持右键菜单或双击内联重命名标签页；支持快捷键 **`Cmd/Ctrl+T` 新建标签页**、**`Cmd/Ctrl+W` 关闭当前标签页（关闭前强制二次确认，防止误关多标签）**，窗口关闭调整为 `Cmd+Shift+W`。
- **灵活的富内容流式展现**
  - 完整流式 Markdown 渲染、多语言语法高亮代码块、**Mermaid 流程图/架构图** 渲染。
  - 支持在对话流中直接嵌入 **沙盒隔离的交互式 HTML 产物预览**（带全屏弹窗查看），解决终端下无法直接展示富交互内容的问题。
- **高效输入框、快捷模型切换与多账号支持**
  - `/slash` 斜杠命令与已选 Skill 自动补全、`@file` 工作区文件引用、截图与文件附件上传；适配 CJK 中文输入法回车上屏防误发送。
  - 输入框底部常驻显示当前 **模型（Model）** 与 **思考深度（Thinking Effort）** 并支持点击快速切换；内置 Copilot 账号 **用量/配额（Usage / Quota）** 面板，支持 **多 GitHub Copilot 账号切换**（全局默认 + 单项目独立覆盖 + 对话中即时切换）。
  - 无硬性 10 分钟超时截断的长任务 ACP 执行机制，支持在 Agent 运行时排入后续提示词（Follow-up Queue），每条消息均支持自由选区与一键复制。
- **内嵌 PTY 终端与跨平台外部终端配置**
  - 内置基于 `portable-pty` + `xterm.js` 的交互式终端，自适应布局：仅对话模式下占右侧一半，分屏/Code Review 模式下停靠在代码评审下方并支持拖拽调节比例。
  - 设置页提供按操作系统适配的外部终端选择（macOS 支持系统终端 / Kitty / iTerm2，并预留 Windows / Linux 终端扩展模型）。
- **会话历史、断点恢复与跨项目搜索**
  - 本地缓存预览瞬时打开，针对超长对话优化了流式 `session/load` 恢复机制。
  - 支持会话内查找（`Cmd/Ctrl+F`）以及 **跨项目历史会话全文搜索**。
- **跨项目协作（Peer Collaboration）与 Attention Inbox**
  - 每个项目可独立配置隐私策略（`allow_observe` 允许被观察 / `allow_message` 允许接收协作消息）。
  - 自动挂载本地 Peer Bridge MCP，让运行中的项目 Agent 可以直接查询兄弟项目进度、注入上下文或发起跨项目协作请求；重要等待与通知统一汇总到 **Attention Inbox**，点击可直达对应项目与标签页。

### 3. 内置 Git Code Review
- **多模式 Diff 查看**：按项目下的仓库/Worktree 随时查看未暂存更改、已暂存更改或相对 `main`/`master` 的完整分支差异，支持 **Unified（单栏）** 与 **Split（双栏对比）** 视图，并可按需展开折叠的上下文行。
- **从差异一键跳至完整源码**：阅读 Diff 时点击任意代码块即可直接定位到完整语法高亮源文件的对应行，无需再切去外部工具。
- **行级评审评注队列**：支持对单行或连续多行添加 Review Comment，积攒完毕后 **一键打包发送给当前项目的 Agent 修复**，或将特定文件 Diff 转发给协作项目。
- **GitHub PR 状态与双向 Review 同步（`gh` CLI）**：支持为仓库配置 HTTPS 远程地址（可从 `.git/config` 自动识别），自动探测本机 `gh` 已登录的 github.com / GitHub Enterprise 站点；实时展示当前分支 PR 的 **自动化检查（CI Checks）** 与 **人工审批（Human Reviews）** 状态（支持自定义待审批刷新间隔，已合并 PR 零轮询），并可在 Diff 行内直接查看/回复/Resolve 远程 PR Review 线程、发表 PR 讨论或提交完整 PR Review（Comment / Approve / Request Changes）。

### 4. 界面与使用体验
- **17 套精选深色与浅色主题**（Helena、Catppuccin、Tokyo Night、Dracula、Rosé Pine、Gruvbox、One、Nord、Everforest、Solarized 等），零闪烁启动。
- **全局命令面板**（`Cmd/Ctrl+K`）、**全局界面缩放**（`Cmd/Ctrl +` / `-` / `0`）、可拖拽调整的分栏与输入框高度。
- **系统级快捷操作**（在 Finder/资源管理器中显示、在终端或 IDE 中打开目录），完整支持 **中文 / English** 双语切换。

---

## 技术架构

Helena 基于 **Tauri v2** 构建（Rust 核心引擎 + 系统原生 WebView，跨平台、低内存占用）：

- `crates/helena-core` — 纯 Rust 核心库，负责本地资产库存储、`ai-config` 导入器、跨平台安全同步引擎、Git Worktree 与 Diff 引擎，以及模块化的 ACP 运行时（`acp/{mod,types,process,protocol,history,quota,accounts,peer_bridge}.rs`）。
- `src-tauri` — 轻量级 Tauri v2 桌面桥接层，提供强类型 IPC 命令、内嵌 PTY 终端管理器（`terminal.rs`）、原生菜单快捷键与系统对话框。
- `src` — React 19 + TypeScript + Tailwind CSS v4 + Vite 桌面前端界面。

---

## 本地开发与构建

### 环境依赖
- Rust（stable）
- Node.js 20+
- Git
- 已安装并在 `PATH` 中可用的 GitHub Copilot CLI（`copilot`），用于实时 ACP 对话工作区
- 各操作系统所需的 [Tauri v2 系统 WebView 依赖](https://v2.tauri.app/start/prerequisites/)

### 运行与验证

```bash
npm install
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
npm run tauri dev
```

### 打包 macOS 发行版

> 目前官方仅提供 **macOS** 打包版本（`.app` / `.dmg`）；底层基于跨平台 Tauri v2 / Rust 构建，如需 Windows 或 Linux 安装包可自行在对应平台从源码构建。

```bash
npm run tauri:build
```

打包产物位于 `target/release/bundle/macos/` 与 `target/release/bundle/dmg/`（`tauri:build` 会自动启用 `--remap-path-prefix` 脱敏本机构建路径）。

---

## 贡献与 PR 说明

非常欢迎提交 Issue、建议和 Pull Request！

同时希望提前说明：因为 Helena 的核心定位是一款 **“适我化”** 的个人工作流作品，功能取舍和交互细节会优先贴合我自身的工程习惯——因此 **是否合入 PR 将由我最终决定**。

如果你希望朝着不同的方向演进，也非常欢迎在遵循开源协议的前提下自由 Fork，打造属于你的“适你化”版本。

---

## 开源协议

本项目基于 **MIT + NO CLAUDE License (MITNC-1.0)**（`LicenseRef-MITNC-1.0`）发布，完整条款请参阅 [`LICENSE`](./LICENSE)。

