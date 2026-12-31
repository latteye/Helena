# Changelog

All notable changes to **Helena** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.3.0] - 2026-12-31

### Added
- **Multi-Tab Workspace per Project**:
  - Open multiple independent tabs inside the same project to run parallel Copilot Agent sessions on different tasks simultaneously.
  - Every tab maintains its own isolated **ACP Agent session** (with separate session cache), independent **Code Review** pane, independent **Embedded Terminal** scope, draft text, and layout state.
  - Support tab **right-click context menu** (Rename / New Tab / Close Tab) as well as double-click inline rename, live status dot, permission badge, and Review/Terminal indicators.
  - Native macOS menu & cross-platform shortcuts: `Cmd+T` / `Ctrl+T` creates a new tab; `Cmd+W` / `Ctrl+W` triggers **Close Tab** with a **mandatory confirmation modal** (warning when an Agent turn is active or an embedded terminal is open), while `Cmd+Shift+W` closes the window.
- **Embedded PTY Terminal & OS-Aware External Terminal Settings**:
  - Full interactive PTY terminal powered by `portable-pty` + `xterm.js` right inside the Workspace.
  - Smart adaptive layout: occupies the right half in Chat-only mode, and stacks cleanly underneath Code Review in Split/Review mode (with draggable split dividers).
  - OS-aware external terminal selector in Settings (macOS: System Terminal / Kitty / iTerm2, with extensible platform-specific presets for Windows and Linux).
- **GitHub Copilot Account Switching (Global & Per-Project)**:
  - Switch between multiple authenticated GitHub Copilot CLI accounts globally in Settings, per-project in Project Config, or inline from the Workspace composer control bar.
  - Per-project account override with automatic quota probing and live session account reconciliation.
- **Always-Visible Quick Model & Thinking Effort Switcher**:
  - Displays the active **Model** and **Thinking Effort** right next to the Copilot CLI version in the composer footer, with click-to-switch popovers (including model search) that work both before starting and during live sessions.

### Fixed
- **ACP Long-Running Turn Timeout (`session/prompt` 600s limit)**:
  - Removed the artificial 10-minute wall-clock cap on interactive `session/prompt` calls (aligning with ACP v1 semantics where one prompt turn may span long tool runs and sub-agents), paused idle timers while awaiting user permission approval, and added automatic `session/cancel` on bounded-call timeouts.
- **Chinese / CJK IME Enter Key Handling**:
  - Prevented macOS WKWebView from accidentally submitting the prompt (or prematurely committing a tab rename) when pressing `Enter` to commit Latin/English text inside an active CJK IME session.
- **Light Theme Contrast for Violet / Purple / Cyan Semantics**:
  - Added high-contrast light-theme color token mappings for `violet`, `purple`, and `cyan` so the selected Thinking Effort item and PR `Merged` badge remain sharp and readable across all light themes.

---

## [0.2.0] - 2026-12-31

### Added
- **GitHub PR Status & Bidirectional Review Sync (`gh` CLI)**:
  - Configure repository HTTPS remote URLs (auto-detected from `.git/config`) and probe authenticated `gh` hosts across `github.com` and GitHub Enterprise.
  - Live **Automated Checks (CI)** vs. **Human Reviews** status bar with configurable pending-review polling and zero polling on merged PRs.
  - Read, reply, resolve/unresolve remote PR review threads, post PR comments, and submit full PR reviews (`COMMENT` / `APPROVE` / `REQUEST_CHANGES`) inline from the Code Review diff view.
- **Stripped & Path-Remapped Release Builds**:
  - Added `scripts/tauri-build.mjs` and release profile stripping (`strip = true`, `debug = false`, `--remap-path-prefix`) to ensure release binaries do not embed local host filesystem paths.
- **macOS GitHub Actions Release Pipeline**:
  - Automated `aarch64-apple-darwin` and `x86_64-apple-darwin` release build workflow.

---

## [0.1.0-beta.1] - 2026-12-31

### Added
- Initial project-centric Helena desktop workspace built with **Tauri v2**, **Rust**, and **React 19 + TypeScript + Tailwind CSS v4**.
- Portable Asset Library for **Skills** (two-mode batch import + editor), **3-Layer Instructions (Global → Repository → Project)** with Effective Stack Preview, **MCP Packages**, and **Local Git Repositories** with isolated per-project **Worktrees**.
- **Open Existing Workspace (Adoption Wizard)** for discovering and adopting existing `ai-project.json` project folders safely.
- Live **GitHub Copilot CLI (ACP)** workspace with streaming Markdown, Mermaid diagrams, sandboxed HTML artifact previews, `/slash` & `@file` completion, attachments, session history resume, cross-project search, **Peer Collaboration (Peer Bridge MCP)**, and **Attention Inbox**.
- Built-in **Git Code Review** (Unified/Split diff, expand hidden context, one-click jump to full source line, inline review comment queue).
- **17 Dark & Light Themes**, Global Command Palette (`Cmd/Ctrl+K`), UI Zoom, and bilingual **EN / 中文** interface.
