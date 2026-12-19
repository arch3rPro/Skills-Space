# Skills Space

Skills Space is a Tauri desktop client for managing skills with the pinned upstream `skills` CLI. UI and presentation live in `src/`. OS, filesystem, process and credential operations live in `src-tauri/`. The shipped CLI stays unmodified. Secrets use the OS credential store. The release supports local global and project scopes.

## Work boundaries

- Preserve unrelated working-tree changes. Develop on `main` in `arch3rPro/Skills-Space`.
- Keep the DSH companion version unchanged unless the user explicitly asks for a version change. When shared skill behavior changes, inspect the companion flow and keep applicable behavior aligned.
- Reuse the closest existing user flow. UI changes require an authorized UI scope and the design baseline in [`docs/design/ui-system.md`](docs/design/ui-system.md). Keep product copy focused on user action, state and impact.
- Do not commit or push without explicit user confirmation. Do not add speculative abstractions, fallback systems or tests that only mirror implementation.
- Use `~` only for displayed HOME paths. Keep absolute paths for execution and persistence.

## Verification

Select the smallest checks that establish the changed outcome. Record the changed outcome, actual risk, command owner, timeout, artifact and stop condition before execution. Do not expand the checklist for reassurance. Reuse valid evidence and distinguish passed, blocked and unobserved states.

- Documentation and instruction edits need reference and consistency checks. They do not need application builds.
- Frontend changes use `pnpm build`. Tauri or Rust changes use `CI=false pnpm tauri build --debug --bundles app`.
- Lifecycle, persistence, CLI and packaging changes use the affected focused tests with isolated test data. `pnpm test:native` is the default native suite when native coverage is required.
- Keep one build owner and one needed artifact. Stop when the selected checks pass and material defects are resolved.

Executable checks and current contracts are indexed in [`docs/README.md`](docs/README.md) and [`docs/agents/development.md`](docs/agents/development.md). Product requirements belong in `docs/specs/`. Durable architecture decisions belong in `docs/adr/`. Domain vocabulary belongs in [`CONTEXT.md`](CONTEXT.md).
