## Default development workflow

Use pstack for all Hone development work. Before starting a task, read
[Hone's pstack workflow](docs/engineering/pstack.md), then load the upstream
entry point and the relevant playbook as directed there. Apply it to the current
task; do not require the operator to repeat a slash command.

`ENGINEERING_STANDARDS.md`, `DESIGN.md`, repository delivery rules, and the
operator's current authorization take precedence over upstream defaults.

## Repository rules

Delivery authority (including `DRAFT-DEFERRED`), local test-stack isolation and
production safety are in
[CLAUDE.md](CLAUDE.md). They bind every agent, not only Claude Code.
