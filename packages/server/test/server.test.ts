import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createMessageConnection,
  type MessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node";
import {
  ErrorCodes,
  type FindingsResult,
  HarnessService,
  type HttpServer,
  METHODS,
  type Overview,
  serveHttp,
  serveStdio,
  staticFile,
} from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-server-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// fixtures/basic with the Claude Code logs of sessions S1 and S2, rewritten to run in it.
const repo = join(tmp, "basic");
cpSync(join(fixtures, "basic/repo"), repo, { recursive: true });
const home = join(tmp, "home");
const project = join(home, ".claude", "projects", encodeProjectDir(repo));
const posixRepo = repo.replace(/\\/g, "/");
const SESSIONS = new Set(["S1.jsonl", "S1", "S2.jsonl", "agent-old1.jsonl"]);
function copyLogs(from: string, to: string, top = true) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (top && !SESSIONS.has(name)) continue;
    const source = join(from, name);
    if (statSync(source).isDirectory()) copyLogs(source, join(to, name), false);
    else
      writeFileSync(join(to, name), readFileSync(source, "utf8").replaceAll("/w/basic", posixRepo));
  }
}
copyLogs(join(fixtures, "traces/claude-code/project"), project);

const service = () =>
  new HarnessService({ path: repo, logsHome: home, store: join(tmp, `${Math.random()}.sqlite`) });

describe("stdio", () => {
  let client: MessageConnection;
  let svc: HarnessService;
  const notes: { method: string; params: unknown }[] = [];

  beforeAll(() => {
    svc = service();
    const toServer = new PassThrough();
    const toClient = new PassThrough();
    serveStdio(svc, toServer, toClient);
    client = createMessageConnection(
      new StreamMessageReader(toClient),
      new StreamMessageWriter(toServer),
    );
    client.onNotification((method, params) => {
      notes.push({ method, params });
    });
    client.listen();
  });
  afterAll(async () => {
    client.dispose();
    await svc.close();
  });

  it("initializes with the vendors of the repository", async () => {
    const init = await client.sendRequest("initialize", {});
    expect(init).toMatchObject({
      protocolVersion: 1,
      root: repo,
      layers: ["project", "local"],
      tokens: { method: "local" },
    });
    expect((init as { vendors: { adapter: string }[] }).vendors.map((v) => v.adapter)).toEqual([
      "claude-code",
      "codex",
    ]);
  });

  it("answers every method of the table", async () => {
    expect(METHODS).toContain("sessions/events");
    const overview = (await client.sendRequest("workspace/overview")) as Overview;
    expect(overview.vendors).toEqual(["claude-code", "codex"]);
    expect(
      overview.contexts.find((c) => c.vendor === "claude-code" && c.agent === null),
    ).toBeTruthy();
    expect(overview.drift.vendors).toEqual(["claude-code", "codex"]);
    const split = overview.components.byVendor ?? {};
    expect(Object.keys(split).sort()).toEqual(["claude-code", "codex"]);
    for (const [kind, total] of Object.entries(overview.components.byKind)) {
      const sum = Object.values(split).reduce(
        (s, kinds) => s + ((kinds as Record<string, number>)[kind] ?? 0),
        0,
      );
      expect(sum, kind).toBe(total);
    }
    expect(overview.coverage.sessions).toBe(0);
    const ir = (await client.sendRequest("workspace/ir", {})) as { nodes: { kind: string }[] };
    expect(ir.nodes.some((n) => n.kind === "rule")).toBe(false);
    const withRules = (await client.sendRequest("workspace/ir", { rules: true })) as typeof ir;
    expect(withRules.nodes.some((n) => n.kind === "rule")).toBe(true);
  });

  it("returns JSON-RPC errors with the server's codes", async () => {
    await expect(client.sendRequest("nope/nope", {})).rejects.toMatchObject({
      code: ErrorCodes.MethodNotFound,
    });
    await expect(client.sendRequest("context/get", { vendor: 1 })).rejects.toMatchObject({
      code: ErrorCodes.InvalidParams,
    });
    await expect(
      client.sendRequest("workspace/ir", { rules: true, extra: 1 }),
    ).rejects.toMatchObject({ code: ErrorCodes.InvalidParams });
    await expect(
      client.sendRequest("context/get", { vendor: "claude-code", agent: "no-such-agent" }),
    ).rejects.toMatchObject({ code: ErrorCodes.NotFound });
    await expect(client.sendRequest("trace/import", { vendor: "nope" })).rejects.toMatchObject({
      code: ErrorCodes.ConfigError,
    });
  });

  it("imports sessions with progress and a change notification, then serves them", async () => {
    notes.length = 0;
    const result = await client.sendRequest("trace/import", {});
    expect(result).toMatchObject({ imported: 2, unchanged: 0, failed: [] });
    expect(notes.some((n) => n.method === "trace/progress")).toBe(true);
    expect(notes).toContainEqual({ method: "workspace/changed", params: { reason: "import" } });

    const list = (await client.sendRequest("sessions/list", {})) as {
      total: number;
      sessions: { sessionId: string }[];
    };
    expect(list.total).toBe(2);
    expect(list.sessions.map((s) => s.sessionId)).toEqual(["S1", "S2"]);

    const detail = (await client.sendRequest("sessions/get", {
      vendor: "claude-code",
      sessionId: "S1",
    })) as {
      agents: { name: string; children: { name: string; nodeId?: string; usage: unknown }[] };
      context: { context: number; compactedFrom?: number }[];
      counts: Record<string, number>;
    };
    expect(detail.agents.name).toBe("main");
    expect(detail.agents.children.map((c) => c.name)).toContain("code-reviewer");
    expect(detail.context.length).toBe(
      (detail.counts["model.call"] ?? 0) + (detail.counts["context.compacted"] ?? 0),
    );
    expect(detail.context.filter((s) => !("compactedFrom" in s)).every((s) => s.context > 0)).toBe(
      true,
    );

    const page = (await client.sendRequest("sessions/events", {
      vendor: "claude-code",
      sessionId: "S1",
      offset: 1,
      limit: 3,
    })) as { total: number; events: { index: number; ts: string }[] };
    expect(page.events.map((e) => e.index)).toEqual([1, 2, 3]);
    const head = (await client.sendRequest("sessions/events", {
      vendor: "claude-code",
      sessionId: "S1",
      limit: 1,
    })) as { events: { type: string }[] };
    expect(head.events[0]?.type).toBe("session.start");
    expect(page.total).toBeGreaterThan(3);
    const sub = (await client.sendRequest("sessions/events", {
      vendor: "claude-code",
      sessionId: "S1",
      types: ["model.call"],
    })) as { total: number };
    expect(sub.total).toBe(detail.counts["model.call"]);

    // The text filter runs over the whole session; paging counts what it leaves.
    const search = async (text: string, more: object = {}) =>
      (await client.sendRequest("sessions/events", {
        vendor: "claude-code",
        sessionId: "S1",
        text,
        ...more,
      })) as { total: number; events: { index: number; type: string }[] };
    const found = await search("  Skill DEPLOY-prod ");
    expect(found).toMatchObject({ total: 1, events: [{ type: "skill.invoked" }] });
    expect((await search("deploy-prod", { types: ["model.call"] })).total).toBe(0);
    expect((await search("deploy-prod", { offset: 1 })).events).toEqual([]);
    expect((await search("nothing-like-this")).total).toBe(0);
    expect((await search(" · ")).total).toBeGreaterThan(3);
    await expect(search("x".repeat(501))).rejects.toMatchObject({
      code: ErrorCodes.InvalidParams,
    });

    // A finding about a use leads to the event itself.
    const { findings } = (await client.sendRequest("findings/list")) as FindingsResult;
    const unknown = findings.find((f) => f.message.includes("deploy-prod"));
    expect(unknown?.sessions).toEqual([
      { vendor: "claude-code", sessionId: "S1", eventIndex: found.events[0]?.index },
    ]);

    const overview = (await client.sendRequest("workspace/overview")) as Overview;
    expect(overview.coverage.sessions).toBe(2);
    expect(overview.coverage.used).toBeGreaterThan(0);
    // Hooks have load "never" (not context); they are not switched off.
    const rows = ((await client.sendRequest("coverage/get", {})) as { rows: { kind: string }[] })
      .rows;
    expect(rows.some((r) => r.kind === "hook")).toBe(true);
    expect(overview.coverage.disabled).toBe(0);
    expect(
      overview.coverage.used + overview.coverage.unused + overview.coverage.notObservable,
    ).toBe(rows.length);

    await expect(
      client.sendRequest("sessions/get", { vendor: "claude-code", sessionId: "missing" }),
    ).rejects.toMatchObject({ code: ErrorCodes.NotFound });
  });

  it("reloads the harness after the config changed", async () => {
    notes.length = 0;
    await client.sendRequest("workspace/reload");
    expect(notes).toContainEqual({ method: "workspace/changed", params: { reason: "reload" } });
  });
});

describe("http and websocket", () => {
  let server: HttpServer;
  let svc: HarnessService;
  let base: string;
  const token = "t".repeat(43);

  beforeAll(async () => {
    svc = service();
    server = await serveHttp(svc, { token });
    base = `http://127.0.0.1:${server.port}`;
  });
  afterAll(async () => {
    await server.close();
    await svc.close();
  });

  const rpc = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}/rpc`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });

  it("listens on loopback and prints a URL with the session token", () => {
    expect(server.url).toBe(`${base}/auth?token=${token}`);
  });

  it("answers a request, a batch and a notification", async () => {
    const one = await rpc({ jsonrpc: "2.0", id: 1, method: "initialize" });
    expect(one.status).toBe(200);
    expect(await one.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { protocolVersion: 1 },
    });
    const batch = await rpc([
      { jsonrpc: "2.0", id: "a", method: "context/list" },
      { jsonrpc: "2.0", method: "initialize" },
      { jsonrpc: "2.0", id: "b", method: "nope" },
    ]);
    const answers = (await batch.json()) as { id: string; error?: { code: number } }[];
    expect(answers.map((a) => a.id).sort()).toEqual(["a", "b"]);
    expect(answers.find((a) => a.id === "b")?.error?.code).toBe(ErrorCodes.MethodNotFound);
    const note = await rpc({ jsonrpc: "2.0", method: "initialize" });
    expect(note.status).toBe(204);
  });

  it("reports malformed requests", async () => {
    expect(await (await rpc("{")).json()).toMatchObject({ error: { code: ErrorCodes.ParseError } });
    expect(await (await rpc({ id: 1, method: "initialize" })).json()).toMatchObject({
      id: 1,
      error: { code: ErrorCodes.InvalidRequest },
    });
    expect(await (await rpc([])).json()).toMatchObject({
      error: { code: ErrorCodes.InvalidRequest },
    });
    expect(
      await (await rpc({ jsonrpc: "2.0", id: 2, method: "initialize", params: [1] })).json(),
    ).toMatchObject({ id: 2, error: { code: ErrorCodes.InvalidParams } });
  });

  it("refuses calls without the token, from other origins and hosts", async () => {
    const body = { jsonrpc: "2.0", id: 1, method: "initialize" };
    expect((await rpc(body, { authorization: "" })).status).toBe(401);
    expect((await rpc(body, { authorization: `Bearer ${"x".repeat(43)}` })).status).toBe(401);
    expect((await rpc(body, { origin: "http://evil.example" })).status).toBe(403);
    expect((await rpc(body, { origin: `http://127.0.0.1:${server.port + 1}` })).status).toBe(403);
    expect((await rpc(body, { origin: base })).status).toBe(200);
    expect((await rpc(body, { "content-type": "text/plain" })).status).toBe(415);
    // Over the limit: 413, or a reset when the server closes before the client sent it all.
    const big = await rpc("x".repeat(1024 * 1024 + 1)).then(
      (r) => r.status,
      () => "reset",
    );
    expect([413, "reset"]).toContain(big);
    // DNS rebinding: a page on evil.example resolved to 127.0.0.1 sends its own Host.
    const { request } = await import("node:http");
    const status = await new Promise<number>((done, fail) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: server.port,
          path: "/rpc",
          method: "POST",
          headers: {
            host: `evil.example:${server.port}`,
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
        },
        (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        },
      );
      req.on("error", fail);
      req.end(JSON.stringify(body));
    });
    expect(status).toBe(403);
  });

  it("exchanges the token for an HttpOnly, SameSite=Strict cookie", async () => {
    expect((await fetch(`${base}/auth?token=wrong`, { redirect: "manual" })).status).toBe(401);
    const auth = await fetch(server.url, { redirect: "manual" });
    expect(auth.status).toBe(303);
    const cookie = auth.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(new RegExp(`^dz_session_${server.port}=`));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    const session = cookie.split(";")[0] ?? "";
    const page = await fetch(`${base}/`, { headers: { cookie: session } });
    expect(page.status).toBe(200);
    expect((await fetch(`${base}/`)).status).toBe(401);
    const call = await rpc(
      { jsonrpc: "2.0", id: 1, method: "initialize" },
      { authorization: "", cookie: session },
    );
    expect(call.status).toBe(200);
    expect(auth.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("serves JSON-RPC over WebSocket with notifications", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
      headers: { authorization: `Bearer ${token}`, origin: base },
    } as unknown as string[]);
    const messages: { id?: number; method?: string; result?: unknown }[] = [];
    await new Promise<void>((done, fail) => {
      ws.onopen = () => done();
      ws.onerror = () => fail(new Error("websocket failed"));
    });
    const next = (match: (m: (typeof messages)[number]) => boolean) =>
      new Promise<(typeof messages)[number]>((done) => {
        const found = messages.find(match);
        if (found) return done(found);
        const listener = (event: MessageEvent) => {
          const m = JSON.parse(String(event.data));
          if (match(m)) {
            ws.removeEventListener("message", listener);
            done(m);
          }
        };
        ws.addEventListener("message", listener);
      });
    ws.addEventListener("message", (event) => messages.push(JSON.parse(String(event.data))));
    ws.send(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "workspace/reload" }));
    expect(await next((m) => m.id === 7)).toMatchObject({ result: { protocolVersion: 1 } });
    expect(await next((m) => m.method === "workspace/changed")).toMatchObject({
      params: { reason: "reload" },
    });
    ws.close();
  });

  it("refuses a WebSocket from another origin or without the token", async () => {
    const opened = (headers: Record<string, string>) =>
      new Promise<boolean>((done) => {
        const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
          headers,
        } as unknown as string[]);
        ws.onopen = () => {
          ws.close();
          done(true);
        };
        ws.onerror = () => done(false);
      });
    expect(await opened({ origin: base })).toBe(false);
    expect(await opened({ authorization: `Bearer ${token}`, origin: "http://evil.example" })).toBe(
      false,
    );
  });
});

describe("web UI", () => {
  const ui = join(tmp, "ui");
  mkdirSync(join(ui, "assets"), { recursive: true });
  writeFileSync(join(ui, "index.html"), "<!doctype html><title>ui</title>");
  writeFileSync(join(ui, "assets", "app.js"), "console.log(1)");
  writeFileSync(join(ui, ".env"), "secret");
  writeFileSync(join(tmp, "outside.txt"), "outside");
  const token = "u".repeat(43);
  let server: HttpServer;
  let svc: HarnessService;
  beforeAll(async () => {
    svc = service();
    server = await serveHttp(svc, { token, uiDir: ui });
  });
  afterAll(async () => {
    await server.close();
    await svc.close();
  });

  // fetch() normalises `..`; a raw request keeps the path as sent.
  const get = async (path: string, authorized = true, port = server.port) => {
    const { request } = await import("node:http");
    return new Promise<{
      status: number;
      type?: string;
      csp?: string;
      frame?: string;
      body: string;
    }>((done, fail) => {
      const req = request(
        {
          host: "127.0.0.1",
          port,
          path,
          headers: authorized ? { authorization: `Bearer ${token}` } : {},
        },
        (res) => {
          let body = "";
          res.on("data", (chunk) => (body += chunk));
          res.on("end", () =>
            done({
              status: res.statusCode ?? 0,
              type: res.headers["content-type"],
              csp: res.headers["content-security-policy"] as string | undefined,
              frame: res.headers["x-frame-options"] as string | undefined,
              body,
            }),
          );
        },
      );
      req.on("error", fail);
      req.end();
    });
  };

  it("serves the bundle with a strict content security policy", async () => {
    const page = await get("/");
    expect(page).toMatchObject({ status: 200, body: "<!doctype html><title>ui</title>" });
    expect(page.type).toMatch(/^text\/html/);
    expect(page.csp).toContain("default-src 'none'");
    expect(page.csp).toContain("script-src 'self'");
    expect(page.csp).toContain(`ws://127.0.0.1:${server.port}`);
    const script = await get("/assets/app.js");
    expect(script).toMatchObject({ status: 200, body: "console.log(1)" });
    expect(script.type).toMatch(/^text\/javascript/);
    expect((await get("/index.html")).status).toBe(200);
  });

  it("lets no page frame the UI, unless one local page was named", async () => {
    expect(await get("/")).toMatchObject({
      frame: "DENY",
      csp: expect.stringContaining("frame-ancestors 'none'"),
    });
    const frameAncestor = "http://127.0.0.1:9000";
    const framed = await serveHttp(svc, { token, uiDir: ui, frameAncestor });
    try {
      const page = await get("/", true, framed.port);
      expect(page.csp).toMatch(/; frame-ancestors http:\/\/127\.0\.0\.1:9000$/);
      expect(page.frame).toBeUndefined();
      expect((await get("/", false, framed.port)).status).toBe(401);
    } finally {
      await framed.close();
    }
    for (const origin of [
      "http://example.com:80",
      "https://127.0.0.1:1",
      "http://localhost:9000",
      "http://127.0.0.1",
      "http://127.0.0.1:0",
      "http://127.0.0.1:70000",
      "http://127.0.0.1:1/",
      "http://127.0.0.1:1 *",
      "*",
    ])
      await expect(serveHttp(svc, { token, frameAncestor: origin }), origin).rejects.toThrow(
        "frame ancestor",
      );
  });

  it("needs the session and serves nothing outside the bundle", async () => {
    expect((await get("/", false)).status).toBe(401);
    expect((await get("/assets/app.js", false)).status).toBe(401);
    for (const path of [
      "/../outside.txt",
      "/assets/../../outside.txt",
      "/%2e%2e/outside.txt",
      "/%2e%2e%2foutside.txt",
      "/..%5coutside.txt",
      "/.env",
      "/assets",
      "/missing.js",
      "/%E0%A4%A",
    ]) {
      const answer = await get(path);
      expect([400, 404], path).toContain(answer.status);
      expect(answer.body, path).not.toContain("outside");
      expect(answer.body, path).not.toContain("secret");
    }
  });

  it("maps URL paths into the bundle directory only", () => {
    expect(staticFile(ui, "/")).toBe(join(ui, "index.html"));
    expect(staticFile(ui, "/assets/app.js")).toBe(join(ui, "assets", "app.js"));
    expect(staticFile(ui, "/../outside.txt")).toBeUndefined();
    expect(staticFile(ui, "/..%2Foutside.txt")).toBeUndefined();
    expect(staticFile(ui, "/a%5C..%5C..%5Coutside.txt")).toBeUndefined();
    expect(staticFile(ui, "/.git/config")).toBeUndefined();
    expect(staticFile(ui, "/%00")).toBeUndefined();
    expect(staticFile(ui, "/%zz")).toBeUndefined();
  });
});
