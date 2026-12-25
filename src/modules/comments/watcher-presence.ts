import { createHash } from "node:crypto";
import { Agent, request } from "node:http";
import type { Socket } from "node:net";
import { CommentsError } from "./model.js";
import type { CommentsPaths } from "./store.js";

export const watcherHeartbeatIntervalMs = 2000;
export const watcherTimeoutMs = 6000;
export const watcherRoute = "/api/watcher";
export const watcherScopeHeader = "x-house-plan-watch-scope";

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

  isConnected(now: number): boolean {
    for (const [socket, deadline] of this.responsiveUntil) {
      if (!socket.destroyed && !socket.readableEnded && now < deadline)
        return true;
    }
    return false;
  }
}

export class WatcherRegistration {
  private readonly agent = new Agent({ keepAlive: true, maxSockets: 1 });
  private readonly scope: string;

  constructor(
    paths: CommentsPaths,
    private readonly port: number,
  ) {
    this.scope = watcherScope(paths);
  }

  async heartbeat(signal: AbortSignal): Promise<void> {
    let status: number | undefined;
    try {
      status = await new Promise<number | undefined>((resolve, reject) => {
        const heartbeat = request(
          {
            host: "127.0.0.1",
            port: this.port,
            path: watcherRoute,
            method: "POST",
            headers: { [watcherScopeHeader]: this.scope },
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
    } catch (cause) {
      throw new CommentsError(
        "internal",
        "Cannot reach the loopback comments viewer",
        "Start comments serve and restart the watcher with its port and your saved cursor.",
        undefined,
        cause,
      );
    }
    if (status === 204) return;
    throw new CommentsError(
      "invalid_input",
      "The loopback viewer did not accept watcher registration",
      "Use the same --plan and --comments paths and the port from comments serve.",
    );
  }

  close(): void {
    this.agent.destroy();
  }
}
