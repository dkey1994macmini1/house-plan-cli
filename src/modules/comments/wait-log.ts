import { open, readFile, realpath } from "node:fs/promises";
import { StringDecoder } from "node:string_decoder";
import { setTimeout } from "node:timers/promises";
import * as Schema from "effect/Schema";
import { CommentsError } from "./model.js";
import { CommentEventSchema } from "./schema.js";
import { saveWatchCursor } from "./store.js";

const WatchLogLineSchema = Schema.Struct({
  ok: Schema.Literal(true),
  schemaVersion: Schema.Literal(1),
  type: Schema.Literal("comments.watch"),
  data: Schema.Struct({
    cursor: Schema.NonNegativeInt,
    events: Schema.Array(CommentEventSchema),
    truncated: Schema.Boolean,
    timedOut: Schema.Boolean,
  }),
});
type WatchLogLine = typeof WatchLogLineSchema.Type;

const decodeLine = Schema.decodeUnknownSync(
  Schema.parseJson(WatchLogLineSchema),
);

const parseBatch = (line: string): WatchLogLine => {
  try {
    return decodeLine(line);
  } catch (cause) {
    throw new CommentsError(
      "invalid_input",
      "Invalid comments.watch batch in the JSONL log",
      "Redirect only the registered watcher's stdout to a fresh log and restart from the last acknowledged cursor.",
      undefined,
      cause,
    );
  }
};

const readCursor = async (path: string): Promise<number> => {
  const text = (await readFile(path, "utf8")).trim();
  const cursor = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(cursor)) {
    throw new CommentsError(
      "invalid_input",
      "The cursor file must contain one non-negative integer",
      "Initialize the cursor file with data.eventSeq from comments list.",
    );
  }
  return cursor;
};

const selectBatch = (batch: WatchLogLine, cursor: number, author: string) => {
  const events = batch.data.events.filter(
    (event) => event.seq > cursor && event.actor !== author,
  );
  return { ...batch, data: { ...batch.data, events } };
};

export const waitForWatchLog = async ({
  log,
  cursorFile,
  author,
  signal,
}: Readonly<{
  log: string;
  cursorFile: string;
  author: string;
  signal: AbortSignal;
}>) => {
  const cursorPath = await realpath(cursorFile);
  if ((await realpath(log)) === cursorPath) {
    throw new CommentsError(
      "invalid_input",
      "The watch log and cursor file must use distinct paths",
      "Keep a fresh JSONL log and a separate cursor file for each watcher.",
    );
  }
  let lastCursor = await readCursor(cursorPath);
  const input = await open(log, "r");
  try {
    const buffer = Buffer.alloc(64 * 1024);
    const decoder = new StringDecoder("utf8");
    let partial = "";
    while (true) {
      signal.throwIfAborted();
      const { bytesRead } = await input.read(buffer);
      if (bytesRead === 0) {
        await setTimeout(250, undefined, { signal });
        continue;
      }

      const lines = (
        partial + decoder.write(buffer.subarray(0, bytesRead))
      ).split("\n");
      partial = lines.pop() ?? "";
      const batches: WatchLogLine[] = [];
      let maxCursor = lastCursor;
      for (const line of lines) {
        if (line.trim() === "") continue;
        const batch = parseBatch(line);
        if (batch.data.cursor <= maxCursor) continue;
        const pending = selectBatch(batch, maxCursor, author);
        maxCursor = batch.data.cursor;
        if (pending.data.events.length > 0 || pending.data.truncated) {
          batches.push(pending);
        }
      }
      if (batches.length > 0) return { lastCursor, maxCursor, batches };
      if (maxCursor > lastCursor) {
        await saveWatchCursor(cursorPath, maxCursor);
        lastCursor = maxCursor;
      }
    }
  } finally {
    await input.close();
  }
};
