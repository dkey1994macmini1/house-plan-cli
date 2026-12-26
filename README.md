# HousePlan CLI

A deterministic, local-first 2D house-plan engine, validator, and interactive viewer built for AI agents and humans.

Your plan JSON file is the single source of truth. `house-plan` executes explicit layout operations in centimetres (with an integer millimetre kernel underneath) and never auto-generates, snaps, or silently rewrites authored geometry.

## What it does

- **Deterministic 2D modeling and validation.** Define storeys, walls, rooms, doors, windows, stairs, voids, furniture, site elements, annotations, and dimensions in JSON. Validation catches wall-thickness collisions, blocked stair/door approaches, invalid openings, and unreachable rooms before you render or share.
- **Technical and presentation renders.** Export technical SVG, presentation SVG, or offline PNG (via `@resvg/resvg-js` with bundled DejaVu Sans fonts, no browser or system font dependencies required).
- **Self-contained interactive HTML viewer.** Open plans in desktop or mobile browsers with pan/zoom, storey tabs, light and dark themes, item/area/plan notes, and freehand area markup.
- **Human and agent review loop.** Serve a local loopback viewer (`comments serve`) connected to an agent watcher (`comments watch`). Review notes, dry-run change proposals with before/after preview PNGs (`comments propose`), and gate plan mutations behind explicit approval (`comments approve`, `comments apply-proposal`).
- **Multi-project registry and version history.** Manage multiple house plans from one server (`projects`) and save immutable snapshots with safe forward-revision revert (`versions`).
- **Agent-friendly CLI contract.** Machine-readable JSON on stdout, structured error envelopes on stderr, optimistic locking via `--expected-revision`, `--dry-run` support, and self-describing `commands` and `schema` endpoints.

> Note: `house-plan` is a geometric drafting and review tool. It does not certify building-code compliance, structural engineering, daylighting, or legal usable-area calculations.

## Installation (macOS)

Requires **Node.js 22+** (`brew install node`).

### One-line install

```bash
curl -fsSL https://raw.githubusercontent.com/dkey1994macmini1/house-plan-cli/main/scripts/install-macos.sh | bash
```

This clones the repository into `~/.local/share/house-plan-cli`, builds it, and links the `house-plan` command into `/opt/homebrew/bin` (Apple Silicon), `/usr/local/bin` (Intel), or `~/.local/bin`.

### Install from a local clone

```bash
git clone https://github.com/dkey1994macmini1/house-plan-cli.git
cd house-plan-cli
./scripts/install-macos.sh
```

You can also run `pnpm run install:macos`, or specify a custom target directory with `./scripts/install-macos.sh --bin-dir "$HOME/.local/bin"`.

Verify the installation:

```bash
house-plan --help
```

To uninstall:

```bash
./scripts/install-macos.sh --uninstall
```

## Quick start

Initialize a plan, apply the bundled 9 m x 11 m reference ground floor, validate it, and render outputs:

```bash
house-plan init --out my-house.json
house-plan apply --plan my-house.json --input examples/reference-ground-floor-ops.json --expected-revision 0
house-plan validate --plan my-house.json
house-plan survey --plan my-house.json
```

Render technical SVG, presentation PNG, or an interactive HTML viewer:

```bash
house-plan render --plan my-house.json --level ground --out my-house.svg
house-plan render --plan my-house.json --level ground --style presentation --format png --width 2400 --out my-house.png
house-plan render --plan my-house.json --format html --out my-house.html
```

`survey` returns a compact summary of rooms, areas, doors, passages, windows, and objects. Use `report` for the full resolved geometry.

## Core workflows

### Edit and transform plans

All public dimensions use centimetres in 0.1 cm steps. Mutations are transactional and require `--expected-revision` matching the current plan revision.

```bash
house-plan apply --plan my-house.json --input changes.json --expected-revision 1 --dry-run
house-plan apply --plan my-house.json --input changes.json --expected-revision 1
house-plan transform --plan my-house.json --expected-revision 2 --mode rotate-90 --dry-run
```

Supported operation types include `level`, `wall`, `room`, `opening`, `object`, `site`, `stair`, `void`, `annotation`, and `dimension` (`*.upsert` and `*.remove`). Run `house-plan schema` for the full JSON Schema.

### Render all storeys

```bash
house-plan render --plan my-house.json --all-levels --out-dir previews --style presentation --format png
```

Renders refuse to overwrite the source plan or existing output files unless you pass `--overwrite`.

### Interactive review and agent comments

Start a local viewer (bound to `127.0.0.1` only) and connect a watcher so an AI agent receives new notes and approval events as JSON lines:

```bash
house-plan comments serve --plan my-house.json --port 0
house-plan comments watch --plan my-house.json --since 0 --register-port <VIEWER_PORT>
```

From the agent side, inspect threads, propose a previewed change, and apply it after approval:

```bash
house-plan comments list --plan my-house.json --limit 10
house-plan comments context --plan my-house.json --thread <THREAD_ID>
house-plan comments reply --plan my-house.json --thread <THREAD_ID> --message "Proposal follows"
house-plan comments propose --plan my-house.json --thread <THREAD_ID> --input ops.json --expected-revision 1 --message "Move the sofa"
house-plan comments approve --plan my-house.json --thread <THREAD_ID>
house-plan comments apply-proposal --plan my-house.json --thread <THREAD_ID> --expected-revision 1
house-plan comments resolve --plan my-house.json --thread <THREAD_ID>
```

Without a running server, `render --format html` works offline over `file://` and exports notes as JSON that you can merge back with `house-plan comments import`.

### Multiple projects and version history

Register several plans in a registry (defaults to `~/.local/share/house-plan/registry.json`) and serve them with a built-in project switcher:

```bash
house-plan projects add --slug dom --name "Dom" --plan my-house.json --agent-label Claude
house-plan projects list
house-plan comments serve --registry ~/.local/share/house-plan/registry.json --port 0
```

Save immutable snapshots and revert safely as a new forward revision (blocked while pending or approved proposals exist):

```bash
house-plan versions save --plan my-house.json --label "Before kitchen changes"
house-plan versions list --plan my-house.json
house-plan versions revert --plan my-house.json --version <VERSION_ID> --expected-revision 3
```

## CLI discovery and exit codes

- `house-plan --help` prints human-readable help for any command or subcommand.
- `house-plan commands` outputs every supported command, operation, and exit code as JSON.
- `house-plan schema` outputs the JSON Schema for plan operations.

Exit codes:

| Code | Meaning |
| --- | --- |
| `0` | Success |
| `1` | Internal or I/O error |
| `2` | Invalid input or plan validation errors |
| `5` | Revision conflict or unknown project, level, thread, proposal, version, or asset |

## Development

```bash
pnpm install
pnpm build
pnpm check
```

`pnpm check` runs Biome lint/format checks, strict TypeScript typechecking, and the Vitest suite.

## License

MIT. See [LICENSE](LICENSE).

Bundled DejaVu Sans fonts in `assets/fonts/` are distributed under their own permissive licence (see [assets/fonts/LICENSE](assets/fonts/LICENSE)). Offline PNG rasterization uses `@resvg/resvg-js` (MPL-2.0).
