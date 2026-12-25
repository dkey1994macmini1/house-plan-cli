# Project registry and single multi-project serve process

## Status
Accepted (implemented)

## Date
2026-12-25

## Related ADRs
0002-project-version-history-and-safe-revert

## Context

The owner runs one live review service (`comments serve`) behind a single nginx/cloudflared host and port, currently bound to one plan and one comments sidecar. The owner wants to switch between multiple projects in the viewer, keep each project's own attached agent and watcher configuration, and preserve the live service and its existing single-plan data while adding that capability.

Constraints driving the choice:

- Zero new runtime dependencies; the viewer remains self-contained inline HTML/CSS/JS.
- Existing `comments serve --plan FILE` and all comments CLI commands must keep working for the current live deployment and existing sidecar data.
- The loopback-only security boundary, Host/Origin checks, asset allowlist and confined writes must stay intact.
- The CLI executes explicit decisions; it does not launch or supervise LLM agent processes.
- One public URL/port and desktop plus mobile viewer behavior must be preserved.

## Decision

Projects are declared in one explicit JSON registry file (configurable with `--registry`, defaulting under the user's local house-plan data directory). Each project has a stable slug, display name, plan path, optional comments path, per-project attached-agent metadata (label and optional instructions used in the viewer and Copy prompt) and per-project watcher settings (preferred register port, cursor file path, optional webhook settings). The registry only references existing plan/sidecar files; it never moves or rewrites them and is saved atomically.

One registry-aware `comments serve --registry FILE [--port N]` process serves every registered project on 127.0.0.1 with project-scoped viewer and API routes (for example `/p/<slug>/` and `/api/projects/<slug>/...`), per-project watcher presence and a project switcher in the viewer. The existing single-plan `comments serve --plan FILE` mode remains supported unchanged for backward compatibility and for the running live deployment until its launchd command is switched to registry mode by the operator.

The CLI exposes `house-plan projects add|list|show|set|remove|use` to manage the registry. Per-project agent and watcher settings are stored metadata and generated commands; the agent process stays external.

## Other Possible Solutions

- **Directory scan of project manifests:** Pros: no central registry file, projects live beside their data. Cons: discovery depends on a root directory convention, duplicate/path resolution is implicit, and per-project agent/watcher config still needs a home; rejected because an explicit inspectable registry is easier to reason about and keeps existing plan files untouched.
- **One `comments serve` process per project on separate ports:** Pros: strong process isolation per project and smaller server state. Cons: multiplies deployment/launchd configuration, ports and nginx routes, and complicates the viewer switcher; rejected because the deployment has one host/port and the smallest coherent change is one server.
- **`comments serve --project <slug>` with restart to switch:** Pros: minimal server changes. Cons: switching projects interrupts the viewer and watcher connections; rejected as it does not meet live switching.
- **CLI launches or supervises an attached agent process per project:** Pros: one command could start an agent per project. Cons: introduces model/auth/process supervision and lifecycle failure modes outside this deterministic CLI's scope; rejected because an agent is external tooling and only needs per-project configuration and wiring.
- **No persistent registry (multiple `--plan` flags per invocation):** Pros: no new file format. Cons: no persistent project list, no per-project agent/watcher config, no switcher; rejected.

## Consequences

Existing single-plan invocations and live data stay valid while the registry mode is additive. The operator can inspect and edit project configuration as JSON. Project switching and watcher presence become server-wide concepts scoped by project slug.

What becomes harder: the server must isolate project-scoped routes, writes and watcher presence; a registry edit can break a project path until corrected; the running launchd service needs an explicit operator command change to expose all projects.

Revisit this decision if per-project process isolation becomes necessary (for example conflicting sidecars or independent restart requirements) or if the owner wants the CLI to manage agent processes.
