import { type FSWatcher, watch as fsWatch } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { CommentEvent, CommentEventType } from "./model.js";
import type { CommentsPaths } from "./store.js";
import { loadSidecarFile } from "./store.js";

export type WatchOptions = Readonly<{
  since: number;
  timeoutMs?: number;
  once?: boolean;
  types?: readonly CommentEventType[];
}>;

export type WatchResult = Readonly<{
  cursor: number;
  events: readonly CommentEvent[];
  truncated: boolean;
  timedOut: boolean;
}>;

type WatchSnapshot = Readonly<{
  eventSeq: number;
  events: readonly CommentEvent[];
  truncated: boolean;
}>;

const snapshot = async (
  paths: CommentsPaths,
  options: WatchOptions,
): Promise<WatchSnapshot> => {
  const sidecar = await loadSidecarFile(paths.sidecarPath);
  const oldestSeq = sidecar.events[0]?.seq ?? sidecar.eventSeq + 1;
  const truncated = options.since < oldestSeq - 1;
  const allowed =
    options.types && options.types.length > 0
      ? new Set<string>(options.types)
      : undefined;
  const events = sidecar.events.filter(
    (event) =>
      event.seq > options.since &&
      (allowed === undefined || allowed.has(event.type)),
  );
  return { eventSeq: sidecar.eventSeq, events, truncated };
};

/**
 * Cursor-based pull/poll over the comments sidecar. Returns immediately when
 * retained events newer than `since` exist, otherwise waits on `fs.watch` plus
 * a bounded interval poll until matching events arrive, timeout, or `--once`.
 */
export const watchComments = async (
  paths: CommentsPaths,
  options: WatchOptions,
): Promise<WatchResult> => {
  const timeoutMs = options.timeoutMs ?? 30000;
  let onFsChange: (() => void) | undefined;
  let onFsError: ((cause: unknown) => void) | undefined;
  let watcherError: unknown;
  let watcher: FSWatcher | undefined;
  const shouldWatch = !options.once && timeoutMs > 0;
  if (shouldWatch) {
    const sidecarAbs = resolve(paths.sidecarPath);
    watcher = fsWatch(dirname(sidecarAbs), (_event, filename) => {
      if (!filename || String(filename) === basename(sidecarAbs))
        onFsChange?.();
    });
    watcher.on("error", (cause) => {
      watcherError = cause;
      onFsError?.(cause);
    });
    watcher.unref();
  }
  try {
    const initial = await snapshot(paths, options);
    if (initial.truncated)
      return {
        cursor: initial.events.at(-1)?.seq ?? initial.eventSeq,
        events: initial.events,
        truncated: true,
        timedOut: false,
      };
    if (initial.events.length > 0)
      return {
        cursor: initial.events.at(-1)?.seq ?? options.since,
        events: initial.events,
        truncated: false,
        timedOut: false,
      };
    if (!shouldWatch || watcher === undefined)
      return {
        cursor: options.since,
        events: [],
        truncated: false,
        timedOut: true,
      };
    if (watcherError !== undefined) throw watcherError;
    return await new Promise<WatchResult>((resolvePromise, rejectPromise) => {
      let finished = false;
      let poll: ReturnType<typeof setInterval> | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (poll) clearInterval(poll);
        onFsChange = undefined;
        onFsError = undefined;
      };
      const finish = (result: WatchResult) => {
        if (finished) return;
        finished = true;
        cleanup();
        resolvePromise(result);
      };
      const fail = (cause: unknown) => {
        if (finished) return;
        finished = true;
        cleanup();
        rejectPromise(cause);
      };
      const check = async () => {
        if (finished) return;
        try {
          const next = await snapshot(paths, options);
          if (next.truncated)
            return finish({
              cursor: next.events.at(-1)?.seq ?? next.eventSeq,
              events: next.events,
              truncated: true,
              timedOut: false,
            });
          if (next.events.length > 0)
            return finish({
              cursor: next.events.at(-1)?.seq ?? options.since,
              events: next.events,
              truncated: false,
              timedOut: false,
            });
        } catch (cause) {
          fail(cause);
        }
      };
      onFsChange = () => {
        void check();
      };
      onFsError = (cause) => fail(cause);
      poll = setInterval(() => void check(), 50);
      timer = setTimeout(
        () =>
          finish({
            cursor: options.since,
            events: [],
            truncated: false,
            timedOut: true,
          }),
        timeoutMs,
      );
    });
  } finally {
    watcher?.close();
  }
};
