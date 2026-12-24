<contract>
`house-plan` 0.1.0 as implemented in `src/bin.ts`. Build with `pnpm build`, then invoke `node dist/bin.js` from the repo root for clean JSON. `pnpm cli` invokes the source but pnpm itself emits banners. `--help` is human-readable, not an envelope.

| Command | Inputs | Output `type` / key fields |
|---|---|---|
| `init --out FILE` | output plan path | `plan.initialized`, `data.path`, `meta.revision: 0` |
| `apply --plan FILE --input FILE --expected-revision N [--dry-run]` | JSON array on disk; no stdin | `plan.applied` or `plan.dry_run` (`data.plan` + `data.survey`), `meta.revision`, optional `meta.diagnostics` |
| `transform --plan FILE --expected-revision N --mode reflect-x|reflect-y|reflect-diagonal|rotate-90|rotate-180|rotate-270|translate [--dx X] [--dy Y] [--out FILE] [--dry-run]` | plan path + transform mode | `plan.transformed` (`data.path`, `data.plan`, `data.survey`) or `plan.dry_run` |
| `validate --plan FILE` | plan path | `plan.validation`, `data.valid`, optional `meta.diagnostics` |
| `report --plan FILE` | plan path | `plan.report`, `data.plan` (resolved), `data.valid`, optional `meta.diagnostics` |
| `survey --plan FILE` | plan path | `plan.survey`, `data.revision`, `data.valid`, `data.levels` (compact spatial reading). Does not write the plan. |
| `render --plan FILE --level LEVEL --out FILE [--style technical|presentation] [--format svg|png] [--area-mode axis|net] [--width N] [--visualize-out FILE] [--allow-invalid] [--overwrite]` | level name + output path | `plan.rendered`, `data.level`, `data.path`, `data.format`; PNG also `data.width`, `data.height`; optional `data.visualizePath` |
| `render --plan FILE --all-levels --out-dir DIR [--style technical|presentation] [--format svg|png] [--area-mode axis|net] [--width N] [--allow-invalid] [--overwrite]` | directory | `plan.rendered_all_levels`, `data.directory`, `data.files`; manifest records revision and per-file format/PNG dimensions |
| `render --plan FILE --format html --out FILE [--level LEVEL] [--style technical|presentation] [--area-mode axis|net] [--comments FILE] [--allow-invalid] [--overwrite]` | optional single level + output path | `plan.rendered`, `data.path`, `data.format: "html"`, `data.levels`, optional `data.level`, `data.sidecar`, `data.threads`. Rejects `--width`, `--all-levels`, `--visualize-out`; protects plan + sidecar |
| `comments list --plan FILE [--comments FILE] [--limit N] [--fields LIST]` | plan path + optional bound/projection | `comments.list`, `data.planRevision`, `data.eventSeq`, `data.sidecar`, `data.webhook`, `data.threads` (resolved: `currentName`, `orphaned`, area `currentElements`); `--limit N` caps threads, `--fields id,status,target` projects thread fields (unknown field exit 2) |
| `comments context --plan FILE --thread ID [--comments FILE]` | thread id | `comments.context`, `data.pngPath`, `data.pngFile`, `data.pngWidth`, `data.pngHeight`, `data.elements`, `data.currentElements`, `data.messages` |
| `comments reply --plan FILE --thread ID --message TEXT [--author agent|owner] [--comments FILE]` | thread + text | `comments.replied`, `data.thread`, `data.event`, `data.webhookDelivery` |
| `comments propose --plan FILE --thread ID --input FILE --expected-revision N --message TEXT [--comments FILE]` | operations JSON | `comments.proposed`, `data.proposal` (`pending`), `data.previewPaths`, `data.previewFiles`, `data.afterPlanRevision`, `data.event`, `data.webhookDelivery`; plan unchanged |
| `comments approve --plan FILE --thread ID [--proposal ID] [--comments FILE]` | thread / optional proposal | `comments.approved`, `data.proposal`, `data.idempotent`, `data.webhookDelivery`; duplicate approve ok, superseded/applied/rejected exit 2 |
| `comments reject --plan FILE --thread ID [--proposal ID] [--comments FILE]` | thread / optional proposal | `comments.rejected`, `data.proposal`, `data.idempotent`, `data.webhookDelivery` |
| `comments apply-proposal --plan FILE --thread ID [--proposal ID] --expected-revision N [--comments FILE]` | approved proposal + revision | `comments.proposal_applied`, `data.planRevision`, `data.proposal` (`applied`), `data.event`; pending/rejected/superseded exit 2; revision conflict exit 5; sidecar write failure after plan write exits 1 with recovery hint |
| `comments resolve --plan FILE --thread ID [--comments FILE]` / `comments reopen ...` | thread id | `comments.resolved` / `comments.reopened`, `data.thread`, `data.idempotent`, `data.webhookDelivery` |
| `comments import --plan FILE --input FILE [--comments FILE]` | browser export JSON (`{ schemaVersion, threads }`, array, or sidecar) | `comments.imported`, `data.summary`, `data.threads`, `data.eventSeq`, `data.webhookDeliveries`; idempotent by thread/message/proposal ID; imported approvals for existing proposals are honoured only when operations/baseRevision/message/previews match, otherwise reset to `pending` |
| `comments watch --plan FILE --since N [--timeout-ms N] [--once] [--types LIST] [--comments FILE]` | cursor + optional timeout | `comments.watch`, `data.cursor`, `data.events`, `data.truncated`, `data.timedOut`; exits 0 on timeout too |
| `comments serve --plan FILE [--port N] [--comments FILE]` | plan path | readiness `comments.serve` with `data.url` (`http://127.0.0.1:<port>/`), `data.port`, `data.sidecar`, `data.assetsDir`; then stays running until SIGINT/SIGTERM. Serves `/`, `GET/POST /api/comments` (Schema-decoded body; create action: element/area target; reply; approve with 409 on stale `baseRevision`; reject; resolve; reopen; unknown author/target → 400) and `/api/assets/<file>.png`; non-loopback `Host`/cross-origin `Origin` → 403 |
| `comments webhook set --plan FILE --url URL [--allow-remote] [--comments FILE]` / `show` / `clear` | plan path | `comments.webhook_set` / `comments.webhook_show` / `comments.webhook_cleared`, `data.webhook`; non-`http(s)` or non-loopback without `--allow-remote` exit 2 |
| `commands` | none | `commands`, supported grammar and exit codes |
| `schema` | none | `schema`, Draft-07 JSON Schema for the **operation array** in `data` |

Every successful application envelope has `ok:true`, `type`, `schemaVersion:1`, `data`, `meta`. The saved plan itself has `revision`, `levels`, `storeys`. `apply --dry-run` includes a proposed plan (`data.plan`, whose revision is advanced) and its compact spatial reading (`data.survey`, with per-room `areaCm2` and `netAreaCm2`), while `meta.revision` is the **unchanged on-disk revision**; never use the proposed revision as the next write precondition. Read the actual plan or the committed apply result. `report` derives room faces, dimensions and bounds without modifying the file. `survey` is the reading to use when describing the plan: per level it gives footprint `bounds`, `faceAreaCm2` (each derived face once), `roomClaimAreaCm2` (sum of room claims, which double-counts a shared face), rooms, connections, exterior doors, windows, and objects. Field meanings are in `references/survey.md`. Use `report` only when the next edit needs authored coordinates.
</contract>

<errors>
A failure writes **no stdout**, one JSON envelope on stderr: `{ "ok": false, "schemaVersion": 1, "error": { "type": "...", "message": "...", "hint": "...", "diagnostics": [...] } }`. `diagnostics` is optional; each item has `code`, `severity`, `message` and possibly `location`, `measured`, `suggestion`. Warning diagnostics can accompany successful responses in `meta.diagnostics`.

- Exit 0: command completed. For `validate`/`report`, still inspect `data.valid`.
- Exit 2: `invalid_input` (parser/schema/geometry failure). Fix using `error.hint` and diagnostics. An invalid mutation does not write the plan.
- Exit 5: `revision_conflict` or `not_found`. Distinguish by `error.type`; on conflict reread state, on not-found inspect names/level references.
- Exit 1: `internal`, often filesystem/render failure; investigate and verify disk state before retry.
- 3/4 are not emitted by this local-first CLI. Do not retry an unchanged deterministic failure with backoff.

`init` refuses to overwrite an existing plan: it exits 2 with `invalid_input` and a hint to use `apply` instead. `apply` is transactional with one revision increment per accepted batch. Upserts replace entities of the same name within a storey; they are not an append operation.

`render --format html` writes only the HTML file: it loads `<plan>.comments.json` when present and never mutates the plan or sidecar. The HTML viewer embeds comment/plan text as escaped JSON (`<`, `>`, `&`, U+2028, U+2029 → `\uXXXX`) and renders it with `textContent` only. `comments` sidecar mutations are atomic (unique `pid.randomUUID()` temp file + rename); webhook delivery is non-fatal and reported in `data.webhookDelivery` (`attempted`, `ok`, `attempts`, optional `status`/`error`). `comments context`/`propose` PNG assets are written only inside `<sidecarBase>-assets/` (filenames are allowlisted `^[a-zA-Z0-9._-]+\.png$`, traversal refuses with exit 2). `comments apply-proposal` mutates `plan.houseplan.json` only and reports exit 1 with a recovery hint when the sidecar commit fails after the plan write.

`render` artifact safety: an export never overwrites a protected input (the plan — matched by realpath AND dev/ino identity, so symlink and hardlink aliases are caught) and refuses to replace any existing output without `--overwrite` (exit 2, `invalid_input`). All-levels filenames derive from slugified level names (`../x` refuses; `a\b` → `a--b`; collisions get `-2` suffixes); the manifest maps filenames back to the real level names. The bundle publishes only after every artifact rendered; a non-empty out-dir refuses without `--overwrite`.
</errors>

<version_drift>
If `commands`, `schema`, or per-command `--help` differs from this reference, trust the running executable. Update the repo-local skill in the same change that alters the public CLI surface. The MVP spec describes aspirations that the current executable does not implement; never infer availability from the spec alone.
</version_drift>
