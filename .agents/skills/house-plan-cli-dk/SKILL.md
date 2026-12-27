---
name: house-plan-cli-dk
description: Use when creating, editing, validating, transforming, rendering, or reviewing 2D house plans (`*.houseplan.json`), furniture presets, interactive HTML viewers, comments, project registries, or plan versions via the `house-plan` CLI. Prefer `house-plan` over hand-editing plan JSON, ad-hoc coordinate/mirroring scripts, or custom SVG/PNG renderers.
---

<objective>
Delegate 2D house-plan geometry, validation, rendering, comments, projects, and versions to the `house-plan` CLI using its built-in version-matched playbook.
</objective>

<quick_start>
Applies when working with `*.houseplan.json` files, a `house-plan` project registry (default `~/.local/share/house-plan/registry.json`), or house-plan comments/renders. If the target plan file or project slug is unclear, ask the user once.

Run the CLI's built-in manual first and follow it:

```sh
house-plan --skill
```

If `house-plan` is not on `PATH` inside the `house-plan-cli` repo checkout, run `node dist/bin.js --skill` (building with `pnpm build` only if `dist/bin.js` is missing or stale). From any other directory, invoke the checkout’s `dist/bin.js` by absolute path with `node`.

For a turn-based agent, keep `comments watch --register-port PORT` running in the background with stdout redirected to a JSONL log. Use a fresh log for each watcher launch and use the saved cursor for `--since`. Initialize the cursor file to `0` for a new review. Run `python3 <skill-directory>/scripts/wait_watch_event.py WATCH_LOG CURSOR_FILE` as a foreground task so its exit can notify the agent runtime. On exit, process the returned batches, reconcile a truncated batch with `comments list`, then write `maxCursor` to the cursor file and start the next wait.
</quick_start>
