import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { RunRequest } from "@daedalyze/adapter-kit";
import type { HarnessIR } from "@daedalyze/ir";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  executePlan,
  fakeDriver,
  loadDataset,
  loadMocks,
  MCP_MOCK_SCRIPT,
  MockServer,
  mcpPlan,
  mockAnswer,
  normalizeMock,
  planRuns,
  prepareWorkspace,
  validateDataset,
} from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-mocks-"));
  dirs.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const TRACKER = `description: issue tracker
tools:
  create_issue:
    description: Create an issue
    input_schema: { type: object, properties: { title: { type: string } } }
    responses:
      - input_match: '"title":"[^"]*bug'
        result: Issue 7 created (bug)
      - result: Issue 8 created
  list_issues: "[]"
`;

const parse = (data: unknown) => MockServer.parse(normalizeMock(data));

function ir(servers: { name: string; vendor: string; layer?: string; load?: string }[]): HarnessIR {
  return {
    schemaVersion: "0.2.0",
    vendors: [...new Set(servers.map((s) => s.vendor))],
    nodes: servers.map((s) => ({
      id: `${s.vendor}:mcpServer:${s.layer ?? "project"}:${s.name}`,
      kind: "mcpServer",
      name: s.name,
      vendor: s.vendor,
      layer: s.layer ?? "project",
      source: { file: ".mcp.json", range: [1, 1] },
      load: s.load ?? "always",
      raw: {},
      transport: "stdio",
    })),
    edges: [],
  } as unknown as HarnessIR;
}

describe("mock format", () => {
  it("expands short forms and answers by the first matching response", () => {
    const mock = parse({
      tools: {
        create_issue: {
          responses: [{ input_match: "bug", result: "bug filed" }, { result: "filed" }],
        },
        ping: "pong",
        broken: { result: "down", is_error: true },
      },
    });
    expect(mock.tools.map((t) => t.name)).toEqual(["create_issue", "ping", "broken"]);
    expect(mock.tools[1]?.input_schema).toEqual({ type: "object" });
    expect(mockAnswer(mock, "create_issue", { title: "a bug" })?.content).toEqual([
      { type: "text", text: "bug filed" },
    ]);
    expect(mockAnswer(mock, "create_issue", { title: "x" })?.content).toEqual([
      { type: "text", text: "filed" },
    ]);
    expect(mockAnswer(mock, "broken", {})?.isError).toBe(true);
    expect(mockAnswer(mock, "nope", {})).toBeNull();
    const strict = parse({
      tools: [{ name: "t", responses: [{ input_match: "x", result: "y" }] }],
    });
    expect(mockAnswer(strict, "t", { a: 1 })).toMatchObject({ isError: true });
  });

  it("rejects a response without a result and duplicate tool names", () => {
    expect(
      MockServer.safeParse(normalizeMock({ tools: [{ name: "t", responses: [{}] }] })).success,
    ).toBe(false);
    expect(
      MockServer.safeParse(
        normalizeMock({
          tools: [
            { name: "t", result: "a" },
            { name: "t", result: "b" },
          ],
        }),
      ).error?.issues[0]?.message,
    ).toBe("tool names must be unique");
  });
});

describe("mock files", () => {
  it("loads one file per server and reports problems with their line", async () => {
    const root = repo({
      ".daedalyze/mocks/tracker.yaml": TRACKER,
      ".daedalyze/mocks/db.json": JSON.stringify({ tools: [{ name: "query", result: "[]" }] }),
      ".daedalyze/mocks/bad.yaml": "tools:\n  q:\n    input_match: '('\n    result: x\n",
      ".daedalyze/mocks/empty.yaml": "tools: []\n",
      ".daedalyze/mocks/nested/x.yaml": "tools: { a: b }\n",
      ".daedalyze/mocks/db.yaml": "tools: { a: b }\n",
    });
    const { mocks, files, diagnostics } = await loadMocks(root);
    expect([...mocks.keys()].sort()).toEqual(["db", "tracker"]);
    expect(files.get("tracker")).toBe(".daedalyze/mocks/tracker.yaml");
    expect(mocks.get("tracker")?.tools[0]?.responses).toHaveLength(2);
    const byFile = Object.fromEntries(diagnostics.map((d) => [d.file, d]));
    expect(byFile[".daedalyze/mocks/bad.yaml"]).toMatchObject({
      path: "tools.0.responses.0.input_match",
      message: expect.stringContaining("invalid regex"),
    });
    expect(byFile[".daedalyze/mocks/empty.yaml"]).toMatchObject({
      line: 1,
      message: "a mock needs at least one tool",
    });
    expect(byFile[".daedalyze/mocks/nested/x.yaml"]?.message).toContain(
      "directly in .daedalyze/mocks/",
    );
    expect(byFile[".daedalyze/mocks/db.yaml"]?.message).toBe(
      "the mock of db is already defined in .daedalyze/mocks/db.json",
    );
  });

  it("warns about mocks of servers the harness does not have, in files and scenarios", async () => {
    const root = repo({
      ".daedalyze/mocks/ghost.yaml": "tools: { a: b }\n",
      ".daedalyze/scenarios/s.yaml": [
        "prompt: file a bug",
        "expect: [{ tool_used: Bash }]",
        "mocks:",
        "  tracker:",
        "    tools:",
        "      create_issue:",
        "        input_match: '['",
        "        result: x",
        "  other: { tools: { a: b } }",
        "",
      ].join("\n"),
    });
    const { diagnostics } = await validateDataset({
      root,
      ir: ir([{ name: "tracker", vendor: "claude-code" }]),
    });
    expect(diagnostics.map((d) => [d.level, d.file, d.line, d.message])).toEqual([
      [
        "warn",
        ".daedalyze/mocks/ghost.yaml",
        undefined,
        "no MCP server named ghost in the harness; the mock is not used",
      ],
      ["error", ".daedalyze/scenarios/s.yaml", 7, expect.stringContaining("invalid regex")],
      [
        "warn",
        ".daedalyze/scenarios/s.yaml",
        9,
        "no MCP server named other in the harness; the mock is not used",
      ],
    ]);
  });
});

describe("MCP plan of a run", () => {
  const tracker = parse({ tools: { create_issue: "repo answer" } });
  const scenarioMock = parse({ tools: { create_issue: "scenario answer" } });
  const harness = ir([
    { name: "tracker", vendor: "claude-code" },
    { name: "db", vendor: "claude-code" },
    { name: "personal", vendor: "claude-code", layer: "user" },
    { name: "disabled", vendor: "claude-code", load: "never" },
    { name: "tracker", vendor: "codex" },
  ]);

  it("mocks the vendor's project servers that have a mock and switches the rest off", async () => {
    const root = repo({
      ".daedalyze/scenarios/s.yaml": "prompt: hi\nexpect: [{ tool_used: Bash }]\n",
    });
    const { scenarios } = await loadDataset(root);
    const scenario = scenarios[0]?.scenario;
    if (!scenario) throw new Error("no scenario");
    const mocks = new Map([["tracker", tracker]]);
    expect(mcpPlan(scenario, "claude-code", mocks, harness)).toEqual({
      mocked: { tracker },
      off: ["db"],
    });
    expect(
      mcpPlan({ ...scenario, mocks: { tracker: scenarioMock } }, "codex", mocks, harness),
    ).toEqual({
      mocked: { tracker: scenarioMock },
      off: [],
    });
    expect(mcpPlan(scenario, "codex", new Map(), undefined)).toEqual({ mocked: {}, off: [] });
  });

  it("hands the mocks to the driver and keeps .daedalyze out of the working copy", async () => {
    const root = repo({
      ".daedalyze/scenarios/s.yaml":
        "prompt: hi\nvendors: [claude-code]\nruns: 1\nexpect: [{ tool_used: Bash }]\n",
      ".daedalyze/mocks/tracker.yaml": "tools: { create_issue: repo answer }\n",
      "src/a.ts": "export {};\n",
    });
    const { scenarios, mocks } = await loadDataset(root);
    const seen: { mocks?: RunRequest["mcpMocks"]; daedalyze?: boolean } = {};
    const inner = fakeDriver("claude-code", () => ({ actions: [{ tool: "Bash" }] }));
    await executePlan(planRuns(scenarios, { vendors: ["claude-code"] }), {
      root,
      ir: harness,
      mocks,
      workBase: repo({}),
      drivers: {
        "claude-code": async (request) => {
          seen.mocks = request.mcpMocks;
          seen.daedalyze = existsSync(join(request.workdir, ".daedalyze"));
          return inner(request);
        },
      },
    });
    expect(Object.keys(seen.mocks ?? {})).toEqual(["tracker"]);
    expect(seen.daedalyze).toBe(false);
  });

  it("copies the working tree without .daedalyze but lays a fixture from it over the copy", async () => {
    const root = repo({
      ".daedalyze/fixtures/f/src/b.ts": "export const b = 1;\n",
      ".daedalyze/config.yaml": "rules: {}\n",
      "src/a.ts": "export {};\n",
    });
    const ws = await prepareWorkspace(root, { fixture: ".daedalyze/fixtures/f", base: repo({}) });
    try {
      expect(existsSync(join(ws.dir, ".daedalyze"))).toBe(false);
      expect(existsSync(join(ws.dir, "src/b.ts"))).toBe(true);
    } finally {
      await ws.dispose();
    }
  });
});

describe("mock MCP server", () => {
  let child: ChildProcess | undefined;
  afterAll(() => child?.kill());

  it("speaks MCP over stdio: initialize, tools/list, tools/call, errors", async () => {
    const dir = repo({
      "mcp-mock.mjs": MCP_MOCK_SCRIPT,
      "tracker.json": JSON.stringify(
        parse({
          tools: {
            create_issue: {
              responses: [{ input_match: "bug", result: "Issue 7 (bug)" }, { result: "Issue 8" }],
            },
            strict: { input_match: "^never$", result: "x" },
          },
        }),
      ),
    });
    child = spawn(
      process.execPath,
      [join(dir, "mcp-mock.mjs"), join(dir, "tracker.json"), "tracker"],
      {
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    const lines = createInterface({ input: child.stdout as NodeJS.ReadableStream });
    const replies: Record<string, unknown>[] = [];
    let wake: (() => void) | undefined;
    lines.on("line", (line) => {
      replies.push(JSON.parse(line));
      wake?.();
    });
    const next = async (): Promise<Record<string, unknown>> => {
      while (replies.length === 0) await new Promise<void>((r) => (wake = r));
      return replies.shift() as Record<string, unknown>;
    };
    const send = (message: unknown) => child?.stdin?.write(`${JSON.stringify(message)}\n`);

    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "t", version: "1" },
      },
    });
    expect(await next()).toMatchObject({
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "daedalyze-mock-tracker" },
      },
    });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const list = (await next()).result as { tools: { name: string; inputSchema: unknown }[] };
    expect(list.tools.map((t) => t.name)).toEqual(["create_issue", "strict"]);
    expect(list.tools[0]?.inputSchema).toEqual({ type: "object" });
    send({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "create_issue", arguments: { title: "a bug" } },
    });
    expect(await next()).toEqual({
      jsonrpc: "2.0",
      id: 3,
      result: { content: [{ type: "text", text: "Issue 7 (bug)" }], isError: false },
    });
    send({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "create_issue", arguments: {} },
    });
    expect((await next()).result).toMatchObject({ content: [{ text: "Issue 8" }] });
    send({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "strict", arguments: {} },
    });
    expect((await next()).result).toMatchObject({ isError: true });
    send({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "missing" } });
    expect(await next()).toMatchObject({ id: 6, error: { code: -32602 } });
    send({ jsonrpc: "2.0", id: 7, method: "resources/list" });
    expect(await next()).toMatchObject({ id: 7, error: { code: -32601 } });
    child.stdin?.write("not json\n");
    expect(await next()).toMatchObject({ id: null, error: { code: -32700 } });
    send({ jsonrpc: "2.0", id: 8, method: "ping" });
    expect(await next()).toEqual({ jsonrpc: "2.0", id: 8, result: {} });
  });
});
