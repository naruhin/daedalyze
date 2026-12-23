import type { Method, Notifications, ParamsOf, ResultOf } from "@daedalyze/server/protocol";

/** A place in the repository: repo-relative file, 1-based line. */
export interface FileLocation {
  file: string;
  line?: number;
}

/** An error returned by the server, with its JSON-RPC code (`ErrorCodes`). */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

export type NotificationListener = <N extends keyof Notifications>(
  method: N,
  params: Notifications[N],
) => void;

/**
 * How the UI reaches the server. The bundle is the same in every shell; only
 * the transport differs: messages to the VS Code extension or the JetBrains
 * plugin, WebSocket in the browser, an in-memory fake in tests.
 */
/** The shell the bundle runs in. */
export type Host = "vscode" | "jetbrains" | "browser" | "test";

/** An IDE shell: it owns the colours and keeps the theme in its own settings. */
export const inEditor = (host: Host): boolean => host === "vscode" || host === "jetbrains";

export interface Transport {
  readonly host: Host;
  request<M extends Method>(
    method: M,
    params: ParamsOf<M>,
    signal?: AbortSignal,
  ): Promise<ResultOf<M>>;
  onNotification(listener: NotificationListener): () => void;
  /** Opens a file of the repository in the host editor; absent where there is no editor. */
  open?(location: FileLocation): void;
  /** Opens the settings of the shell; absent where a link does it (VS Code) or there are none. */
  openSettings?(): void;
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

type Incoming =
  | {
      jsonrpc: "2.0";
      id: number;
      result?: unknown;
      error?: { code: number; message: string; data?: unknown };
    }
  | { jsonrpc: "2.0"; method: string; params?: unknown };

/** Shared bookkeeping of ids, pending calls and listeners for message-based transports. */
class Calls {
  private next = 1;
  private readonly pending = new Map<number, Pending>();
  readonly listeners = new Set<NotificationListener>();

  start(signal: AbortSignal | undefined, send: (id: number) => void, cancel: (id: number) => void) {
    const id = this.next++;
    return new Promise<unknown>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("aborted", "AbortError"));
        return;
      }
      this.pending.set(id, { resolve, reject });
      signal?.addEventListener(
        "abort",
        () => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          cancel(id);
          reject(new DOMException("aborted", "AbortError"));
        },
        { once: true },
      );
      send(id);
    });
  }

  receive(message: Incoming): void {
    if ("method" in message) {
      for (const listener of this.listeners) {
        (listener as (m: string, p: unknown) => void)(message.method, message.params);
      }
      return;
    }
    const call = this.pending.get(message.id);
    if (!call) return;
    this.pending.delete(message.id);
    if (message.error) {
      call.reject(new RpcError(message.error.code, message.error.message, message.error.data));
    } else {
      call.resolve(message.result);
    }
  }

  failAll(error: Error): void {
    for (const call of this.pending.values()) call.reject(error);
    this.pending.clear();
  }

  subscribe(listener: NotificationListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** Messages between the page and its IDE shell (VS Code, JetBrains). */
export type HostMessage =
  | { type: "rpc"; id: number; method: string; params?: unknown }
  | { type: "cancel"; id: number }
  | { type: "open"; location: FileLocation }
  /** Open the settings of the shell; sent by the JetBrains page only. */
  | { type: "settings" }
  | { type: "ready" };

export type WebviewMessage =
  | { type: "rpc"; message: Incoming }
  | {
      /**
       * Open a place: a component (`nodeId`), a session, or a screen. `route`
       * names a route of the UI (`context`, `sessions`, `vendors`, `map`, …);
       * `tab` is the older name and may hold the old tabs (`overview`,
       * `graph`, `context`, `sessions`), mapped to routes.
       */
      type: "focus";
      route?: string;
      tab?: string;
      nodeId?: string;
      session?: { vendor: string; sessionId: string };
    }
  /** The setting `daedalyze.theme` changed (or the editor went high contrast). */
  | { type: "theme"; theme: "ide" | "light" | "dark" | "daedalyze" }
  /** Open the command palette: a JetBrains IDE takes Ctrl+K before the page sees it. */
  | { type: "palette" };

export interface VsCodeApi {
  postMessage(message: HostMessage): void;
}

/**
 * In a VS Code webview or the JCEF panel of a JetBrains IDE: JSON-RPC relayed
 * by the shell over messages.
 */
export function shellTransport(
  host: "vscode" | "jetbrains",
  api: VsCodeApi,
  target: Window = window,
): Transport {
  const calls = new Calls();
  target.addEventListener("message", (event: MessageEvent<WebviewMessage>) => {
    if (event.data?.type === "rpc") calls.receive(event.data.message);
  });
  api.postMessage({ type: "ready" });
  return {
    host,
    request: (method, params, signal) =>
      calls.start(
        signal,
        (id) =>
          api.postMessage({ type: "rpc", id, method, ...(params !== undefined ? { params } : {}) }),
        (id) => api.postMessage({ type: "cancel", id }),
      ) as never,
    onNotification: (listener) => calls.subscribe(listener),
    open: (location) => api.postMessage({ type: "open", location }),
    ...(host === "jetbrains" ? { openSettings: () => api.postMessage({ type: "settings" }) } : {}),
  };
}

/**
 * In the browser (`daedalyze ui`): JSON-RPC over the server's WebSocket. The session
 * cookie set by `/auth` authenticates it. Reconnects with backoff; calls in
 * flight when the socket drops fail and are retried by the query layer.
 */
export function webSocketTransport(url: string): Transport {
  const calls = new Calls();
  let socket: WebSocket | undefined;
  let ready: Promise<WebSocket> | undefined;
  let delay = 250;

  const connect = (): Promise<WebSocket> => {
    ready ??= new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.onopen = () => {
        delay = 250;
        socket = ws;
        resolve(ws);
      };
      ws.onmessage = (event) => calls.receive(JSON.parse(String(event.data)) as Incoming);
      ws.onclose = () => {
        socket = undefined;
        ready = undefined;
        calls.failAll(new RpcError(-32099, "connection to the server closed"));
        reject(new RpcError(-32099, "cannot connect to the server"));
        setTimeout(() => void connect().catch(() => {}), delay);
        delay = Math.min(delay * 2, 10_000);
      };
    });
    return ready;
  };
  void connect().catch(() => {});

  return {
    host: "browser",
    async request(method, params, signal) {
      const ws = socket ?? (await connect());
      return calls.start(
        signal,
        (id) =>
          ws.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id,
              method,
              ...(params !== undefined ? { params } : {}),
            }),
          ),
        (id) =>
          ws.send(JSON.stringify({ jsonrpc: "2.0", method: "$/cancelRequest", params: { id } })),
      ) as never;
    },
    onNotification: (listener) => calls.subscribe(listener),
  };
}

declare global {
  // Injected into VS Code webviews.
  function acquireVsCodeApi(): VsCodeApi;
  // Injected by the JetBrains plugin (shells/jetbrains, Page.kt).
  function acquireJetBrainsApi(): VsCodeApi;
}

/** The transport of the shell the bundle runs in. */
export function detectTransport(): Transport {
  if (typeof acquireVsCodeApi === "function") {
    return shellTransport("vscode", acquireVsCodeApi());
  }
  if (typeof acquireJetBrainsApi === "function") {
    return shellTransport("jetbrains", acquireJetBrainsApi());
  }
  const url = new URL("ws", window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return webSocketTransport(url.href);
}
