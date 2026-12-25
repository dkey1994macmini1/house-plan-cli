# HousePlan CLI

A deterministic, local-first 2D house-plan CLI for authoring, validating, rendering and reviewing plans with agents.

## Language

**Project**:
A named plan in the house-plan registry with its own plan file, comments sidecar and attached agent/watcher configuration.
_Avoid_: Workspace, workspace folder

**Version**:
An immutable saved snapshot of a project's plan file and comments sidecar at a point in time.
_Avoid_: Snapshot, revision (use **Revision** for the plan document's change counter)

**Revision**:
The monotonic integer on a HousePlan document that changes when the plan is mutated; mutations and reverts require an expected revision.
_Avoid_: Version

**Version revert**:
An explicit operation that restores a saved **Version**'s plan content as a new forward **Revision**, keeping current comments threads and recording a version-store audit note that does not advance the sidecar event sequence.
_Avoid_: Rollback, restore

**Attached agent**:
The agent label and optional instructions stored for a **Project** and shown in the viewer and Copy prompt; the agent process itself is external to the CLI.
_Avoid_: Worker, bot

**Watcher**:
The loopback registered `comments watch` process attached to a **Project** that receives comment events and reports presence to the served viewer.
_Avoid_: Listener, daemon

**Approval delivery**:
The observable state of an owner Approve/Reject decision from its durable sidecar commit until the **Watcher** receives the event.
_Avoid_: Acknowledgement (unless referring to the watcher's delivery signal)
