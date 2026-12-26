# Interactive HTML Viewer, Comments, Projects & Versions

Load this reference when using `render --format html`, `comments *`, `projects *`, or `versions *`.

## Interactive HTML & Comments Viewer
- `render --plan P --format html --out FILE [--level LEVEL] [--comments FILE]` produces the self-contained baukit viewer (default `--style presentation`; omit `--level` for tabbed storeys; `--width`/`--all-levels`/`--visualize-out` are rejected; plan and sidecar are protected).
- Desktop mouse: primary-click opens an item note, primary-drag opens an area note, secondary-drag pans, scrolling zooms, and New note starts a plan-wide thread. Area-note popovers show a live cropped `boundsCm` SVG preview with `perfect-freehand` v1.2.2 Pointer Events drawing (`<= 100` strokes, `<= 2,000` points) and per-stroke Undo.
- Served create rasterizes every area note into `<plan>.comments-assets/note-<threadId>-<messageId>-<hash>.png` via `@resvg/resvg-js` and records additive optional schema v1 `attachment`.
- Mobile (`max-width: 767px` or `max-height: 500px`): tap = item note, one-finger drag = area note, two-finger drag = pan, pinch = zoom; bottom/side Notes sheets with Active (`open` + `waiting_approval`) and History (`resolved`) tabs, `>= 44 px` controls, safe-area insets.
- Theme toggle (`#theme-toggle`) switches light / Ink Soft dark theme (`localStorage` key `house-plan-theme`, tracks `prefers-color-scheme: dark` until first explicit click) for interactive SVG and viewer chrome; non-interactive SVG/PNG outputs stay light-paper.
- Untrusted text is escaped in embedded JSON (`< > & U+2028 U+2029`) and rendered with `textContent` only. No webhook URL is embedded in HTML.

## Comments CLI & Agent Loop
- Sidecar lives at `<plan>.comments.json`; assets at `<plan>.comments-assets/`.
- Plan-wide targets use `{"kind":"plan"}`; use `comments list [--limit N] [--fields LIST]` for context. `comments context --thread ID` renders a 1200 px cropped presentation PNG (`#1553E8` highlight) and returns `annotatedPngPath` when present.
- Agent loop:
  1. `comments reply`
  2. `comments propose --thread ID --input ops.json --expected-revision N --message TEXT` (dry-runs `apply`+`validate`, renders preview PNGs, never mutates the plan, sets `waiting_approval`)
  3. `comments approve` (owner; duplicate approve/reject idempotent)
  4. `comments apply-proposal --thread ID --expected-revision N` (mutates only when `approved` and `expectedRevision === plan.revision === proposal.baseRevision`; `pending`/`rejected`/`superseded` exit 2; revision conflicts exit 5)
  5. `comments resolve|reopen`
- `comments import --input FILE` merges comments JSON idempotently and rasterizes newly imported area `drawing`s.
- `comments webhook set --url URL [--allow-remote]` (loopback only by default) pushes event envelopes after atomic sidecar commits without failing the command; `comments show|clear` manage it.
- `comments watch --since K [--timeout-ms N] [--once] [--types LIST] [--register-port PORT]` polls the cursor and registers live watcher presence against `comments serve`.

## Multi-Project Registry & Live Server
- `projects add|list|show|set|remove|use` manage one explicit JSON registry (`--registry FILE`, default `~/.local/share/house-plan/registry.json`, `schemaVersion: 1`, atomic writes, duplicate slugs/paths rejected).
- Comments and versions commands accept exactly one of `--project SLUG [--registry FILE]` or legacy `--plan FILE [--comments FILE]`.
- `comments serve --registry FILE [--port N]` binds strictly to `127.0.0.1`, rejects non-loopback `Host`/cross-origin `Origin` with `403`, serves `/` → active project, `/p/<slug>/`, and `/api/projects/<slug>/{comments,versions,assets,watcher}`.

### Registry Hot-Reload in `comments serve --registry`
`comments serve --registry` checks `registry.json` mtime on incoming requests and refreshes its project map automatically without disconnecting active watchers for unchanged projects. If an older pre-hot-reload daemon is still running, restart it once so it runs the current build, then verify `curl -s -I http://127.0.0.1:<port>/p/<slug>/` returns `200 OK`.

## Plan Versions
- `versions save [--label TEXT]` writes an immutable snapshot under `<versionsDir>/<versionId>/` (plan copy, comments copy, `manifest.json` with SHA-256 checksums) without mutating live files.
- `versions list [--limit N] [--fields LIST]` and `versions show --version ID` inspect snapshots.
- `versions revert --version ID --expected-revision N` verifies checksums and the pending/approved proposal guard, restores the snapshot plan as `currentRevision + 1`, leaves the live comments sidecar untouched, and writes an audit note under `<versionsDir>/reverts/`.
- Served viewers expose Plan Versions on `#versions-toggle` via `GET/POST /api/projects/<slug>/versions` (registry mode) or `/api/versions` (single-plan mode).
