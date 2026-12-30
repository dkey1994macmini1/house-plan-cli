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
import type { Diagnostic } from "../plan/index.js";
import { failure, success } from "../plan/index.js";
import type { ProjectIdentity, ProjectPathSet } from "../projects/index.js";
import {
  type ProjectSwitcherEntry,
  renderHtmlDocument,
  renderPlanViewUpdate,
} from "./html-viewer.js";
import {
  type CommentAuthor,
  CommentsError,
  type CommentsErrorType,
  type CommentsResult,
  commentFailure,
  commentSuccess,
  type WebhookConfig,
} from "./model.js";
import {
  type AreaDrawingPayload,
  AreaDrawingSchema,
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
  watcherDeliveredHeader,
  watcherRoute,
  watcherScopeHeader,
  watcherTimeoutMs,
} from "./watcher-presence.js";
import { isLoopbackHostname } from "./webhook.js";

export type ServedProject = ProjectIdentity &
  Readonly<{
    paths: ProjectPathSet;
    webhookFallback?: WebhookConfig;
  }>;

/**
 * Structural versions error returned through the injected versions port; kept
 * local so comments never imports versions (versions depends on comments).
 */
export type VersionsServiceError = Readonly<{
  type: CommentsErrorType;
  message: string;
  hint: string;
  diagnostics?: readonly Diagnostic[];
}>;

export type VersionsServicePort = Readonly<{
  list: (paths: ProjectPathSet) => Promise<unknown>;
  save: (
    paths: ProjectPathSet,
    input: Readonly<{ label?: string }>,
  ) => Promise<unknown>;
  revert: (
    paths: ProjectPathSet,
    input: Readonly<{ versionId: string; expectedRevision: number }>,
  ) => Promise<unknown>;
}>;

export type SinglePlanServerOptions = Readonly<{
  paths: CommentsPaths;
  versionsDir?: string;
  project?: ProjectIdentity;
  versions: VersionsServicePort;
  port?: number;
}>;

export type RegistrySnapshot = Readonly<{
  projects: readonly ServedProject[];
  activeProject?: string;
}>;

export type RegistryServerOptions = Readonly<{
  projects: readonly ServedProject[];
  activeProject?: string;
  reloadRegistry?: () => Promise<RegistrySnapshot | null>;
  versions: VersionsServicePort;
  port?: number;
}>;

export type CommentsServerOptions =
  | SinglePlanServerOptions
  | RegistryServerOptions;

export type CommentsServer = Readonly<{
  url: string;
  host: "127.0.0.1";
  port: number;
  close: () => Promise<void>;
}>;

type ProjectRuntime = Readonly<{
  identity: ProjectIdentity | null;
  paths: ProjectPathSet;
  commentsPaths: CommentsPaths;
  presence: WatcherPresence;
  watcherState: () => Readonly<{
    watcherConnected: boolean;
    watcherDeliveredSeq: number | null;
  }>;
  requireWatcher: () => void;
  enqueue: <T>(task: () => Promise<T>) => Promise<T>;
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
  drawing: Schema.optionalWith(AreaDrawingSchema, { exact: true }),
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

const SaveVersionRequestSchema = Schema.Struct({
  action: Schema.Literal("save"),
  label: Schema.optionalWith(Schema.String, { exact: true }),
});

const RevertVersionRequestSchema = Schema.Struct({
  action: Schema.Literal("revert"),
  versionId: NonEmptyString,
  expectedRevision: Schema.Number,
});

const VersionsRequestBodySchema = Schema.Union(
  SaveVersionRequestSchema,
  RevertVersionRequestSchema,
);

const decodeRequestBody = Schema.decodeUnknownEither(RequestBodySchema);
const decodeVersionsRequestBody = Schema.decodeUnknownEither(
  VersionsRequestBodySchema,
);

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

const redirectResponse = (res: ServerResponse, location: string): void => {
  res.writeHead(302, {
    location,
    "content-length": 0,
    "cache-control": "no-store",
  });
  res.end();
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

const commentsErrorOutcome = (
  runtime: ProjectRuntime,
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
      .replaceAll(runtime.commentsPaths.sidecarPath, "the comments sidecar")
      .replaceAll(runtime.commentsPaths.planPath, "the plan");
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

const respondCommentsError = (
  res: ServerResponse,
  runtime: ProjectRuntime,
  cause: unknown,
): void => {
  const outcome = commentsErrorOutcome(runtime, cause);
  jsonResponse(res, outcome.status, outcome.payload);
};

const redactVersionPaths = (runtime: ProjectRuntime, message: string): string =>
  message
    .replaceAll(runtime.paths.planPath, "the plan")
    .replaceAll(runtime.commentsPaths.sidecarPath, "the comments sidecar")
    .replaceAll(runtime.paths.versionsDir, "the versions directory");

const versionsServiceErrorTypes: readonly CommentsErrorType[] = [
  "invalid_input",
  "revision_conflict",
  "not_found",
  "internal",
];

const isVersionsServiceErrorType = (
  value: unknown,
): value is CommentsErrorType =>
  typeof value === "string" &&
  (versionsServiceErrorTypes as readonly string[]).includes(value);

const isVersionsServiceError = (
  cause: unknown,
): cause is Error & VersionsServiceError =>
  cause instanceof Error &&
  "type" in cause &&
  isVersionsServiceErrorType(cause.type) &&
  "hint" in cause &&
  typeof cause.hint === "string" &&
  (!("diagnostics" in cause) ||
    cause.diagnostics === undefined ||
    Array.isArray(cause.diagnostics));

const versionsErrorOutcome = (
  runtime: ProjectRuntime,
  cause: unknown,
): Readonly<{ status: number; payload: unknown }> => {
  if (isVersionsServiceError(cause)) {
    const message = redactVersionPaths(runtime, cause.message);
    const hint = redactVersionPaths(runtime, cause.hint);
    return {
      status: httpStatusFor(cause.type),
      payload: failure(cause.type, message, hint, cause.diagnostics),
    };
  }
  return {
    status: 500,
    payload: errorEnvelope(
      "internal",
      "The loopback viewer could not complete this request",
      "Check the plan and version store using the versions CLI.",
    ),
  };
};

const respondVersionsError = (
  res: ServerResponse,
  runtime: ProjectRuntime,
  cause: unknown,
): void => {
  const outcome = versionsErrorOutcome(runtime, cause);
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

const drawingProperty = (
  drawing: AreaDrawingPayload | undefined,
): Readonly<{ drawing?: AreaDrawingPayload }> =>
  drawing === undefined ? {} : { drawing };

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
  runtime: ProjectRuntime,
): Promise<
  Readonly<{
    threads: unknown;
    eventSeq: number;
    planRevision: number;
    watcherConnected: boolean;
    watcherDeliveredSeq: number | null;
  }>
> => {
  const listed = await listComments(runtime.commentsPaths);
  return {
    threads: listed.sidecar.threads,
    eventSeq: listed.sidecar.eventSeq,
    planRevision: listed.plan.revision,
    ...runtime.watcherState(),
  };
};

const createCommentResponse = async (
  runtime: ProjectRuntime,
  body: Schema.Schema.Type<typeof CreateRequestSchema>,
): Promise<Readonly<{ status: number; payload: unknown }>> => {
  try {
    runtime.requireWatcher();
    const result = await createCommentOnDisk(
      runtime.commentsPaths,
      {
        target: body.target,
        text: body.text,
        ...authorProperty(body.author),
        ...drawingProperty(body.drawing),
      },
      undefined,
      runtime.requireWatcher,
    );
    const state = await stateEnvelopeData(runtime);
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
    return commentsErrorOutcome(runtime, cause);
  }
};

const replyToCommentResponse = async (
  runtime: ProjectRuntime,
  body: Schema.Schema.Type<typeof ReplyRequestSchema>,
): Promise<Readonly<{ status: number; payload: unknown }>> => {
  try {
    runtime.requireWatcher();
    const result = await replyToCommentOnDisk(
      runtime.commentsPaths,
      {
        threadId: body.threadId,
        text: body.text,
        ...authorProperty(body.author),
      },
      undefined,
      runtime.requireWatcher,
    );
    const state = await stateEnvelopeData(runtime);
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
    return commentsErrorOutcome(runtime, cause);
  }
};

const decideProposalResponse = async (
  runtime: ProjectRuntime,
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
        ? await approveCommentOnDisk(runtime.commentsPaths, {
            ...input,
            ...expectedRevisionProperty(body.baseRevision),
          })
        : await rejectCommentOnDisk(runtime.commentsPaths, input);
    const state = await stateEnvelopeData(runtime);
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
    return commentsErrorOutcome(runtime, cause);
  }
};

const changeThreadStatusResponse = async (
  runtime: ProjectRuntime,
  body:
    | Schema.Schema.Type<typeof ResolveRequestSchema>
    | Schema.Schema.Type<typeof ReopenRequestSchema>,
): Promise<Readonly<{ status: number; payload: unknown }>> => {
  try {
    const result = await changeThreadStatusOnDisk(runtime.commentsPaths, {
      threadId: body.threadId,
      action: body.action,
      ...actorProperty(body.actor),
    });
    const state = await stateEnvelopeData(runtime);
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
    return commentsErrorOutcome(runtime, cause);
  }
};

const postBodyOutcome = (
  runtime: ProjectRuntime,
  body: Schema.Schema.Type<typeof RequestBodySchema>,
): Promise<Readonly<{ status: number; payload: unknown }>> =>
  pipe(
    body,
    Match.value,
    Match.discriminator("action")("create", (request) =>
      createCommentResponse(runtime, request),
    ),
    Match.discriminator("action")("reply", (request) =>
      replyToCommentResponse(runtime, request),
    ),
    Match.discriminator("action")("approve", (request) =>
      decideProposalResponse(runtime, request),
    ),
    Match.discriminator("action")("reject", (request) =>
      decideProposalResponse(runtime, request),
    ),
    Match.discriminator("action")("resolve", (request) =>
      changeThreadStatusResponse(runtime, request),
    ),
    Match.discriminator("action")("reopen", (request) =>
      changeThreadStatusResponse(runtime, request),
    ),
    Match.exhaustive,
  );

const listVersionsResponse = async (
  runtime: ProjectRuntime,
  versions: VersionsServicePort,
  res: ServerResponse,
): Promise<void> => {
  try {
    const listed = await versions.list(runtime.paths);
    jsonResponse(res, 200, success("versions.list", listed));
  } catch (cause) {
    respondVersionsError(res, runtime, cause);
  }
};

const versionsPostOutcome = (
  runtime: ProjectRuntime,
  versions: VersionsServicePort,
  body: Schema.Schema.Type<typeof VersionsRequestBodySchema>,
): Promise<Readonly<{ status: number; payload: unknown }>> =>
  pipe(
    body,
    Match.value,
    Match.discriminator("action")("save", async (request) => {
      try {
        const saved = await versions.save(
          runtime.paths,
          request.label === undefined ? {} : { label: request.label },
        );
        return {
          status: 200,
          payload: success("versions.saved", saved),
        };
      } catch (cause) {
        return versionsErrorOutcome(runtime, cause);
      }
    }),
    Match.discriminator("action")("revert", async (request) => {
      try {
        const reverted = await versions.revert(runtime.paths, {
          versionId: request.versionId,
          expectedRevision: request.expectedRevision,
        });
        return {
          status: 200,
          payload: success("versions.reverted", reverted),
        };
      } catch (cause) {
        return versionsErrorOutcome(runtime, cause);
      }
    }),
    Match.exhaustive,
  );

const postVersionsResponse = async (
  runtime: ProjectRuntime,
  versions: VersionsServicePort,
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
  const decoded = decodeVersionsRequestBody(parsed.right);
  if (Either.isLeft(decoded)) {
    jsonResponse(
      res,
      400,
      errorEnvelope(
        "invalid_input",
        `Request body does not match the versions API schema: ${String(decoded.left)}`,
        "Send { action: 'save', label? } or { action: 'revert', versionId, expectedRevision }.",
      ),
    );
    return;
  }
  try {
    const outcome = await runtime.enqueue(() =>
      versionsPostOutcome(runtime, versions, decoded.right),
    );
    jsonResponse(res, outcome.status, outcome.payload);
  } catch (cause) {
    respondVersionsError(res, runtime, cause);
  }
};

const createMutationQueue = () => {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const next = queue.then(task, task);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
};

const projectRuntimeFor = (input: {
  readonly identity: ProjectIdentity | null;
  readonly paths: ProjectPathSet;
  readonly commentsPaths: CommentsPaths;
}): ProjectRuntime => {
  const presence = new WatcherPresence(input.commentsPaths);
  const watcherConnected = () => presence.isConnected(performance.now());
  return {
    identity: input.identity,
    paths: input.paths,
    commentsPaths: input.commentsPaths,
    presence,
    watcherState: () => ({
      watcherConnected: watcherConnected(),
      watcherDeliveredSeq: presence.deliveredSeq(),
    }),
    requireWatcher: () => {
      if (!watcherConnected()) throw new WatcherUnavailable();
    },
    enqueue: createMutationQueue(),
  };
};

const commentsPathsForServedProject = (
  project: ServedProject,
): CommentsPaths => ({
  planPath: project.paths.planPath,
  sidecarPath: project.paths.sidecarPath,
  assetsDir: project.paths.assetsDir,
  ...(project.webhookFallback !== undefined
    ? { webhookFallback: project.webhookFallback }
    : {}),
});

const singlePlanRuntime = (
  options: SinglePlanServerOptions,
): ProjectRuntime => {
  const versionsDir =
    options.versionsDir ?? `${options.paths.planPath}.versions`;
  return projectRuntimeFor({
    identity: options.project ?? null,
    paths: {
      planPath: options.paths.planPath,
      sidecarPath: options.paths.sidecarPath,
      assetsDir: options.paths.assetsDir,
      versionsDir,
    },
    commentsPaths: options.paths,
  });
};

const serveProjectPage = async (
  runtime: ProjectRuntime,
  res: ServerResponse,
  page: Readonly<{
    assetsBase: string;
    apiBase: string;
    versionsApi: string;
    planApi: string;
    project?: ProjectIdentity;
    projects?: readonly ProjectSwitcherEntry[];
  }>,
): Promise<void> => {
  try {
    const listed = await listComments(runtime.commentsPaths);
    const html = renderHtmlDocument({
      plan: listed.plan,
      sidecar: listed.sidecar,
      style: "presentation",
      served: true,
      assetsBase: page.assetsBase,
      apiBase: page.apiBase,
      versionsApi: page.versionsApi,
      planApi: page.planApi,
      ...(page.project !== undefined ? { project: page.project } : {}),
      ...(page.projects !== undefined ? { projects: page.projects } : {}),
    });
    textResponse(res, 200, html, "text/html; charset=utf-8");
  } catch (cause) {
    respondCommentsError(res, runtime, cause);
  }
};

const serveState = async (
  runtime: ProjectRuntime,
  res: ServerResponse,
): Promise<void> => {
  try {
    const listed = await listComments(runtime.commentsPaths);
    jsonResponse(
      res,
      200,
      success("comments.state", {
        planRevision: listed.plan.revision,
        eventSeq: listed.sidecar.eventSeq,
        threads: listed.sidecar.threads,
        ...runtime.watcherState(),
      }),
    );
  } catch (cause) {
    respondCommentsError(res, runtime, cause);
  }
};

const servePlanView = async (
  runtime: ProjectRuntime,
  res: ServerResponse,
): Promise<void> => {
  try {
    const listed = await listComments(runtime.commentsPaths);
    jsonResponse(
      res,
      200,
      success("plan.view", renderPlanViewUpdate(listed.plan)),
    );
  } catch (cause) {
    respondCommentsError(res, runtime, cause);
  }
};

const serveAsset = async (
  runtime: ProjectRuntime,
  encodedFilename: string,
  res: ServerResponse,
): Promise<void> => {
  let filename: string;
  try {
    filename = decodeURIComponent(encodedFilename);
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
  const resolved = commentAssetPath(runtime.commentsPaths, filename);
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
};

const postCommentsResponse = async (
  runtime: ProjectRuntime,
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
        "Send { action: 'create' | 'reply' | 'approve' | 'reject' | 'resolve' | 'reopen', ... } with valid target, ids, author and bounded area drawing strokes.",
      ),
    );
    return;
  }
  try {
    const outcome = await runtime.enqueue(() =>
      postBodyOutcome(runtime, decoded.right),
    );
    jsonResponse(res, outcome.status, outcome.payload);
  } catch (cause) {
    respondCommentsError(res, runtime, cause);
  }
};

const watcherResponse = (
  runtime: ProjectRuntime,
  req: IncomingMessage,
  res: ServerResponse,
): void => {
  const scope = req.headers[watcherScopeHeader];
  const deliveredHeader = req.headers[watcherDeliveredHeader];
  if (
    req.headers.origin !== undefined ||
    typeof scope !== "string" ||
    !runtime.presence.heartbeat(scope, req.socket, performance.now())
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
  if (deliveredHeader !== undefined) {
    const deliveredText =
      typeof deliveredHeader === "string" ? deliveredHeader.trim() : "";
    if (!/^[0-9]+$/.test(deliveredText)) {
      jsonResponse(
        res,
        400,
        errorEnvelope(
          "invalid_input",
          "Watcher delivered cursor must be a non-negative integer",
          "Report the last delivered event seq with the same watcher scope.",
        ),
      );
      return;
    }
    if (!runtime.presence.recordDelivered(scope, Number(deliveredText))) {
      jsonResponse(
        res,
        403,
        errorEnvelope(
          "invalid_input",
          "Watcher delivered cursor was rejected",
          "Run comments watch with the same plan and sidecar and the loopback viewer port.",
        ),
      );
      return;
    }
  }
  res.writeHead(204, { "cache-control": "no-store" }).end();
};

const methodNotAllowed = (
  res: ServerResponse,
  method: string | undefined,
  path: string,
  hint: string,
): void => {
  jsonResponse(
    res,
    405,
    errorEnvelope(
      "invalid_input",
      `Method ${method ?? ""} not allowed on ${path}`,
      hint,
    ),
  );
};

const singleProjectWatcherPath = (runtime: ProjectRuntime): string | null =>
  runtime.identity === null
    ? null
    : `/api/projects/${encodeURIComponent(runtime.identity.slug)}/watcher`;

type SinglePlanRoute =
  | Readonly<{ kind: "registerWatcher" }>
  | Readonly<{ kind: "serveViewerPage" }>
  | Readonly<{ kind: "serveCommentState" }>
  | Readonly<{ kind: "servePlanView" }>
  | Readonly<{ kind: "listVersions" }>
  | Readonly<{ kind: "serveAsset"; encodedFilename: string }>
  | Readonly<{ kind: "mutateComments" }>
  | Readonly<{ kind: "mutateVersions" }>
  | Readonly<{ kind: "methodNotAllowed"; hint: string }>
  | Readonly<{ kind: "unknownRoute"; message: string; hint: string }>;

const singlePlanWatcherRequestMatches = (
  runtime: ProjectRuntime,
  method: string | undefined,
  pathname: string,
): boolean => {
  if (method !== "POST") return false;
  const projectWatcher = singleProjectWatcherPath(runtime);
  return pathname === watcherRoute || pathname === projectWatcher;
};

const resolveSinglePlanRoute = (
  runtime: ProjectRuntime,
  req: IncomingMessage,
  pathname: string,
): SinglePlanRoute => {
  if (singlePlanWatcherRequestMatches(runtime, req.method, pathname))
    return { kind: "registerWatcher" };
  if (req.method === "GET") return resolveSinglePlanGetRoute(pathname);
  if (req.method === "POST") return resolveSinglePlanPostRoute(pathname);
  return singlePlanMethodNotAllowedRoute();
};

const resolveSinglePlanGetRoute = (pathname: string): SinglePlanRoute => {
  if (pathname === "/") return { kind: "serveViewerPage" };
  if (pathname === "/api/comments") return { kind: "serveCommentState" };
  if (pathname === "/api/plan") return { kind: "servePlanView" };
  if (pathname === "/api/versions") return { kind: "listVersions" };
  if (pathname.startsWith("/api/assets/"))
    return {
      kind: "serveAsset",
      encodedFilename: pathname.slice("/api/assets/".length),
    };
  return {
    kind: "unknownRoute",
    message: `Unknown route '${pathname}'`,
    hint: "Use /, /api/comments, /api/plan, /api/versions or /api/assets/<file>.png.",
  };
};

const resolveSinglePlanPostRoute = (pathname: string): SinglePlanRoute => {
  if (pathname === "/api/comments") return { kind: "mutateComments" };
  if (pathname === "/api/versions") return { kind: "mutateVersions" };
  return singlePlanMethodNotAllowedRoute();
};

const singlePlanMethodNotAllowedRoute = (): SinglePlanRoute => ({
  kind: "methodNotAllowed",
  hint: "Use GET for pages/assets/plan/versions and POST /api/comments or /api/versions for mutations.",
});

const serveSinglePlanRequest = async (
  runtime: ProjectRuntime,
  versions: VersionsServicePort,
  req: IncomingMessage,
  url: URL,
  res: ServerResponse,
): Promise<void> => {
  const route = resolveSinglePlanRoute(runtime, req, url.pathname);
  await respondToSinglePlanRoute(
    runtime,
    versions,
    route,
    req,
    url.pathname,
    res,
  );
};

const serveSinglePlanViewerPage = async (
  runtime: ProjectRuntime,
  res: ServerResponse,
): Promise<void> => {
  const identity = runtime.identity;
  await serveProjectPage(runtime, res, {
    assetsBase: "/api/assets/",
    apiBase: "/api/comments",
    versionsApi: "/api/versions",
    planApi: "/api/plan",
    ...(identity !== null ? { project: identity } : {}),
  });
};

const respondToSinglePlanRoute = async (
  runtime: ProjectRuntime,
  versions: VersionsServicePort,
  route: SinglePlanRoute,
  req: IncomingMessage,
  pathname: string,
  res: ServerResponse,
): Promise<void> => {
  await pipe(
    route,
    Match.value,
    Match.discriminator("kind")("registerWatcher", async () => {
      watcherResponse(runtime, req, res);
    }),
    Match.discriminator("kind")("serveViewerPage", async () =>
      serveSinglePlanViewerPage(runtime, res),
    ),
    Match.discriminator("kind")("serveCommentState", async () =>
      serveState(runtime, res),
    ),
    Match.discriminator("kind")("servePlanView", async () =>
      servePlanView(runtime, res),
    ),
    Match.discriminator("kind")("listVersions", async () =>
      listVersionsResponse(runtime, versions, res),
    ),
    Match.discriminator("kind")("serveAsset", async (resolved) =>
      serveAsset(runtime, resolved.encodedFilename, res),
    ),
    Match.discriminator("kind")("mutateComments", async () =>
      postCommentsResponse(runtime, req, res),
    ),
    Match.discriminator("kind")("mutateVersions", async () =>
      postVersionsResponse(runtime, versions, req, res),
    ),
    Match.discriminator("kind")("methodNotAllowed", async (resolved) => {
      methodNotAllowed(res, req.method, pathname, resolved.hint);
    }),
    Match.discriminator("kind")("unknownRoute", async (resolved) => {
      jsonResponse(
        res,
        404,
        errorEnvelope("not_found", resolved.message, resolved.hint),
      );
    }),
    Match.exhaustive,
  );
};

type RegistryContext = Readonly<{
  ordered: readonly ProjectRuntime[];
  bySlug: ReadonlyMap<string, ProjectRuntime>;
  activeSlug: string | null;
}>;

type RegistryRoute =
  | Readonly<{ kind: "redirectToActiveProject" }>
  | Readonly<{ kind: "redirectToProjectPage"; slug: string }>
  | Readonly<{
      kind: "serveViewerPage";
      slug: string;
      runtime: ProjectRuntime;
      project: ProjectIdentity;
    }>
  | Readonly<{ kind: "serveCommentState"; runtime: ProjectRuntime }>
  | Readonly<{ kind: "servePlanView"; runtime: ProjectRuntime }>
  | Readonly<{ kind: "mutateComments"; runtime: ProjectRuntime }>
  | Readonly<{ kind: "listVersions"; runtime: ProjectRuntime }>
  | Readonly<{ kind: "mutateVersions"; runtime: ProjectRuntime }>
  | Readonly<{
      kind: "serveAsset";
      runtime: ProjectRuntime;
      encodedFilename: string;
    }>
  | Readonly<{ kind: "registerWatcher"; runtime: ProjectRuntime }>
  | Readonly<{ kind: "methodNotAllowed"; hint: string }>
  | Readonly<{
      kind: "problem";
      status: number;
      type: CommentsErrorType;
      message: string;
      hint: string;
    }>;

const registryProjectSwitcherEntries = (
  context: RegistryContext,
): readonly ProjectSwitcherEntry[] =>
  context.ordered.flatMap((runtime) =>
    runtime.identity === null
      ? []
      : [
          {
            slug: runtime.identity.slug,
            name: runtime.identity.name,
            agentLabel: runtime.identity.agentLabel,
          },
        ],
  );

type RegistryProblemRoute = Extract<RegistryRoute, { kind: "problem" }>;

const registryProjectNotFoundRoute = (slug: string): RegistryProblemRoute => ({
  kind: "problem",
  status: 404,
  type: "not_found",
  message: `Unknown project '${slug}'`,
  hint: "Open / for the active project or run `house-plan projects list` to inspect slugs.",
});

const invalidProjectSlugEncodingRoute = (): RegistryProblemRoute => ({
  kind: "problem",
  status: 400,
  type: "invalid_input",
  message: "Project slug is not valid URL encoding",
  hint: "Use a registered project slug from `house-plan projects list`.",
});

const resolveRegistryRoute = (
  context: RegistryContext,
  req: IncomingMessage,
  pathname: string,
): RegistryRoute => {
  if (req.method === "GET" && pathname === "/")
    return { kind: "redirectToActiveProject" };
  const pageRoute = resolveRegistryProjectPageRoute(context, req, pathname);
  if (pageRoute !== undefined) return pageRoute;
  const apiRoute = resolveRegistryProjectApiRoute(context, req, pathname);
  if (apiRoute !== undefined) return apiRoute;
  return resolveUnmatchedRegistryRoute(req, pathname);
};

const resolveRegistryProjectPageRoute = (
  context: RegistryContext,
  req: IncomingMessage,
  pathname: string,
): RegistryRoute | undefined => {
  if (!pathname.startsWith("/p/")) return undefined;
  const rest = pathname.slice("/p/".length);
  if (rest.endsWith("/")) {
    const slug = rest.slice(0, -1);
    if (slug.length === 0 || slug.includes("/")) return undefined;
    const runtime = context.bySlug.get(slug);
    if (runtime === undefined) return registryProjectNotFoundRoute(slug);
    if (req.method === "GET" && runtime.identity !== null)
      return {
        kind: "serveViewerPage",
        slug,
        runtime,
        project: runtime.identity,
      };
    return {
      kind: "methodNotAllowed",
      hint: "Use GET for the project viewer page.",
    };
  }
  if (rest.length > 0 && !rest.includes("/")) {
    if (req.method === "GET")
      return { kind: "redirectToProjectPage", slug: rest };
    return {
      kind: "methodNotAllowed",
      hint: "Use GET for the project viewer page.",
    };
  }
  return undefined;
};

const resolveRegistryProjectApiRoute = (
  context: RegistryContext,
  req: IncomingMessage,
  pathname: string,
): RegistryRoute | undefined => {
  if (!pathname.startsWith("/api/projects/")) return undefined;
  const rest = pathname.slice("/api/projects/".length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return undefined;
  const rawSlug = rest.slice(0, slash);
  const suffix = rest.slice(slash);
  let slug: string;
  try {
    slug = decodeURIComponent(rawSlug);
  } catch {
    return invalidProjectSlugEncodingRoute();
  }
  const runtime = context.bySlug.get(slug);
  if (runtime === undefined) return registryProjectNotFoundRoute(slug);
  return resolveProjectApiSuffix(runtime, req, suffix, pathname, slug);
};

const resolveProjectApiSuffix = (
  runtime: ProjectRuntime,
  req: IncomingMessage,
  suffix: string,
  pathname: string,
  slug: string,
): RegistryRoute => {
  if (suffix === "/comments")
    return resolveProjectCommentsApiRoute(runtime, req);
  if (suffix === "/plan") return resolveProjectPlanApiRoute(runtime, req);
  if (suffix === "/versions")
    return resolveProjectVersionsApiRoute(runtime, req);
  if (suffix === "/watcher") return resolveProjectWatcherApiRoute(runtime, req);
  if (suffix.startsWith("/assets/"))
    return resolveProjectAssetApiRoute(
      runtime,
      req,
      suffix.slice("/assets/".length),
    );
  return {
    kind: "problem",
    status: 404,
    type: "not_found",
    message: `Unknown route '${pathname}'`,
    hint: `Use /api/projects/${slug}/comments, /api/projects/${slug}/plan, /api/projects/${slug}/versions, /api/projects/${slug}/assets/<file>.png or /api/projects/${slug}/watcher.`,
  };
};

const resolveProjectPlanApiRoute = (
  runtime: ProjectRuntime,
  req: IncomingMessage,
): RegistryRoute =>
  req.method === "GET"
    ? { kind: "servePlanView", runtime }
    : {
        kind: "methodNotAllowed",
        hint: "Use GET for the project plan view.",
      };

const resolveProjectCommentsApiRoute = (
  runtime: ProjectRuntime,
  req: IncomingMessage,
): RegistryRoute => {
  if (req.method === "GET") return { kind: "serveCommentState", runtime };
  if (req.method === "POST") return { kind: "mutateComments", runtime };
  return {
    kind: "methodNotAllowed",
    hint: "Use GET for project state and POST for comment mutations.",
  };
};

const resolveProjectVersionsApiRoute = (
  runtime: ProjectRuntime,
  req: IncomingMessage,
): RegistryRoute => {
  if (req.method === "GET") return { kind: "listVersions", runtime };
  if (req.method === "POST") return { kind: "mutateVersions", runtime };
  return {
    kind: "methodNotAllowed",
    hint: "Use GET for the version list and POST { action: 'save' | 'revert', ... } for version mutations.",
  };
};

const resolveProjectWatcherApiRoute = (
  runtime: ProjectRuntime,
  req: IncomingMessage,
): RegistryRoute =>
  req.method === "POST"
    ? { kind: "registerWatcher", runtime }
    : {
        kind: "methodNotAllowed",
        hint: "Use POST for watcher registration.",
      };

const resolveProjectAssetApiRoute = (
  runtime: ProjectRuntime,
  req: IncomingMessage,
  encodedFilename: string,
): RegistryRoute =>
  req.method === "GET"
    ? { kind: "serveAsset", runtime, encodedFilename }
    : {
        kind: "methodNotAllowed",
        hint: "Use GET for project assets.",
      };

const resolveUnmatchedRegistryRoute = (
  req: IncomingMessage,
  pathname: string,
): RegistryRoute => {
  if (req.method === "GET" || req.method === "POST")
    return {
      kind: "problem",
      status: 404,
      type: "not_found",
      message: `Unknown route '${pathname}'`,
      hint: "Use /p/<slug>/ for a project viewer or /api/projects/<slug>/... for project APIs.",
    };
  return {
    kind: "methodNotAllowed",
    hint: "Use /p/<slug>/ for a project viewer or /api/projects/<slug>/... for project APIs.",
  };
};

const serveRegistryRequest = async (
  context: RegistryContext,
  versions: VersionsServicePort,
  req: IncomingMessage,
  url: URL,
  res: ServerResponse,
): Promise<void> => {
  const route = resolveRegistryRoute(context, req, url.pathname);
  await respondToRegistryRoute(
    context,
    versions,
    route,
    req,
    url.pathname,
    res,
  );
};

const redirectToActiveRegistryProject = (
  context: RegistryContext,
  res: ServerResponse,
): void => {
  const target =
    (context.activeSlug !== null
      ? context.bySlug.get(context.activeSlug)
      : undefined) ?? context.ordered[0];
  if (target === undefined || target.identity === null) {
    writeRegistryProblem(res, registryProjectNotFoundRoute(""));
    return;
  }
  redirectResponse(res, `/p/${encodeURIComponent(target.identity.slug)}/`);
};

const serveRegistryViewerPage = async (
  context: RegistryContext,
  route: Readonly<{
    slug: string;
    runtime: ProjectRuntime;
    project: ProjectIdentity;
  }>,
  res: ServerResponse,
): Promise<void> => {
  const encodedSlug = encodeURIComponent(route.slug);
  await serveProjectPage(route.runtime, res, {
    assetsBase: `/api/projects/${encodedSlug}/assets/`,
    apiBase: `/api/projects/${encodedSlug}/comments`,
    versionsApi: `/api/projects/${encodedSlug}/versions`,
    planApi: `/api/projects/${encodedSlug}/plan`,
    project: route.project,
    projects: registryProjectSwitcherEntries(context),
  });
};

const writeRegistryProblem = (
  res: ServerResponse,
  problem: RegistryProblemRoute,
): void => {
  jsonResponse(
    res,
    problem.status,
    errorEnvelope(problem.type, problem.message, problem.hint),
  );
};

const respondToRegistryRoute = async (
  context: RegistryContext,
  versions: VersionsServicePort,
  route: RegistryRoute,
  req: IncomingMessage,
  pathname: string,
  res: ServerResponse,
): Promise<void> => {
  await pipe(
    route,
    Match.value,
    Match.discriminator("kind")("redirectToActiveProject", async () => {
      redirectToActiveRegistryProject(context, res);
    }),
    Match.discriminator("kind")("redirectToProjectPage", async (resolved) => {
      redirectResponse(res, `/p/${encodeURIComponent(resolved.slug)}/`);
    }),
    Match.discriminator("kind")("serveViewerPage", async (resolved) => {
      await serveRegistryViewerPage(context, resolved, res);
    }),
    Match.discriminator("kind")("serveCommentState", async (resolved) => {
      await serveState(resolved.runtime, res);
    }),
    Match.discriminator("kind")("servePlanView", async (resolved) => {
      await servePlanView(resolved.runtime, res);
    }),
    Match.discriminator("kind")("mutateComments", async (resolved) => {
      await postCommentsResponse(resolved.runtime, req, res);
    }),
    Match.discriminator("kind")("listVersions", async (resolved) => {
      await listVersionsResponse(resolved.runtime, versions, res);
    }),
    Match.discriminator("kind")("mutateVersions", async (resolved) => {
      await postVersionsResponse(resolved.runtime, versions, req, res);
    }),
    Match.discriminator("kind")("serveAsset", async (resolved) => {
      await serveAsset(resolved.runtime, resolved.encodedFilename, res);
    }),
    Match.discriminator("kind")("registerWatcher", async (resolved) => {
      watcherResponse(resolved.runtime, req, res);
    }),
    Match.discriminator("kind")("methodNotAllowed", async (resolved) => {
      methodNotAllowed(res, req.method, pathname, resolved.hint);
    }),
    Match.discriminator("kind")("problem", async (resolved) => {
      writeRegistryProblem(res, resolved);
    }),
    Match.exhaustive,
  );
};

const sameServedProject = (
  existing: ProjectRuntime,
  candidate: ServedProject,
): boolean => {
  const id = existing.identity;
  if (id === null) return false;
  return (
    id.slug === candidate.slug &&
    id.name === candidate.name &&
    id.agentLabel === candidate.agentLabel &&
    id.agentInstructions === candidate.agentInstructions &&
    existing.paths.planPath === candidate.paths.planPath &&
    existing.paths.sidecarPath === candidate.paths.sidecarPath &&
    existing.paths.assetsDir === candidate.paths.assetsDir &&
    existing.paths.versionsDir === candidate.paths.versionsDir &&
    existing.commentsPaths.webhookFallback?.url ===
      candidate.webhookFallback?.url &&
    existing.commentsPaths.webhookFallback?.allowRemote ===
      candidate.webhookFallback?.allowRemote
  );
};

const syncRegistryContext = (
  current: RegistryContext,
  snapshot: RegistrySnapshot,
): RegistryContext => {
  if (snapshot.projects.length === 0) return current;
  const ordered: ProjectRuntime[] = [];
  const bySlug = new Map<string, ProjectRuntime>();
  for (const project of snapshot.projects) {
    const existing = current.bySlug.get(project.slug);
    const runtime =
      existing !== undefined && sameServedProject(existing, project)
        ? existing
        : projectRuntimeFor({
            identity: project,
            paths: project.paths,
            commentsPaths: commentsPathsForServedProject(project),
          });
    ordered.push(runtime);
    bySlug.set(project.slug, runtime);
  }
  return {
    ordered,
    bySlug,
    activeSlug: snapshot.activeProject ?? null,
  };
};

export const startCommentsServer = async (
  options: CommentsServerOptions,
): Promise<CommentsServer> => {
  const versions = options.versions;
  const registryMode = "projects" in options;
  const reloadRegistry = registryMode ? options.reloadRegistry : undefined;

  let registryContext: RegistryContext | null = null;
  let singleRuntime: ProjectRuntime | null = null;
  if (registryMode) {
    if (options.projects.length === 0)
      throw new CommentsError(
        "invalid_input",
        "The project registry has no projects to serve",
        "Add a project with `house-plan projects add` before starting comments serve --registry.",
      );
    const runtimes = options.projects.map((project) =>
      projectRuntimeFor({
        identity: project,
        paths: project.paths,
        commentsPaths: commentsPathsForServedProject(project),
      }),
    );
    const bySlug = new Map<string, ProjectRuntime>();
    for (const runtime of runtimes) {
      if (runtime.identity !== null) bySlug.set(runtime.identity.slug, runtime);
    }
    registryContext = {
      ordered: runtimes,
      bySlug,
      activeSlug: options.activeProject ?? null,
    };
  } else {
    singleRuntime = singlePlanRuntime(options);
  }

  const refreshRegistryIfChanged = async (): Promise<void> => {
    if (registryContext === null || reloadRegistry === undefined) return;
    try {
      const snapshot = await reloadRegistry();
      if (snapshot !== null)
        registryContext = syncRegistryContext(registryContext, snapshot);
    } catch {
      // Keep the last valid registry snapshot if the file is mid-write or temporarily unreadable.
    }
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
      if (registryContext !== null) {
        await refreshRegistryIfChanged();
        await serveRegistryRequest(registryContext, versions, req, url, res);
      } else if (singleRuntime !== null) {
        await serveSinglePlanRequest(singleRuntime, versions, req, url, res);
      }
    })().catch((cause) => {
      if (!res.headersSent) {
        if (registryContext !== null) {
          jsonResponse(
            res,
            500,
            errorEnvelope(
              "internal",
              "The loopback viewer could not complete this request",
              "Check the plan and sidecar using the comments CLI.",
            ),
          );
        } else if (singleRuntime !== null) {
          respondCommentsError(res, singleRuntime, cause);
        } else {
          res.end();
        }
      } else res.end();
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
