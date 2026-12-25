import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import { type ServerType, serve } from "@hono/node-server";
import { createNodeWebSocket } from "@hono/node-ws";
import { type Context, Hono, type Next } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { handlePayload, type Id, type RpcPeer } from "./rpc.ts";
import type { HarnessService } from "./service.ts";

export interface HttpOptions {
  /** Port on 127.0.0.1; 0 picks a free one. */
  port?: number;
  /** Session token; default: 32 random bytes. Tests pass a fixed one. */
  token?: string;
  /** Built web UI (`packages/ui/dist`), served at `/` to an authorised browser. */
  uiDir?: string;
  /**
   * A local page that may show the UI in a frame: `http://127.0.0.1:<port>`. Default: no
   * page may. Not `localhost`: to a browser that is another site than the UI on 127.0.0.1,
   * and the session cookie is not sent in a frame of another site.
   */
  frameAncestor?: string;
}

export interface HttpServer {
  port: number;
  /** Opens a browser session: exchanges the token for a cookie and redirects to `/`. */
  url: string;
  token: string;
  close(): Promise<void>;
}

const MAX_BODY = 1024 * 1024;
const HOST = "127.0.0.1";

const LOCAL_ORIGIN = /^http:\/\/127\.0\.0\.1:(\d{1,5})$/;

/** An origin on 127.0.0.1 with a port, the only kind of page that may frame the UI. */
export function isLocalOrigin(value: string): boolean {
  const port = Number(LOCAL_ORIGIN.exec(value)?.[1]);
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

const sameSecret = (given: string | undefined, token: string): boolean => {
  if (!given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};

const PLACEHOLDER = `<!doctype html>
<meta charset="utf-8">
<title>Daedalyze</title>
<p>Daedalyze server is running, but the web UI is not built
(<code>pnpm build</code>). JSON-RPC is at <code>POST /rpc</code> and <code>GET /ws</code>.</p>
`;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

/** A file of `root` named by a URL path, or undefined for anything outside it. */
export function staticFile(root: string, urlPath: string): string | undefined {
  let path: string;
  try {
    path = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  if (path.includes("\0") || path.includes("\\")) return undefined;
  const file = resolve(root, `.${path === "/" ? "/index.html" : path}`);
  const rel = relative(root, file);
  if (rel === "" || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) return undefined;
  // Dot files (and dot directories) are never served.
  if (rel.split(sep).some((part) => part.startsWith("."))) return undefined;
  return file;
}

/**
 * JSON-RPC over HTTP (`POST /rpc`) and WebSocket (`GET /ws`) on loopback.
 * Guards, after the spec ("Local server"): listens on 127.0.0.1 only; the
 * Host header must name that address (against DNS rebinding); an Origin header,
 * when present, must be this server; every call needs the session token, as a
 * bearer header or as the cookie `/auth` sets. No CORS headers are ever sent.
 */
export async function serveHttp(
  service: HarnessService,
  options: HttpOptions = {},
): Promise<HttpServer> {
  const { frameAncestor } = options;
  if (frameAncestor !== undefined && !isLocalOrigin(frameAncestor)) {
    throw new Error(`frame ancestor must be http://127.0.0.1:<port>: ${frameAncestor}`);
  }
  const token = options.token ?? randomBytes(32).toString("base64url");
  // The cookie holds its own secret, not the token: browsers send cookies of 127.0.0.1 to
  // every port, so a leaked cookie must not work as a bearer token. The port in the name
  // keeps two servers from overwriting each other.
  const session = randomBytes(32).toString("base64url");
  const cookie = () => `dz_session_${port}`;
  const app = new Hono();
  const { upgradeWebSocket, injectWebSocket, wss } = createNodeWebSocket({ app });
  (wss.options as { maxPayload?: number }).maxPayload = MAX_BODY;
  let port = 0;

  const origins = () => [`http://${HOST}:${port}`, `http://localhost:${port}`];
  const hosts = () => [`${HOST}:${port}`, `localhost:${port}`];

  app.use("*", async (c: Context, next: Next) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    if (!hosts().includes(c.req.header("host") ?? "")) return c.text("forbidden host", 403);
    const origin = c.req.header("origin");
    if (origin !== undefined && !origins().includes(origin)) {
      return c.text("forbidden origin", 403);
    }
    await next();
  });

  const authorized = (c: Context): boolean => {
    const header = c.req.header("authorization");
    const bearer = header?.startsWith("Bearer ") ? header.slice(7) : undefined;
    return sameSecret(bearer, token) || sameSecret(getCookie(c, cookie()), session);
  };

  app.get("/auth", (c) => {
    if (!sameSecret(c.req.query("token"), token)) return c.text("unauthorized", 401);
    setCookie(c, cookie(), session, { httpOnly: true, sameSite: "Strict", path: "/" });
    return c.redirect("/", 303);
  });

  app.post(
    "/rpc",
    bodyLimit({
      maxSize: MAX_BODY,
      // The rest of the body is not read: the connection cannot be reused.
      onError: (c) => {
        c.header("Connection", "close");
        return c.text("payload too large", 413);
      },
    }),
    async (c) => {
      if (!authorized(c)) return c.text("unauthorized", 401);
      // A JSON content type makes a cross-site form post impossible without a preflight.
      if (!c.req.header("content-type")?.toLowerCase().startsWith("application/json")) {
        return c.text("content type must be application/json", 415);
      }
      // HTTP has no channel for notifications or cancellation.
      const peer: RpcPeer = {
        context: () => ({ signal: c.req.raw.signal, notify: () => {} }),
      };
      const response = await handlePayload(service, await c.req.text(), peer);
      return response === null ? c.body(null, 204) : c.json(response);
    },
  );

  app.get(
    "/ws",
    async (c, next) => {
      if (!authorized(c)) return c.text("unauthorized", 401);
      // Browsers always send Origin on a WebSocket handshake; require it.
      if (c.req.header("origin") === undefined && !c.req.header("authorization")) {
        return c.text("origin required", 403);
      }
      await next();
    },
    upgradeWebSocket(() => {
      const calls = new Map<Id, AbortController>();
      let unsubscribe = () => {};
      let send: (data: string) => void = () => {};
      const peer: RpcPeer = {
        context: (id) => {
          const abort = new AbortController();
          if (id !== null) calls.set(id, abort);
          return {
            signal: abort.signal,
            notify: (method, params) => send(JSON.stringify({ jsonrpc: "2.0", method, params })),
          };
        },
        cancel: (id) => calls.get(id)?.abort(),
      };
      return {
        onOpen(_event, ws) {
          send = (data) => {
            if (ws.readyState === 1) ws.send(data);
          };
          const notify = (method: string, params: unknown) =>
            send(JSON.stringify({ jsonrpc: "2.0", method, params }));
          const stops = [
            service.onChanged((change) => notify("workspace/changed", change)),
            service.onWatch((state) => notify("workspace/watch", state)),
          ];
          unsubscribe = () => {
            for (const stop of stops) stop();
          };
        },
        async onMessage(event) {
          if (typeof event.data !== "string") return;
          const response = await handlePayload(service, event.data, peer);
          for (const r of response === null ? [] : Array.isArray(response) ? response : [response])
            calls.delete(r.id);
          if (response !== null) send(JSON.stringify(response));
        },
        onClose() {
          unsubscribe();
          for (const abort of calls.values()) abort.abort();
          calls.clear();
        },
      };
    }),
  );

  // The UI: a single-page bundle. Registered last, so /auth, /rpc and /ws win.
  const uiDir = options.uiDir ? resolve(options.uiDir) : undefined;
  app.get("*", async (c) => {
    if (!authorized(c)) return c.text("unauthorized", 401);
    const file = uiDir ? staticFile(uiDir, c.req.path) : undefined;
    const info = file ? await stat(file).catch(() => undefined) : undefined;
    if (!file || !info?.isFile()) {
      return c.req.path === "/" ? c.html(PLACEHOLDER) : c.text("not found", 404);
    }
    const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
    if (type.startsWith("text/html")) {
      // Same origin only; inline styles are needed by the chart and graph libraries.
      c.header(
        "Content-Security-Policy",
        [
          "default-src 'none'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data:",
          "font-src 'self' data:",
          `connect-src 'self' ws://${HOST}:${port} ws://localhost:${port}`,
          "base-uri 'none'",
          "form-action 'none'",
          `frame-ancestors ${frameAncestor ?? "'none'"}`,
        ].join("; "),
      );
      // The header knows no single allowed page: with one named, the CSP alone decides.
      if (frameAncestor === undefined) c.header("X-Frame-Options", "DENY");
    }
    c.header("Content-Type", type);
    return c.body(new Uint8Array(await readFile(file)));
  });

  const server: ServerType = await new Promise((resolve, reject) => {
    // A busy port: reject instead of an uncaught `error` event.
    const failed = (error: Error) => {
      wss.close();
      reject(error);
    };
    const s = serve({ fetch: app.fetch, port: options.port ?? 0, hostname: HOST }, () => {
      s.off("error", failed);
      resolve(s);
    });
    s.once("error", failed);
  });
  injectWebSocket(server);
  port = (server.address() as AddressInfo).port;
  return {
    port,
    token,
    url: `http://${HOST}:${port}/auth?token=${token}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const client of wss.clients) client.terminate();
        wss.close();
        server.close((error) => (error ? reject(error) : resolve()));
        (server as { closeAllConnections?: () => void }).closeAllConnections?.();
      }),
  };
}
