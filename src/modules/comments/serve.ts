import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { Match, pipe } from "effect";
import * as Either from "effect/Either";
import * as Schema from "effect/Schema";
import { failure, success } from "../plan/index.js";
import { renderHtmlDocument } from "./html-viewer.js";
import {
  type CommentAuthor,
  CommentsError,
  type CommentsErrorType,
  type CommentsResult,
  commentFailure,
  commentSuccess,
} from "./model.js";
import {
  CommentAuthorSchema,
  CommentEntityKindSchema,
  PlanCommentTargetSchema,
} from "./schema.js";
import {
  approveCommentOnDisk,
  changeThreadStatusOnDisk,
  createCommentOnDisk,
  listComments,
  rejectCommentOnDisk,
  replyToCommentOnDisk,
} from "./service.js";
import {
  assetPathAllowlist,
  type CommentsPaths,
  commentAssetPath,
} from "./store.js";
import {
  WatcherPresence,
  WatcherUnavailable,
  watcherRoute,
  watcherScopeHeader,
  watcherTimeoutMs,
} from "./watcher-presence.js";
import { isLoopbackHostname } from "./webhook.js";

export type CommentsServerOptions = Readonly<{
  paths: CommentsPaths;
  port?: number;
}>;

export type CommentsServer = Readonly<{
  url: string;
  host: "127.0.0.1";
  port: number;
  close: () => Promise<void>;
}>;

const maxBodyBytes = 1_000_000;

const NonEmptyString = Schema.String.pipe(Schema.minLength(1));

const BoundsInputSchema = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
});

const TargetInputSchema = Schema.Union(
  PlanCommentTargetSchema,
  Schema.Struct({
    kind: Schema.Literal("area"),
    levelId: NonEmptyString,
    boundsCm: BoundsInputSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("element"),
    levelId: NonEmptyString,
    elementKind: CommentEntityKindSchema,
    elementId: NonEmptyString,
  }),
);

const CreateRequestSchema = Schema.Struct({
  action: Schema.Literal("create"),
  target: TargetInputSchema,
  text: Schema.optionalWith(Schema.String, { default: () => "" }),
  author: Schema.optionalWith(CommentAuthorSchema, { exact: true }),
});

const ReplyRequestSchema = Schema.Struct({
  action: Schema.Literal("reply"),
  threadId: NonEmptyString,
  text: Schema.optionalWith(Schema.String, { default: () => "" }),
  author: Schema.optionalWith(CommentAuthorSchema, { exact: true }),
});

const DecisionFields = {
  threadId: NonEmptyString,
  proposalId: Schema.optionalWith(NonEmptyString, { exact: true }),
  baseRevision: Schema.optionalWith(Schema.Number, { exact: true }),
  actor: Schema.optionalWith(CommentAuthorSchema, { exact: true }),
};

const ApproveRequestSchema = Schema.Struct({
  action: Schema.Literal("approve"),
  ...DecisionFields,
});

const RejectRequestSchema = Schema.Struct({
  action: Schema.Literal("reject"),
  ...DecisionFields,
});

const ResolveRequestSchema = Schema.Struct({
  action: Schema.Literal("resolve"),
  threadId: NonEmptyString,
  actor: Schema.optionalWith(CommentAuthorSchema, { exact: true }),
});

const ReopenRequestSchema = Schema.Struct({
  action: Schema.Literal("reopen"),
  threadId: NonEmptyString,
  actor: Schema.optionalWith(CommentAuthorSchema, { exact: true }),
});

const RequestBodySchema = Schema.Union(
  CreateRequestSchema,
  ReplyRequestSchema,
  ApproveRequestSchema,
  RejectRequestSchema,
  ResolveRequestSchema,
  ReopenRequestSchema,
);

const decodeRequestBody = Schema.decodeUnknownEither(RequestBodySchema);

const jsonResponse = (
  res: ServerResponse,
  status: number,
  payload: unknown,
): void => {
  const body = `${JSON.stringify(payload)}\n`;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
};

const textResponse = (
  res: ServerResponse,
  status: number,
  body: string,
  contentType: string,
): void => {
  res.writeHead(status, {
    "content-type": contentType,
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
};

const errorEnvelope = (
  type: CommentsErrorType,
  message: string,
  hint: string,
): unknown => failure(type, message, hint);

const hostnameFromHostHeader = (hostHeader: string): string => {
  const lower = hostHeader.trim().toLowerCase();
  if (lower.startsWith("[")) {
    const end = lower.indexOf("]");
    return end >= 0 ? lower.slice(0, end + 1) : lower;
  }
  return lower.split(":")[0] ?? "";
};

const hostHeaderAllowed = (hostHeader: string | undefined): boolean =>
  hostHeader !== undefined &&
  hostHeader.length > 0 &&
  isLoopbackHostname(hostnameFromHostHeader(hostHeader));

const originAllowed = (
  origin: string | undefined,
  hostHeader: string | undefined,
): boolean => {
  if (origin === undefined) return true;
  try {
    const parsed = new URL(origin);
    if (!isLoopbackHostname(parsed.hostname)) return false;
    return (
      hostHeader !== undefined &&
      parsed.host.toLowerCase() === hostHeader.trim().toLowerCase()
    );
  } catch {
    return false;
  }
};

const readJsonBody = (req: IncomingMessage): Promise<CommentsResult<unknown>> =>
  new Promise((resolve) => {
    let settled = false;
    let size = 0;
    const chunks: Buffer[] = [];
    const finish = (result: CommentsResult<unknown>) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBodyBytes) {
        req.destroy();
        finish(
          commentFailure(
            "invalid_input",
            "Request body exceeds the 1 MB limit",
            "Send a smaller JSON payload.",
          ),
        );
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        finish(
          commentSuccess(JSON.parse(Buffer.concat(chunks).toString("utf8"))),
        );
      } catch (cause) {
        finish(
          commentFailure(
            "invalid_input",
            "Request body is not valid JSON",
            "Send a JSON object with an action field.",
            undefined,
            cause,
          ),
        );
      }
    });
    req.on("error", (cause) =>
      finish(
        commentFailure(
          "invalid_input",
          "Cannot read the request body",
          "Retry the request.",
          undefined,
          cause,
        ),
      ),
    );
  });

const httpStatusFor = (type: CommentsErrorType): number => {
  switch (type) {
    case "not_found":
      return 404;
    case "revision_conflict":
      return 409;
    case "internal":
      return 500;
    case "invalid_input":
      return 400;
  }
};

const respondCommentsError = (
  res: ServerResponse,
  paths: CommentsPaths,
  cause: unknown,
): void => {
  const outcome = commentsErrorOutcome(paths, cause);
  jsonResponse(res, outcome.status, outcome.payload);
};

const browserDelivery = ({
  attempted,
  ok,
  attempts,
  status,
}: Awaited<ReturnType<typeof createCommentOnDisk>>["webhookDelivery"]) => ({
  attempted,
  ok,
  attempts,
  status,
});

const authorProperty = (
  author: CommentAuthor | undefined,
): Readonly<{ author?: CommentAuthor }> =>
  author === undefined ? {} : { author };

const actorProperty = (
  actor: CommentAuthor | undefined,
): Readonly<{ actor?: CommentAuthor }> =>
  actor === undefined ? {} : { actor };

const proposalProperty = (
  proposalId: string | undefined,
): Readonly<{ proposalId?: string }> =>
  proposalId === undefined ? {} : { proposalId };

const expectedRevisionProperty = (
  baseRevision: number | undefined,
): Readonly<{ expectedRevision?: number }> =>
  baseRevision === undefined ? {} : { expectedRevision: baseRevision };

const stateEnvelopeData = async (
  paths: CommentsPaths,
): Promise<
  Readonly<{ threads: unknown; eventSeq: number; planRevision: number }>
> => {
  const listed = await listComments(paths);
  return {
    threads: listed.sidecar.threads,
    eventSeq: listed.sidecar.eventSeq,
    planRevision: listed.plan.revision,
  };
};

const createCommentResponse = async (
  paths: CommentsPaths,
  body: Schema.Schema.Type<typeof CreateRequestSchema>,
  requireWatcher: () => void,
): Promise<Readonly<{ status: number; payload: unknown }>> => {
  try {
    requireWatcher();
    const result = await createCommentOnDisk(
      paths,
      {
        target: body.target,
        text: body.text,
        ...authorProperty(body.author),
      },
      undefined,
      requireWatcher,
    );
    const state = await stateEnvelopeData(paths);
    return {
      status: 201,
      payload: success("comments.created", {
        thread: result.thread,
        event: result.event,
        webhookDelivery: browserDelivery(result.webhookDelivery),
        ...state,
      }),
    };
  } catch (cause) {
    return commentsErrorOutcome(paths, cause);
  }
};

const replyToCommentResponse = async (
  paths: CommentsPaths,
  body: Schema.Schema.Type<typeof ReplyRequestSchema>,
  requireWatcher: () => void,
): Promise<Readonly<{ status: number; payload: unknown }>> => {
  try {
    requireWatcher();
    const result = await replyToCommentOnDisk(
      paths,
      {
        threadId: body.threadId,
        text: body.text,
        ...authorProperty(body.author),
      },
      undefined,
      requireWatcher,
    );
    const state = await stateEnvelopeData(paths);
    return {
      status: 200,
      payload: success("comments.replied", {
        thread: result.thread,
        event: result.event,
        webhookDelivery: browserDelivery(result.webhookDelivery),
        ...state,
      }),
    };
  } catch (cause) {
    return commentsErrorOutcome(paths, cause);
  }
};

const decideProposalResponse = async (
  paths: CommentsPaths,
  body:
    | Schema.Schema.Type<typeof ApproveRequestSchema>
    | Schema.Schema.Type<typeof RejectRequestSchema>,
): Promise<Readonly<{ status: number; payload: unknown }>> => {
  try {
    const input = {
      threadId: body.threadId,
      ...proposalProperty(body.proposalId),
      ...actorProperty(body.actor),
    };
    const result =
      body.action === "approve"
        ? await approveCommentOnDisk(paths, {
            ...input,
            ...expectedRevisionProperty(body.baseRevision),
          })
        : await rejectCommentOnDisk(paths, input);
    const state = await stateEnvelopeData(paths);
    return {
      status: 200,
      payload: success(
        body.action === "approve" ? "comments.approved" : "comments.rejected",
        {
          thread: result.thread,
          proposal: result.proposal,
          idempotent: result.idempotent,
          webhookDelivery: browserDelivery(result.webhookDelivery),
          ...state,
        },
      ),
    };
  } catch (cause) {
    return commentsErrorOutcome(paths, cause);
  }
};

const changeThreadStatusResponse = async (
  paths: CommentsPaths,
  body:
    | Schema.Schema.Type<typeof ResolveRequestSchema>
    | Schema.Schema.Type<typeof ReopenRequestSchema>,
): Promise<Readonly<{ status: number; payload: unknown }>> => {
  try {
    const result = await changeThreadStatusOnDisk(paths, {
      threadId: body.threadId,
      action: body.action,
      ...actorProperty(body.actor),
    });
    const state = await stateEnvelopeData(paths);
    return {
      status: 200,
      payload: success(
        body.action === "resolve" ? "comments.resolved" : "comments.reopened",
        {
          thread: result.thread,
          idempotent: result.idempotent,
          webhookDelivery: browserDelivery(result.webhookDelivery),
          ...state,
        },
      ),
    };
  } catch (cause) {
    return commentsErrorOutcome(paths, cause);
  }
};

const commentsErrorOutcome = (
  paths: CommentsPaths,
  cause: unknown,
): Readonly<{ status: number; payload: unknown }> => {
  if (cause instanceof WatcherUnavailable)
    return {
      status: 503,
      payload: {
        ...failure(
          "invalid_input",
          cause.message,
          "Start a registered comments watcher and retry.",
        ),
        code: "watcher_unavailable",
      },
    };
  if (cause instanceof CommentsError && cause.type !== "internal") {
    const message = cause.message
      .replaceAll(paths.sidecarPath, "the comments sidecar")
      .replaceAll(paths.planPath, "the plan");
    return {
      status: httpStatusFor(cause.type),
      payload: errorEnvelope(cause.type, message, cause.hint),
    };
  }
  return {
    status: 500,
    payload: errorEnvelope(
      "internal",
      "The loopback viewer could not complete this request",
      "Check the plan and sidecar using the comments CLI.",
    ),
  };
};

const postBodyOutcome = (
  paths: CommentsPaths,
  body: Schema.Schema.Type<typeof RequestBodySchema>,
  requireWatcher: () => void,
): Promise<Readonly<{ status: number; payload: unknown }>> =>
  pipe(
    body,
    Match.value,
    Match.discriminator("action")("create", (request) =>
      createCommentResponse(paths, request, requireWatcher),
    ),
    Match.discriminator("action")("reply", (request) =>
      replyToCommentResponse(paths, request, requireWatcher),
    ),
    Match.discriminator("action")("approve", (request) =>
      decideProposalResponse(paths, request),
    ),
    Match.discriminator("action")("reject", (request) =>
      decideProposalResponse(paths, request),
    ),
    Match.discriminator("action")("resolve", (request) =>
      changeThreadStatusResponse(paths, request),
    ),
    Match.discriminator("action")("reopen", (request) =>
      changeThreadStatusResponse(paths, request),
    ),
    Match.exhaustive,
  );

export const startCommentsServer = async (
  options: CommentsServerOptions,
): Promise<CommentsServer> => {
  const { paths } = options;
  const presence = new WatcherPresence(paths);
  const watcherConnected = () => presence.isConnected(performance.now());
  const requireWatcher = () => {
    if (!watcherConnected()) throw new WatcherUnavailable();
  };
  // Concurrent sidecar read-modify-write requests would otherwise overwrite each other's changes.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const postCommentsResponse = async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const parsed = await readJsonBody(req);
    if (Either.isLeft(parsed)) {
      jsonResponse(
        res,
        400,
        errorEnvelope(parsed.left.type, parsed.left.message, parsed.left.hint),
      );
      return;
    }
    const decoded = decodeRequestBody(parsed.right);
    if (Either.isLeft(decoded)) {
      jsonResponse(
        res,
        400,
        errorEnvelope(
          "invalid_input",
          `Request body does not match the comments API schema: ${String(decoded.left)}`,
          "Send { action: 'create' | 'reply' | 'approve' | 'reject' | 'resolve' | 'reopen', ... } with valid target, ids and author.",
        ),
      );
      return;
    }
    try {
      const outcome = await enqueue(() =>
        postBodyOutcome(paths, decoded.right, requireWatcher),
      );
      jsonResponse(res, outcome.status, outcome.payload);
    } catch (cause) {
      respondCommentsError(res, paths, cause);
    }
  };

  const getCommentsResponse = async (
    url: URL,
    res: ServerResponse,
  ): Promise<void> => {
    if (url.pathname === "/") {
      try {
        const listed = await listComments(paths);
        const html = renderHtmlDocument({
          plan: listed.plan,
          sidecar: listed.sidecar,
          style: "presentation",
          served: true,
          assetsBase: "/api/assets/",
        });
        textResponse(res, 200, html, "text/html; charset=utf-8");
      } catch (cause) {
        respondCommentsError(res, paths, cause);
      }
      return;
    }
    if (url.pathname === "/api/comments") {
      try {
        const listed = await listComments(paths);
        jsonResponse(
          res,
          200,
          success("comments.state", {
            planRevision: listed.plan.revision,
            eventSeq: listed.sidecar.eventSeq,
            threads: listed.sidecar.threads,
            watcherConnected: watcherConnected(),
          }),
        );
      } catch (cause) {
        respondCommentsError(res, paths, cause);
      }
      return;
    }
    if (url.pathname.startsWith("/api/assets/")) {
      const encoded = url.pathname.slice("/api/assets/".length);
      let filename: string;
      try {
        filename = decodeURIComponent(encoded);
      } catch {
        jsonResponse(
          res,
          400,
          errorEnvelope(
            "invalid_input",
            "Asset name is not valid URL encoding",
            "Use a plain PNG filename inside the comments assets directory.",
          ),
        );
        return;
      }
      if (!assetPathAllowlist.test(filename)) {
        jsonResponse(
          res,
          400,
          errorEnvelope(
            "invalid_input",
            `Asset name '${filename}' is not an allowlisted PNG filename`,
            "Asset names may only contain letters, digits, dots, underscores and hyphens and end in .png.",
          ),
        );
        return;
      }
      const resolved = commentAssetPath(paths, filename);
      if (Either.isLeft(resolved)) {
        jsonResponse(
          res,
          400,
          errorEnvelope(
            resolved.left.type,
            resolved.left.message,
            resolved.left.hint,
          ),
        );
        return;
      }
      try {
        const bytes = await readFile(resolved.right);
        res.writeHead(200, {
          "content-type": "image/png",
          "content-length": bytes.length,
          "cache-control": "no-store",
        });
        res.end(bytes);
      } catch (cause) {
        if ((cause as { code?: string }).code === "ENOENT") {
          jsonResponse(
            res,
            404,
            errorEnvelope(
              "not_found",
              `Asset '${filename}' not found`,
              "Generate the preview or context image first.",
            ),
          );
          return;
        }
        jsonResponse(
          res,
          500,
          errorEnvelope(
            "internal",
            `Cannot read asset '${filename}'`,
            "Check filesystem permissions.",
          ),
        );
      }
      return;
    }
    jsonResponse(
      res,
      404,
      errorEnvelope(
        "not_found",
        `Unknown route '${url.pathname}'`,
        "Use /, /api/comments or /api/assets/<file>.png.",
      ),
    );
  };

  const server = createServer((req, res) => {
    void (async () => {
      const hostHeader = req.headers.host;
      const originHeader = req.headers.origin;
      if (
        !hostHeaderAllowed(hostHeader) ||
        !originAllowed(originHeader, hostHeader)
      ) {
        jsonResponse(
          res,
          403,
          errorEnvelope(
            "invalid_input",
            "Cross-origin or non-loopback request rejected",
            "Use the 127.0.0.1 loopback URL printed by `house-plan comments serve`.",
          ),
        );
        return;
      }
      const url = new URL(req.url ?? "/", `http://${hostHeader}`);
      if (req.method === "POST" && url.pathname === watcherRoute) {
        const scope = req.headers[watcherScopeHeader];
        if (
          originHeader !== undefined ||
          typeof scope !== "string" ||
          !presence.heartbeat(scope, req.socket, performance.now())
        ) {
          jsonResponse(
            res,
            403,
            errorEnvelope(
              "invalid_input",
              "Watcher registration was rejected",
              "Run comments watch with the same plan and sidecar and the loopback viewer port.",
            ),
          );
          return;
        }
        res.writeHead(204, { "cache-control": "no-store" }).end();
        return;
      }
      if (req.method === "GET") {
        await getCommentsResponse(url, res);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/comments") {
        await postCommentsResponse(req, res);
        return;
      }
      jsonResponse(
        res,
        405,
        errorEnvelope(
          "invalid_input",
          `Method ${req.method ?? ""} not allowed on ${url.pathname}`,
          "Use GET for pages/assets and POST /api/comments for mutations.",
        ),
      );
    })().catch((cause) => {
      if (!res.headersSent) respondCommentsError(res, paths, cause);
      else res.end();
    });
  });

  server.keepAliveTimeout = watcherTimeoutMs;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  const port = address.port;
  return {
    url: `http://127.0.0.1:${port}/`,
    host: "127.0.0.1",
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (
            error &&
            (error as { code?: string }).code !== "ERR_SERVER_NOT_RUNNING"
          )
            reject(error);
          else resolve();
        });
        server.closeAllConnections?.();
      }),
  };
};
