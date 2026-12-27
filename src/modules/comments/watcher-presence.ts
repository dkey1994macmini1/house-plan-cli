import { createHash } from "node:crypto";
import { Agent, request } from "node:http";
import type { Socket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { CommentsError } from "./model.js";
import type { CommentsPaths } from "./store.js";

export const watcherHeartbeatIntervalMs = 2000;
export const watcherTimeoutMs = 6000;
export const watcherRoute = "/api/watcher";
export const watcherScopeHeader = "x-house-plan-watch-scope";
export const watcherDeliveredHeader = "x-house-plan-watch-delivered";

const watcherScope = (paths: CommentsPaths): string =>
  createHash("sha256")
    .update(JSON.stringify([paths.planPath, paths.sidecarPath]))
    .digest("hex");

export class WatcherUnavailable extends Error {
  constructor() {
    super("Connect a watcher");
  }
}

export class WatcherPresence {
  private readonly responsiveUntil = new Map<Socket, number>();
  private readonly deliveredByScope = new Map<string, number>();
  private readonly scope: string;

  constructor(paths: CommentsPaths) {
    this.scope = watcherScope(paths);
  }

  heartbeat(scope: string, socket: Socket, now: number): boolean {
    if (scope !== this.scope) return false;
    if (!this.responsiveUntil.has(socket)) {
      socket.once("close", () => this.responsiveUntil.delete(socket));
    }
    this.responsiveUntil.set(socket, now + watcherTimeoutMs);
    return true;
  }

  recordDelivered(scope: string, deliveredSeq: number): boolean {
    if (scope !== this.scope) return false;
    if (!Number.isInteger(deliveredSeq) || deliveredSeq < 0) return false;
    const current = this.deliveredByScope.get(scope);
    if (current === undefined || deliveredSeq > current) {
      this.deliveredByScope.set(scope, deliveredSeq);
    }
    return true;
  }

  deliveredSeq(): number | null {
    return this.deliveredByScope.get(this.scope) ?? null;
  }

  isConnected(now: number): boolean {
    for (const [socket, deadline] of this.responsiveUntil) {
      if (!socket.destroyed && !socket.readableEnded && now < deadline)
        return true;
    }
    return false;
  }
}

export type WatcherRegistrationOptions = Readonly<{
  projectSlug?: string;
}>;

export class WatcherRegistration {
  private readonly agent = new Agent({ keepAlive: true, maxSockets: 1 });
  private readonly scope: string;
  private readonly route: string;
  private readonly registrationHint: string;

  constructor(
    paths: CommentsPaths,
    private readonly port: number,
    options: WatcherRegistrationOptions = {},
  ) {
    this.scope = watcherScope(paths);
    this.route =
      options.projectSlug === undefined
        ? watcherRoute
        : `/api/projects/${encodeURIComponent(options.projectSlug)}/watcher`;
    this.registrationHint =
      options.projectSlug === undefined
        ? "Use the same --plan and --comments paths and the port from comments serve."
        : "Use the same --project SLUG and registry paths and the port from comments serve.";
  }

  async heartbeat(signal: AbortSignal): Promise<void> {
    const status = await this.postWatcher(
      { [watcherScopeHeader]: this.scope },
      signal,
    );
    if (status === 204) return;
    throw new CommentsError(
      "invalid_input",
      "The loopback viewer did not accept watcher registration",
      this.registrationHint,
    );
  }

  async reportDelivered(
    deliveredSeq: number,
    signal: AbortSignal,
  ): Promise<void> {
    const status = await this.postWatcher(
      {
        [watcherScopeHeader]: this.scope,
        [watcherDeliveredHeader]: String(deliveredSeq),
      },
      signal,
    );
    if (status === 204) return;
    throw new CommentsError(
      "invalid_input",
      "The loopback viewer did not accept the delivered cursor",
      this.registrationHint,
    );
  }

  private async postWatcher(
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<number | undefined> {
    for (const waitMs of [250, 500]) {
      try {
        return await this.requestWatcher(headers, signal);
      } catch {
        signal.throwIfAborted();
        await delay(waitMs, undefined, { signal });
      }
    }
    try {
      return await this.requestWatcher(headers, signal);
    } catch (cause) {
      signal.throwIfAborted();
      throw new CommentsError(
        "internal",
        "Cannot reach the loopback comments viewer",
        "Start comments serve and restart the watcher with its port and your saved cursor.",
        undefined,
        cause,
      );
    }
  }

  private requestWatcher(
    headers: Record<string, string>,
    signal: AbortSignal,
  ): Promise<number | undefined> {
    return new Promise((resolve, reject) => {
      const heartbeat = request(
        {
          host: "127.0.0.1",
          port: this.port,
          path: this.route,
          method: "POST",
          headers,
          agent: this.agent,
          signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
        },
        (response) => {
          response.once("error", reject);
          response.once("end", () => resolve(response.statusCode));
          response.resume();
        },
      );
      heartbeat.once("error", reject);
      heartbeat.end();
    });
  }

  close(): void {
    this.agent.destroy();
  }
}
