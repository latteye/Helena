# Helena

[中文](./README.md) | **English**

> **Status: `v0.3.0`** — Cross-platform (**macOS, Windows, Linux**) desktop workspace for project-centric AI coding agents. See [`CHANGELOG.md`](./CHANGELOG.md) for full release notes.

---

## Why Helena? (A Personal, Made-for-Myself Tool)

Helena is an opinionated, **made-for-myself** ("适我化") tool.

Most AI agent orchestration apps on the market focus heavily on **multi-agent orchestration and virtual personas**: you define artificial bot roles, bind skills to those personas, and manage code repositories somewhere off to the side.

In my own day-to-day engineering workflow, what actually needs orchestration is not a roster of virtual personas, but the **Project** itself:

- A single project often spans multiple Git repositories and isolated worktrees.
- Each project needs its own composable set of **Skills**, clearly layered **Instructions (Global → Repository → Project)**, and project-scoped **MCP server packages**.
- Managing all of this from the terminal falls short when you want rich Markdown / Mermaid / interactive HTML previews in-stream, or want to review diffs across worktrees without constantly jumping between terminals, diff viewers, editors, and browsers.

So I built Helena — a GUI workspace designed strictly around **projects**, bringing configuration, Git worktrees, live ACP agent conversations, cross-project collaboration, and built-in Code Review under one roof.

> **About the name**: **Helena** is simply the title of a song I really like — no hidden acronym or metaphor.

---

## Philosophy & Workflow

```text
1. Asset Library       2. Project Binding & Apply   3. Live Session & Peers       4. Built-in Code Review
┌──────────────┐      ┌────────────────────┐      ┌────────────────────┐      ┌────────────────────┐
│ Skills       │      │ Pick Skills & MCPs │      │ Copilot CLI (ACP)  │      │ Worktree Diff View │
│ L1/L2/L3     ├───▶ │ Auto-map L2 rules  ├───▶ │ Stream MD/HTML/Diag├───▶ │ Jump to Full File  │
│ MCP Packages │      │ Isolated Worktrees │      │ Peer Collaboration │      │ Inline Comments    │
│ Local Repos  │      │ Safe Manifest Sync │      │ Search & Resume    │      │ Forward Diffs      │
└──────────────┘      └────────────────────┘      └────────────────────┘      └────────────────────┘
```

- **Projects as first-class citizens**: Skills, layered instructions, MCP packages, bound repositories, worktrees, conversation history, and code review all belong to the project.
- **No forced multi-agent personas — natural peer collaboration instead**: You never have to invent virtual roles. When working across related projects, **Peer Collaboration** lets project agents observe or message one another under explicit per-project privacy controls.
- **Safe, reversible synchronization**: Applying a project's configuration is deterministic and manifest-backed with conflict detection, ensuring unmanaged user files are never silently overwritten.

---

## Key Features

### 1. Project-Centric Configuration & Asset Library
- **Skills Library**
  - **Two-mode batch import** (Recursive folder scan & GNU Stow package/bundle scan) into a portable local library.
  - Inline `SKILL.md` editing plus read-only inspection of bundled scripts and supporting files.
- **Three-Layer Instruction Stack (L1 → L2 → L3)**
  - **Global (L1)** — cross-project engineering standards and conventions.
  - **Repository (L2)** — automatically mapped from the Git repositories bound to a project.
  - **Project (L3)** — highest-precedence project-local overrides, including direct `.md` file import.
  - Edit / Split / Preview Markdown editor and an **Effective Instruction Stack Preview** so you can inspect the exact active instructions for any project at a glance.
- **MCP Package Management**
  - Manage reusable MCP server packages (JSON / stdio / HTTP), assign them per project, and merge safely into `.github/mcp.json` using manifest tracking without disturbing existing unmanaged entries.
- **Repositories & Isolated Worktrees**
  - Register local Git repositories with live health probing (current branch, default branch detection, dirty state).
  - Provision or reuse isolated per-project Git worktrees without touching your source checkout or local edits.
- **Open Existing Workspace (Adoption Wizard)**
  - Adopt an existing project directory to automatically discover `ai-project.json`, skills, 3-layer instructions, and Git worktrees without overwriting unmanaged files.

### 2. Live Agent Workspace (GitHub Copilot CLI via ACP)
> Helena currently focuses on deep integration with **GitHub Copilot CLI via ACP**; additional agents may be considered later if needed.

- **Multi-Tab Workspace per Project**
  - Run multiple independent tabs inside the same project for concurrent tasks — each tab has its own isolated **ACP Agent session**, independent **Code Review** pane, and independent **Embedded Terminal** scope without losing state when switching tabs.
  - Right-click context menu or double-click inline rename; keyboard shortcuts **`Cmd/Ctrl+T`** to create a new tab and **`Cmd/Ctrl+W`** to close the active tab with a **mandatory confirmation dialog** (`Cmd+Shift+W` closes the window on macOS).
- **Streaming Rich Output**
  - Real-time Markdown rendering, syntax-highlighted code blocks, and **Mermaid** diagrams.
  - **Sandboxed embedded HTML artifact previews** (with fullscreen modal) directly inside the message stream.
- **Composer, Quick Switcher & Multi-Account Support**
  - `/slash` command & skill autocomplete, `@file` workspace mentions, screenshot/file attachments, and CJK IME-safe Enter handling.
  - Always-visible **Model** and **Thinking Effort** indicators in the composer footer with one-click switching, built-in Copilot **Usage / Quota** panel, and **Multi-Account Switching** (global default, per-project override, and inline workspace switching).
  - Uncapped long-running ACP prompt turns, follow-up prompt queue while running, free text selection, and one-click full-message copy.
- **Embedded PTY Terminal & OS-Aware External Terminal Settings**
  - Built-in interactive PTY terminal (`portable-pty` + `xterm.js`) with adaptive layout: takes the right half in Chat-only mode, or docks beneath Code Review in Split/Review mode with resizable dividers.
  - OS-aware external terminal picker in Settings (macOS: System Default / Kitty / iTerm2, structured for Windows and Linux presets).
- **Session History, Resilient Resume & Search**
  - Instant cached history preview and resilient streaming `session/load` resume tuned for long sessions.
  - In-session search (`Cmd/Ctrl+F`) and **cross-project session history search**.
- **Cross-Project Peer Collaboration & Attention Inbox**
  - Explicit per-project privacy controls (`allow_observe` / `allow_message`).
  - Automatic local **Peer Bridge MCP** server so running Copilot agents can inspect peer status, inject context, or delegate tasks across projects, with important requests surfaced in the **Attention Inbox** and deep-linking directly to the target project tab.

### 3. Built-in Git Code Review
- **Worktree Diff Viewer**: Inspect working tree, staged, or branch diffs against `main`/`master` per repository in **Unified** or side-by-side **Split** view, with expandable hidden context lines.
- **One-Click Jump to Full File**: Jump directly from any diff hunk to the exact line in the full syntax-highlighted source file without leaving Helena.
- **Inline Review Comment Queue**: Anchor review comments to single lines or line ranges and send all queued feedback to the project's agent in one click — or forward a file diff to a peer project.
- **GitHub PR Status & Bidirectional Review Sync (`gh` CLI)**: Configure HTTPS remote URLs per repository (auto-detected from `.git/config`), probe authenticated `gh` hosts across github.com and GitHub Enterprise, inspect live **Automated Checks** vs. **Human Reviews** with configurable pending-review polling (zero polling on merged PRs), and read, reply, resolve/unresolve, comment, or submit full PR reviews (`COMMENT` / `APPROVE` / `REQUEST_CHANGES`) inline without leaving Helena.

### 4. Developer Ergonomics
- **17 Curated Dark & Light Themes** (Helena, Catppuccin, Tokyo Night, Dracula, Rosé Pine, Gruvbox, One, Nord, Everforest, Solarized) with zero-flash startup.
- **Global Command Palette** (`Cmd/Ctrl+K`), **UI Zoom** (`Cmd/Ctrl +` / `-` / `0`), draggable split & composer panes.
- **OS Quick Actions** (Reveal in Finder/Explorer, Open in Terminal/IDE) and full **English / Chinese (EN/ZH)** localization.

---

## Architecture

Helena is built with **Tauri v2** (Rust core + native system WebView):

- `crates/helena-core` — pure Rust library owning the library store, `ai-config` importer, cross-platform sync engine, Git worktree & diff engine, and modular ACP runtime (`acp/{mod,types,process,protocol,history,quota,accounts,peer_bridge}.rs`).
- `src-tauri` — thin Tauri v2 desktop bridge exposing typed IPC commands, embedded PTY terminal manager (`terminal.rs`), native menu shortcuts, and system dialogs.
- `src` — React 19 + TypeScript + Tailwind CSS v4 + Vite desktop UI.

---

## Development

### Prerequisites
- Rust (stable)
- Node.js 20+
- Git
- GitHub Copilot CLI (`copilot`) on `PATH` for live ACP workspace sessions
- Platform WebView dependencies required by [Tauri v2](https://v2.tauri.app/start/prerequisites/)

### Run & Verify

```bash
npm install
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
npm run tauri dev
```

### Build macOS Release Bundle

> Prebuilt release bundles currently target **macOS only** (`.app` / `.dmg`). Because Helena is built on cross-platform Tauri v2 / Rust, Windows and Linux users can still build from source on their own machine if desired.

```bash
npm run tauri:build
```

Bundles are output to `target/release/bundle/macos/` and `target/release/bundle/dmg/` (`tauri:build` automatically applies `--remap-path-prefix` to strip host build paths).

---

## Contributing & Pull Requests

Issues, feedback, and Pull Requests are very welcome!

Please keep in mind that because Helena is built as an opinionated, **made-for-myself** tool tailored to my own project workflow, **I reserve final discretion on whether a PR is merged**.

If you want to take Helena in a different direction, you are warmly encouraged to fork it under the license and make it your own.

---

## License

Licensed under the **MIT + NO CLAUDE License (MITNC-1.0)** (`LicenseRef-MITNC-1.0`). See [`LICENSE`](./LICENSE) for full terms.
