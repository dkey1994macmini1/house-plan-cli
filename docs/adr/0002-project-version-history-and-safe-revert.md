# Project version snapshots and explicit forward revert

## Status
Accepted (implemented)

## Date
2026-12-25

## Related ADRs
0001-project-registry-and-multi-project-serve

## Context

The owner wants to save a specific version of a project and revert to a previous version from history through the CLI, the viewer and agent-facing commands. The plan is the authoritative geometry document and the comments sidecar holds the review conversation and proposal history. Mutations require explicit revisions and must never silently correct or overwrite authored geometry; the live service and existing data must be preserved.

Constraints driving the choice:

- Revert must be explicit and safe, never silent, and must not lose the review conversation.
- Existing plan/comments persistence is local JSON with atomic temp-file + rename writes and guarded path handling.
- Non-interactive SVG/PNG outputs must stay bit-for-bit unchanged; the viewer stays self-contained with no new runtime dependencies.
- Proposal apply already requires `expectedRevision` matching the plan and proposal base revision; unreviewed proposals must not silently become invalid.

## Decision

Saving a version writes an immutable snapshot directory beside the plan at `${planPath}.versions/<versionId>/` (overridable per project via `versionsDir` in the registry), containing the plan JSON, a copy of the comments sidecar and a manifest with the version id, optional label, creation time, plan revision and SHA-256 checksums. Saving never mutates the live plan or sidecar.

Revert restores the plan content from the chosen snapshot as a new forward plan revision (revision + 1) through the existing atomic write and revision rules, keeps the current comments sidecar and threads intact (targets resolve live or become orphaned), and records a `version.reverted` audit note in the version store (`<versionsDir>/reverts/<revertId>.json`) outside the comments sidecar event log, so it does not advance `eventSeq` or the watcher delivered cursor. Revert is explicit: the target version is named, the viewer requires a confirmation dialog, the CLI requires `--expected-revision`, and the operation is refused while any pending or approved proposal exists. The CLI exposes `versions save|list|show|revert` (accepting `--project` or `--plan`), and the viewer exposes Save version, the version list and Revert in its History/Versions panel.

## Other Possible Solutions

- **Plan-only snapshots:** Pros: smaller, simpler version record. Cons: a saved version does not preserve the review conversation and sidecar state for later inspection; rejected because a version should represent the project state at save time.
- **Full rollback restoring plan and comments sidecar:** Pros: exact project-state restoration. Cons: discards comments, threads and events created after the snapshot, destroying the review conversation; rejected because forward-only plan revert preserves conversation history and auditability.
- **Central version store under the registry data directory:** Pros: does not create sibling directories next to plan files. Cons: versions live apart from the project and are lost if the central directory is not backed up; rejected as default, kept as an explicit per-project override.
- **Restore snapshot bytes exactly, including the old revision number:** Pros: byte-identical restore. Cons: breaks monotonic revision checks and expectedRevision semantics, and hides that a change happened; rejected.
- **Git-based version history:** Pros: familiar history and diffs. Cons: adds a git dependency and does not fit live plan data stored outside a repository; rejected.
- **Allow revert while pending/approved proposals exist:** Pros: fewer steps for the owner. Cons: unreviewed changes silently become stale; rejected in favor of refusing revert until those proposals are resolved.

## Consequences

The owner and agents can explicitly snapshot, inspect and revert plan geometry while keeping the review conversation and a clear audit trail. Version directories are self-contained beside the plan and easy to back up with it. Reverting creates a new plan revision, so downstream expectedRevision checks remain meaningful.

What becomes harder: the version store adds local files and disk usage; saving snapshots copies the sidecar; revert can be refused while proposals await review; a project directory becomes non-read-only once versions are saved there.

Revisit this decision if full project rollback including comments becomes a requirement, if storage beside the plan conflicts with a deployment, or if version history needs to be shared across machines.
