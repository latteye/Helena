# Helena

> **Status: `v0.1.0-beta.1`** — Cross-platform desktop workspace for project-centric AI coding agents (**macOS, Windows, Linux**).

Helena is an open-source desktop application for managing AI coding-agent environments around **projects**, not virtual personas.

Instead of scattering repositories outside your workflow or binding skills to artificial bot roles, Helena treats each **Project** as the first-class unit that brings together its Skills, layered Instructions, MCP servers, Git worktrees, live ACP agent session, and built-in Code Review.

## Key Features

### Project-Centric Configuration Library
- **Skills** — reusable agent workflows imported into a portable local library via **two-mode discovery** (Recursive folder scan & GNU Stow package/bundle scan) with inline `SKILL.md` editing and read-only inspection of bundled package files
- **Layered Instructions (L1 → L2 → L3)** — composable rules across three explicit layers with two-mode batch import, Edit/Split/Preview Markdown editing, and an **Effective Instruction Stack Preview**:
  1. **Global (L1)** — cross-project engineering standards
  2. **Repository (L2)** — automatically mapped from the repositories bound to a project
  3. **Project (L3)** — highest-precedence project-local overrides and `.md` file import
- **MCP Package Management** — manage reusable MCP server packages (JSON / stdio / HTTP), assign them per project, and apply safely into `.github/mcp.json` via manifest-backed merging
- **Repositories & Worktrees** — bind local Git repositories with live health probing (branch, default branch detection, dirty state) and isolated per-project worktree provisioning
- **Open Existing Workspace (Adoption Wizard)** — adopt an existing project directory to discover `ai-project.json`, skills, 3-layer instructions, and Git worktrees without overwriting unmanaged user files
- **Safe Apply & Clean Removal** — deterministic synchronization for GitHub Copilot CLI with manifest-backed conflict detection across macOS, Windows, and Linux

### Live Agent Workspace (GitHub Copilot CLI via ACP)
- **Streaming Rich Output** — live Markdown rendering, syntax-highlighted code blocks, **Mermaid** diagrams, and **sandboxed embedded HTML artifact previews** (with fullscreen modal)
- **Composer & Controls** — `/slash` command & skill autocomplete, `@file` workspace mentions, screenshot/file attachments, live model & reasoning-effort selector, Copilot account usage/quota view, follow-up prompt queue, and one-click message copy
- **Session History & Search** — instant cached preview, resilient streaming `session/load` resume for long sessions, in-session search (`Cmd/Ctrl+F`), and cross-project session history search
- **Cross-Project Peer Collaboration** — per-project privacy policy (`allow_observe` / `allow_message`), live peer status board, observation context injection, direct peer messaging / delegation, and an automatic local Peer Bridge MCP server so running Copilot agents can collaborate across projects

### Built-in Git Code Review
- **Worktree Diff Viewer** — inspect working tree, staged, or branch diffs against `main`/`master` per repository in unified or side-by-side split view with expandable hidden context lines
- **One-Click Jump to Full File** — jump directly from any diff hunk to the exact line in the full syntax-highlighted source file
- **Inline Review Comment Queue** — anchor comments to single lines or line ranges and send all queued feedback to the project's agent in one click, or forward a file diff to a peer project

### Developer Ergonomics
- **17 Curated Dark & Light Themes** (Helena, Catppuccin, Tokyo Night, Dracula, Rosé Pine, Gruvbox, One, Nord, Everforest, Solarized)
- **Global Command Palette** (`Cmd/Ctrl+K`), **UI Zoom** (`Cmd/Ctrl +` / `-` / `0`), draggable split & composer panes, OS quick actions (Reveal in Finder/Explorer, Open in Terminal/IDE), and **English / Chinese (EN/ZH)** localization

## Architecture

Helena is built with **Tauri v2** (Rust core + native system WebView):

- `crates/helena-core` — pure Rust library owning the library store, `ai-config` importer, cross-platform sync engine, Git worktree & diff engine, and modular ACP runtime (`acp/{mod,types,process,protocol,history,quota,peer_bridge}.rs`)
- `src-tauri` — thin Tauri v2 desktop bridge exposing typed IPC commands and native dialogs
- `src` — React 19 + TypeScript + Tailwind CSS v4 + Vite desktop UI

## Development

Prerequisites:
- Rust (stable)
- Node.js 20+
- Git
- GitHub Copilot CLI (`copilot`) on `PATH` for live ACP workspace sessions
- Platform WebView dependencies required by [Tauri v2](https://v2.tauri.app/start/prerequisites/)

```bash
npm install
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
npm run tauri dev
```

To build a release bundle for your platform:

```bash
npm run tauri build
```

## License

Licensed under the **MIT + NO CLAUDE License (MITNC-1.0)** (`LicenseRef-MITNC-1.0`). See [`LICENSE`](./LICENSE) for full terms.
