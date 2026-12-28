---
name: house-plan-cli-dk
description: Use when creating, editing, validating, transforming, rendering, or reviewing 2D house plans (`*.houseplan.json`), furniture presets, interactive HTML viewers, comments, project registries, or plan versions via the `house-plan` CLI. Prefer `house-plan` over hand-editing plan JSON, ad-hoc coordinate/mirroring scripts, or custom SVG/PNG renderers.
---

<objective>
Delegate 2D house-plan geometry, validation, rendering, comments, projects, and versions to the `house-plan` CLI using its built-in version-matched playbook.
</objective>

<quick_start>
Applies when working with `*.houseplan.json` files, a `house-plan` project registry (default `~/.local/share/house-plan/registry.json`), or house-plan comments/renders. If the target plan file or project slug is unclear, ask the user once.

Always prefer `house-plan` from `PATH` (keeps harness command allowlists matching). Run the CLI's built-in manual first and follow it:

```sh
house-plan --skill
```

Only fall back to `node dist/bin.js` when `house-plan` is not on `PATH` (building with `pnpm build` only if `dist/bin.js` is missing or stale inside the `house-plan-cli` checkout).
</quick_start>

<routing>
When reproducing or correcting a floor plan from a photo, screenshot or scan, follow [the tracing workflow](workflows/trace-reference-plan.md) before authoring and compare the final revision's render with the source before delivery.
</routing>

<live_comment_handler>
Harness-specific orchestration for attaching as a live comment handler (follow `house-plan --skill` for CLI flags, proposal hygiene, and safety rules):

1. **Discover the target before asking**:
   - Project mode: run `house-plan projects show --slug <slug>`. Use `data.project.paths.planPath`, `data.registryPath`, and `data.project.watcher.registerPort` from the result. Pass `--registry FILE` for a known custom registry. Inspect the running `comments serve` process if you need to discover a custom registry or a missing port.
   - Single-plan mode: inspect the running `house-plan comments serve` process for `--plan`, `--comments`, and `--port`. Ask the owner only if discovery fails.
   - If the sandbox denies access to project files (often under `~/.local/share/house-plan/`) or the watcher's loopback connection, request the harness's permission for the affected command. Keep the log and cursor file in writable session scratch space.

2. **Turn-based watcher wakeup loop**:
   - Run `house-plan comments list --project <slug> --fields id,status` for the initial snapshot. Handle non-resolved threads, including `waiting_approval`, and write the snapshot's `data.eventSeq` to `CURSOR_FILE`. Fetch target details with `comments context --thread ID` when needed.
   - Run `house-plan comments watch --project <slug> --since <CURSOR> --register-port <PORT>` as a background daemon with stdout redirected to a fresh JSONL `WATCH_LOG` per launch. Use the saved cursor if restarting a watcher.
   - Run `house-plan comments wait-log --log "$WATCH_LOG" --cursor-file "$CURSOR_FILE" --author <AGENT_LABEL>` as a **foreground / non-daemon** task. Its exit wakes the next turn. Run one waiter per cursor file and use its JSON result as the event feed.
   - Handle `data.batches` and reconcile any `truncated: true` batch using `comments list --fields id,status`. Then write `data.maxCursor` to `CURSOR_FILE` and start the next wait. The waiter advances the saved cursor automatically for batches that only contain the agent's events.
   - The watcher retries transient loopback failures. If it exits, inspect stderr and restart it from the saved cursor.

3. **Coordinator + per-thread worker (context hygiene)**:
   - When your runtime supports subagents and multiple threads are active, keep the main session as a thin **coordinator**: it owns the watcher loop, delegates each `threadId` to a fresh worker subagent, and **serializes `comments apply-proposal`** so revision bumps do not race and invalidated pending proposals get refreshed.
   - Use `comments reply --attach FILE.png` to show a PNG in an area thread. Pass `--author <AGENT_LABEL>` on `comments resolve` and `comments reopen` so the waiter can skip its own status changes.
   - Each **thread worker** handles one `threadId` in a clean context (`comments context --no-render` → inspect any existing `annotatedPngPath` → render context if needed → prepare `ops.json` → `comments propose` / `comments reply` → return a brief status summary). Use a lighter/faster model for coordination or simple replies, and a stronger model for multi-wall geometry edits.
</live_comment_handler>
