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

<live_comment_handler>
Harness-specific orchestration for attaching as a live comment handler (follow `house-plan --skill` for CLI flags, proposal hygiene, and safety rules):

1. **Discover the target before asking**:
   - Project mode: run `house-plan projects show --slug <slug>` (inspect the running `house-plan comments serve` process only if a non-default registry/port is in use).
   - Single-plan mode: inspect the running `house-plan comments serve` process for `--plan`, `--comments`, and `--port`. Ask the owner only if discovery fails.

2. **Turn-based watcher wakeup loop**:
   - Check open threads first (`house-plan comments list --project <slug> --fields id,status,target`), then initialize `CURSOR_FILE` to `data.eventSeq` (or `0` for an empty review).
   - Run `house-plan comments watch --project <slug> --since <CURSOR> --register-port <PORT>` as a background daemon with stdout redirected to a fresh JSONL `WATCH_LOG` per launch.
   - Resolve this skill's directory path and block on `python3 <skill-directory>/scripts/wait_watch_event.py WATCH_LOG CURSOR_FILE --author <AGENT_LABEL>` as a **foreground / non-daemon** task so its exit wakes your next turn (copy the script to your scratch directory if your sandbox restricts reading `<skill-directory>`).
   - **Never read `WATCH_LOG` directly**: `wait_watch_event.py` already parses it and prints the new batches on stdout. After handling non-agent events (reconciling any `truncated: true` batch with `comments list --fields id,status,target`), write `maxCursor` to `CURSOR_FILE` and immediately start the next wait.

3. **Coordinator + per-thread worker (context hygiene)**:
   - When your runtime supports subagents and multiple threads are active, keep the main session as a thin **coordinator**: it owns the watcher loop, delegates each `threadId` to a fresh worker subagent, and **serializes `comments apply-proposal`** so revision bumps do not race and invalidated pending proposals get refreshed.
   - Each **thread worker** handles one `threadId` in a clean context (`comments context` → inspect `annotatedPngPath` → prepare `ops.json` → `comments propose` / `comments reply` → return a brief status summary). Use a lighter/faster model for coordination or simple replies, and a stronger model for multi-wall geometry edits.
</live_comment_handler>
