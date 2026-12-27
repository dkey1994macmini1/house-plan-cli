#!/usr/bin/env python3
"""Block until the `house-plan comments watch` log holds an event from someone other than the agent.

Why: `comments watch` is a never-ending JSONL stream. An agent turn only wakes up when a
*non-daemon* command exits, so run the watcher as a daemon writing to a log file and run this
script (non-daemon) to be woken by the next owner event.

Usage: wait_watch_event.py WATCH_LOG CURSOR_FILE [--author agent]

- WATCH_LOG: stdout log of `house-plan comments watch ... --since N`.
- CURSOR_FILE: text file holding the last processed `data.cursor` (create it with `0`).
  The script only fast-forwards it past batches that hold agent-only events; after you have
  processed a returned batch, write its `maxCursor` to CURSOR_FILE yourself.
Exit 0 with a JSON document {"lastCursor","maxCursor","batches"} on stdout when work is waiting.
A new batch with "truncated": true is returned even without events; reconcile with `comments list`.
"""

import argparse
import json
import sys
import time
from pathlib import Path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("watch_log", type=Path)
    parser.add_argument("cursor_file", type=Path)
    parser.add_argument("--author", default="agent")
    args = parser.parse_args()
    log_path, cursor_file = args.watch_log, args.cursor_file
    last_cursor = int(cursor_file.read_text().strip() or "0")

    while True:
        pending, max_cursor = [], last_cursor
        if log_path.exists():
            for line in log_path.read_text(errors="replace").splitlines():
                line = line.strip()
                if not line.startswith("{"):
                    continue
                try:
                    batch = json.loads(line)
                except json.JSONDecodeError:
                    continue
                data = batch.get("data") or {}
                cursor = data.get("cursor", 0)
                if cursor <= last_cursor:
                    continue
                max_cursor = max(max_cursor, cursor)
                foreign = [e for e in data.get("events") or [] if e.get("actor") != args.author]
                if foreign or data.get("truncated"):
                    pending.append(batch)
        if pending:
            print(json.dumps({"lastCursor": last_cursor, "maxCursor": max_cursor, "batches": pending}))
            return 0
        if max_cursor > last_cursor:
            last_cursor = max_cursor
            cursor_file.write_text(f"{last_cursor}\n")
        time.sleep(0.5)


if __name__ == "__main__":
    sys.exit(main())
