<p align="center">
  <img src="./src/assets/icon.png" width="64" height="64" alt="Skills Space logo">
</p>

<h1 align="center">Skills Space</h1>

<p align="center"><strong>Discover, install, and manage skills across your AI agents.</strong></p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="#download-and-update">Download v0.3.1</a> ·
  <a href="#features">Features</a> ·
  <a href="#agent-integrations">Agent integrations</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#development">Development</a>
</p>

<p align="center">
  <img src="./assets/readme/screenshot-en.jpg" width="100%" alt="Skills Space in English, showing managed skills and cross-agent installations.">
</p>

Skills Space is a desktop application for managing skills across Codex, Claude Code, Pi, Hermes, DeepSeek Harness, and other AI agents. It combines skill discovery, installation, and maintenance across global and project scopes.

## Features

| Feature | What you can do |
| --- | --- |
| **Unified management** | Manage CLI-managed and native skills across agents, with global/project scopes, sources, and installation status. |
| **Skill store** | Browse leaderboards, search skills, and read full documents, installation instructions, and repository details without cloning. |
| **Installation and sharing** | Install from Git repositories, local directories, or supported download URLs; share skills with selected agents and projects. |
| **Native skill controls** | Preserve existing directories and control enable/disable, automatic selection, manual invocation, and preloading where supported. |
| **Updates and maintenance** | Check updates and local differences, review shared removal impact, run batch actions, and install from project dependencies or supported lockfile entries. |
| **Configuration and extensions** | Manage skill directories, agent settings, DSH presets, Codex plugins, and Pi extension packages. |

Installation, updates, and removal use the original [Vercel skills CLI](https://github.com/vercel-labs/skills), keeping the installation flow aligned with upstream.

## Agent integrations

### Enhanced integration

Agent-specific management in addition to general installation and maintenance:

| Agent | Additional capabilities |
| --- | --- |
| Codex | Native skill enable/disable, local plugins and marketplaces, skill catalog budget, plugin defaults, and account tool settings. |
| Pi | Skill directories, enable/disable and invocation controls, code mode settings, and extension packages. |
| Hermes | Skill directories, project discovery and trust, enable/disable, and preload settings. |
| DeepSeek Harness (DSH) | Configuration-file and preset discovery, skill directories, and independent enable/disable and invocation policies. |

DSH enable/disable and invocation controls use a companion plugin installed through Skills Space, without modifying skill files. See the [DSH guide](./docs/specs/0012-dsh-settings-native-skills-rebuild.md) for setup and usage.

### General support

Installation and maintenance follow the agent definitions in the pinned **skills CLI 1.12.2**, including Claude Code, Cursor, Gemini CLI, GitHub Copilot, OpenCode, Windsurf, Cline, and Roo Code.

<details>
<summary>View all 75 generally supported agents</summary>

| Agent | Agent | Agent | Agent |
| --- | --- | --- | --- |
| AdaL | AiderDesk | Amp | Antigravity IDE |
| Antigravity CLI | AstrBot | Augment | Autohand Code CLI |
| Claude Code | Cline | Code Studio | CodeArts Agent |
| CodeBuddy | Codemaker | Command Code | Continue |
| Cortex Code | Crush | Cursor | Deep Agents |
| Devin for Terminal | Dexto | Droid | Eve |
| Firebender | ForgeCode | fx | Gemini CLI |
| GitHub Copilot | Goose | Grok Build | IBM Bob |
| inference.sh | Jazz | Junie | Kilo Code |
| Kimchi | Kimi Code CLI | Kiro CLI | Kode |
| Lingma | Loaf | MCPJam | MiniMax Code |
| Mistral Vibe | Moxby | Mux | Neovate |
| Ona | OpenClaw | OpenCode | OpenHands |
| Pochi | Posit Assistant | PromptScript | Qoder |
| Qoder CN | Qwen Code | Reasonix | Replit |
| Roo Code | Rovo Dev | Sarvam Code | Tabnine CLI |
| Terramind | Tinycloud | Trae | Trae CN |
| Universal | Warp | Windsurf | ZCode |
| Zed | Zencoder | Zenflow |  |

</details>

## Quick start

### Download and update

[macOS Apple Silicon](https://github.com/arch3rPro/Skills-Space/releases/download/v0.3.1/Skills-Space_0.3.1_macos-arm64.dmg) · [macOS Intel](https://github.com/arch3rPro/Skills-Space/releases/download/v0.3.1/Skills-Space_0.3.1_macos-x64.dmg) · [Windows x64](https://github.com/arch3rPro/Skills-Space/releases/download/v0.3.1/Skills-Space_0.3.1_windows-x64.exe) · [Linux x64 AppImage](https://github.com/arch3rPro/Skills-Space/releases/download/v0.3.1/Skills-Space_0.3.1_linux-x64.AppImage) · [Linux x64 DEB](https://github.com/arch3rPro/Skills-Space/releases/download/v0.3.1/Skills-Space_0.3.1_linux-x64.deb)

Upgrading from **0.3.0 or earlier**? Quit the app and download the installer for your platform. On macOS, replace the old app in Applications. If an older build fails to start after you tried a newer build, install the current release and keep your preferences.

Starting with **0.3.1**, go to **Settings → General → About → Check updates**. Supported builds verify the update signature before installation. For DEB installations, download the new package manually. [Read the 0.3.1 release notes](./docs/releases/0.3.1.md)

### Source setup

Install Node.js **22.20.0 or later**, **pnpm 11.5.0** (the repository-pinned version), Rust, and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform. Git is needed to clone the repository and work with Git sources.

```bash
git clone https://github.com/arch3rPro/Skills-Space.git
cd Skills-Space
pnpm install --frozen-lockfile
CI=false pnpm tauri dev
```

The commands above use a POSIX shell. `tauri dev` prepares the bundled CLI and starts both the frontend and desktop app.

### Usage

1. Choose **Global** or add and select a project.
2. Open **Skill store** to browse or search, or choose **Install skills** to enter a source.
3. Inspect the source, select skills and target agents, and review the installation settings.
4. Confirm, then inspect the results in your skill collection or the agent's page.

Skills Space detects Node.js automatically. If no compatible version is found, select one or start installation in **Settings → General**. Checking again does not install Node.js.

In the skill installation settings, preselect agents, choose whether to scan subdirectories, and filter skills by name. You can pick different agents for a single installation. Skills Space does not automatically apply or edit skills CLI configuration files.

## Development

The app uses **React 19, TypeScript, Vite, Tauri 2, and Rust**. Presentation lives in `src/`; filesystem, process, and native capabilities live in `src-tauri/`.

<details>
<summary>Checks and build commands</summary>

Run frontend checks and prepare the CLI resources before native tests:

```bash
pnpm stage:upstream
pnpm test:frontend-contracts
pnpm build
pnpm test:native
```

Both `pnpm tauri dev` and `pnpm tauri build --debug` use **Skills Space Test**. It starts with separate preferences, Node.js selection, translation settings and caches. Existing skills, projects on disk and agent configuration files are still shared.

Build the macOS test app:

```bash
CI=false pnpm tauri build --debug --bundles app
```

Resource staging and native tests must run sequentially. See the [development guide](./docs/agents/development.md) for platform setup, isolated test fixtures, verification scope, and packaging details.

</details>

## Documentation

- [Capability map](./docs/research/upstream-command-map.md) — supported commands, sources, and integration boundaries.
- [Roadmap](./docs/specs/0004-upstream-capability-completion-plan.md) — completed work, remaining development, and verification gaps.
- [Architecture decision](./docs/adr/0005-use-unmodified-upstream-cli.md) — why lifecycle operations use the unmodified upstream CLI.
- [Documentation index](./docs/README.md) — specifications, agent guides, design, research, and historical records.
