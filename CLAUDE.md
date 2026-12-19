# Coding workflow

Use the current project contract in [`AGENTS.md`](AGENTS.md). Establish the user outcome, affected entry point, contract and smallest verification path, then implement the smallest complete change while preserving unrelated work. Reuse existing flows and dependencies. Do not add speculative behavior.

Before execution, record the fixed checks, concrete risk, expected duration and timeout, single owner, artifact and stop condition. Run only the affected focused tests and required build from [`docs/agents/development.md`](docs/agents/development.md). Reuse unchanged evidence. Report actual observations separately from static review and unobserved states.

For UI work, read [`docs/design/ui-system.md`](docs/design/ui-system.md) and identify the existing reference flow. For lifecycle or ownership changes, read the applicable active spec and ADR. Documentation-only edits need reference and instruction consistency checks, not runtime builds.

Deliver the usable authorized target and state material gaps. Present a commit plan and obtain explicit confirmation before creating a commit. Push only after separate authorization.
