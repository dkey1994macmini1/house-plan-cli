import * as Either from "effect/Either";
import type {
  CommentEvent,
  CommentSidecar,
  CommentsResult,
  WebhookConfig,
} from "./model.js";
import { commentFailure, commentSuccess } from "./model.js";

const loopbackHostnames = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export const isLoopbackHostname = (hostname: string): boolean =>
  loopbackHostnames.has(hostname.toLowerCase());

export const validateWebhookUrl = (
  rawUrl: string,
  allowRemote = false,
): CommentsResult<WebhookConfig> => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch (cause) {
    return commentFailure(
      "invalid_input",
      `Webhook URL '${rawUrl}' is not a valid URL`,
      "Pass an http:// or https:// URL such as http://127.0.0.1:8787/hook.",
      undefined,
      cause,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    return commentFailure(
      "invalid_input",
      `Webhook URL must use http or https, got '${parsed.protocol}'`,
      "Pass an http:// or https:// URL such as http://127.0.0.1:8787/hook.",
    );
  if (!isLoopbackHostname(parsed.hostname) && !allowRemote)
    return commentFailure(
      "invalid_input",
      `Webhook host '${parsed.hostname}' is not a loopback address`,
      "Register a 127.0.0.1/localhost webhook, or pass --allow-remote to accept an external receiver.",
    );
  return commentSuccess({ url: parsed.toString(), allowRemote });
};

export const configureWebhook = (
  sidecar: CommentSidecar,
  rawUrl: string,
  allowRemote = false,
): CommentsResult<
  Readonly<{ sidecar: CommentSidecar; webhook: WebhookConfig }>
> => {
  const validated = validateWebhookUrl(rawUrl, allowRemote);
  if (Either.isLeft(validated)) return Either.left(validated.left);
  return commentSuccess({
    sidecar: { ...sidecar, webhook: validated.right },
    webhook: validated.right,
  });
};

export const clearWebhook = (sidecar: CommentSidecar): CommentSidecar => ({
  schemaVersion: sidecar.schemaVersion,
  planRevision: sidecar.planRevision,
  eventSeq: sidecar.eventSeq,
  threads: sidecar.threads,
  events: sidecar.events,
});

export type WebhookDelivery = Readonly<{
  attempted: boolean;
  ok: boolean;
  attempts: number;
  status?: number;
  error?: string;
}>;

export const webhookEnvelope = (
  event: CommentEvent,
  planRevision: number,
): Record<string, unknown> => ({
  schemaVersion: 1,
  type: "comment.event",
  planRevision,
  event,
});

export const webhookTimeoutMs = 3000;

const postOnce = async (
  url: string,
  body: string,
): Promise<
  Readonly<{ ok: boolean; status?: number; error?: string; retryable: boolean }>
> => {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(webhookTimeoutMs),
      redirect: "error",
    });
    return {
      ok: response.ok,
      status: response.status,
      retryable: response.status >= 500,
      ...(response.ok
        ? {}
        : { error: `Webhook receiver responded ${response.status}` }),
    };
  } catch (cause) {
    return {
      ok: false,
      retryable: true,
      error: cause instanceof Error ? cause.message : String(cause),
    };
  }
};

/**
 * Push one event JSON envelope to the registered webhook. Delivery is strictly
 * non-fatal: network errors, timeouts and 5xx responses get one retry, then the
 * result is reported back in the command envelope.
 */
export const deliverWebhook = async (
  webhook: WebhookConfig | undefined,
  payload: Record<string, unknown>,
): Promise<WebhookDelivery> => {
  if (!webhook) return { attempted: false, ok: true, attempts: 0 };
  const body = JSON.stringify(payload);
  const first = await postOnce(webhook.url, body);
  if (first.ok)
    return {
      attempted: true,
      ok: true,
      attempts: 1,
      ...(first.status !== undefined ? { status: first.status } : {}),
    };
  if (!first.retryable)
    return {
      attempted: true,
      ok: false,
      attempts: 1,
      ...(first.status !== undefined ? { status: first.status } : {}),
      ...(first.error !== undefined ? { error: first.error } : {}),
    };
  const second = await postOnce(webhook.url, body);
  return {
    attempted: true,
    ok: second.ok,
    attempts: 2,
    ...(second.status !== undefined ? { status: second.status } : {}),
    ...(second.error !== undefined ? { error: second.error } : {}),
  };
};
