import type { Method } from "@daedalyze/server/protocol";
import type {
  FileLocation,
  HostMessage,
  Notice,
  WebviewMessage,
} from "@daedalyze/ui/src/transport.ts";
import { type CancellationToken, CancellationTokenSource } from "vscode-jsonrpc";

/** Methods the webview may call: the protocol's request table, nothing else. */
export const METHODS = [
  "initialize",
  "workspace/reload",
  "workspace/layers",
  "workspace/ir",
  "workspace/overview",
  "findings/list",
  "context/list",
  "context/get",
  "coverage/get",
  "drift/get",
  "sessions/list",
  "sessions/get",
  "sessions/label",
  "sessions/events",
  "sessions/marks",
  "sessions/hints",
  "component/get",
  "usage/map",
  "structure/get",
  "structure/layout",
  "trends/get",
  "trends/compare",
  "trace/import",
  "live/list",
  "live/crews",
  "live/limits",
  "live/events",
  "tests/get",
  "rules/get",
  "runs/plan",
  "runs/start",
  "runs/state",
  "runs/cancel",
  "create/plan",
  "workspace/used",
  "describe/directories",
  "describe/plan",
  "transfer/plan",
  "handoff/plan",
  "init/plan",
  "edit/preview",
  "edit/apply",
] as const satisfies readonly Method[];

// Fails to compile when the protocol gains a method that is missing above.
// `edit/apply` writes files and `runs/start` spends money, but only with the id of a preview or a
// plan: the UI sends the one it shows. `structure/layout` writes one file, `.daedalyze/layout.json`.
type Missing = Exclude<Method, (typeof METHODS)[number]>;
const allMethods: [Missing] extends [never] ? true : Missing = true;
void allMethods;

const KNOWN = new Set<string>(METHODS);

/** The server is not running: Node is missing, it crashed, or it is restarting. */
export const SERVER_UNAVAILABLE = -32099;
/** The request does not name a protocol method. */
const METHOD_NOT_FOUND = -32601;

export interface ErrorPayload {
  code: number;
  message: string;
  data?: unknown;
}

/** A JSON-RPC error object from anything thrown by a request. */
export function errorPayload(error: unknown): ErrorPayload {
  if (error && typeof error === "object") {
    const { code, message, data } = error as { code?: unknown; message?: unknown; data?: unknown };
    if (typeof code === "number" && Number.isInteger(code)) {
      return {
        code,
        message: typeof message === "string" ? message : "request failed",
        ...(data !== undefined ? { data } : {}),
      };
    }
    if (typeof message === "string") return { code: SERVER_UNAVAILABLE, message };
  }
  return { code: SERVER_UNAVAILABLE, message: String(error) };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value);

/** Validates a message from the webview; `undefined` for anything malformed. */
export function parseHostMessage(data: unknown): HostMessage | undefined {
  if (!isObject(data)) return undefined;
  switch (data.type) {
    case "rpc":
      if (!isId(data.id) || typeof data.method !== "string") return undefined;
      return {
        type: "rpc",
        id: data.id,
        method: data.method,
        ...(data.params !== undefined ? { params: data.params } : {}),
      };
    case "cancel":
      return isId(data.id) ? { type: "cancel", id: data.id } : undefined;
    case "open": {
      const location = data.location;
      if (!isObject(location) || typeof location.file !== "string" || location.file === "") {
        return undefined;
      }
      const line = location.line;
      const valid = typeof line === "number" && Number.isInteger(line) && line >= 1;
      return { type: "open", location: { file: location.file, ...(valid ? { line } : {}) } };
    }
    case "notice": {
      const notice = data.notice;
      if (!isObject(notice) || typeof notice.text !== "string" || !isObject(notice.session)) {
        return undefined;
      }
      const { vendor, sessionId } = notice.session;
      if (typeof vendor !== "string" || typeof sessionId !== "string") return undefined;
      return { type: "notice", notice: { text: notice.text, session: { vendor, sessionId } } };
    }
    case "ready":
      return { type: "ready" };
    default:
      return undefined;
  }
}

export function resultMessage(id: number, result: unknown): WebviewMessage {
  // JSON-RPC needs a `result` member even for `null`/`undefined` results.
  return { type: "rpc", message: { jsonrpc: "2.0", id, result: result ?? null } };
}

export function errorMessage(id: number, error: unknown): WebviewMessage {
  return { type: "rpc", message: { jsonrpc: "2.0", id, error: errorPayload(error) } };
}

export function notificationMessage(method: string, params: unknown): WebviewMessage {
  return {
    type: "rpc",
    message: { jsonrpc: "2.0", method, ...(params !== undefined ? { params } : {}) },
  };
}

/** Sends a request to the server (or fails when it is not running). */
export type SendRequest = (
  method: string,
  params: unknown,
  token?: CancellationToken,
) => Promise<unknown>;

export interface RelayHost {
  send: SendRequest;
  post(message: WebviewMessage): void;
  open(location: FileLocation): void;
  /** Tell the user about a running session. */
  notice(notice: Notice): void;
  /** The UI has loaded and listens to messages. */
  ready(): void;
}

/**
 * Relays JSON-RPC between a webview and the server: requests with their
 * cancellation, responses and notifications. One per webview panel.
 */
export class Relay {
  private readonly pending = new Map<number, CancellationTokenSource>();
  private disposed = false;

  constructor(private readonly host: RelayHost) {}

  /** Handles a raw message from the webview. */
  handle(data: unknown): void {
    if (this.disposed) return;
    const message = parseHostMessage(data);
    if (!message) return;
    switch (message.type) {
      case "rpc":
        void this.request(message.id, message.method, message.params);
        return;
      case "cancel":
        this.pending.get(message.id)?.cancel();
        return;
      case "open":
        this.host.open(message.location);
        return;
      case "notice":
        this.host.notice(message.notice);
        return;
      case "ready":
        this.host.ready();
        return;
    }
  }

  /** Forwards a server notification to the webview. */
  notify(method: string, params: unknown): void {
    if (!this.disposed) this.host.post(notificationMessage(method, params));
  }

  /** Requests in flight: for tests and diagnostics. */
  get inFlight(): number {
    return this.pending.size;
  }

  dispose(): void {
    this.disposed = true;
    for (const source of this.pending.values()) source.cancel();
    this.pending.clear();
  }

  private async request(id: number, method: string, params: unknown): Promise<void> {
    if (!KNOWN.has(method)) {
      this.host.post(
        errorMessage(id, { code: METHOD_NOT_FOUND, message: `unknown method ${method}` }),
      );
      return;
    }
    // A reused id cancels the earlier call: its answer could no longer be told apart.
    this.pending.get(id)?.cancel();
    const source = new CancellationTokenSource();
    this.pending.set(id, source);
    let reply: WebviewMessage;
    try {
      reply = resultMessage(id, await this.host.send(method, params, source.token));
    } catch (error) {
      reply = errorMessage(id, error);
    } finally {
      if (this.pending.get(id) === source) this.pending.delete(id);
      source.dispose();
    }
    if (!this.disposed) this.host.post(reply);
  }
}
