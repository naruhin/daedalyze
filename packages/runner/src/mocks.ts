import { z } from "zod";

/**
 * MCP mocks. During a run every MCP server of the harness is either replaced
 * by a mock with the same name, or switched off: a real server would run code
 * of the repository and reach the network.
 *
 * A mock lists the server's tools and canned responses. The first response
 * whose `input_match` (a regular expression over the JSON of the call's
 * arguments, as in `tool_used`) matches is returned; a response without
 * `input_match` matches any call. A call nothing matches gets an error result,
 * so a scenario sees it in the trace instead of a made-up answer.
 *
 * Mocks of the repository live in `.daedalyze/mocks/<server>.yaml`; a
 * scenario's `mocks` replace them per server.
 */

export const MOCKS_DIR = ".daedalyze/mocks";

const MockResponse = z
  .strictObject({
    input_match: z.string().min(1).optional(),
    /** Text of the result. */
    result: z.string().optional(),
    /** MCP content items, for anything but plain text. */
    content: z.array(z.record(z.string(), z.unknown())).min(1).optional(),
    is_error: z.boolean().default(false),
  })
  .refine((r) => (r.result === undefined) !== (r.content === undefined), {
    message: "a response needs either result (text) or content (MCP content items)",
  });
export type MockResponse = z.infer<typeof MockResponse>;

const MockTool = z.strictObject({
  name: z.string().min(1),
  description: z.string().default(""),
  /** JSON Schema of the arguments; default: any object. */
  input_schema: z.record(z.string(), z.unknown()).default({ type: "object" }),
  responses: z.array(MockResponse).min(1, "a tool needs at least one response"),
});
export type MockTool = z.infer<typeof MockTool>;

export const MockServer = z
  .strictObject({
    description: z.string().optional(),
    tools: z.array(MockTool).min(1, "a mock needs at least one tool"),
  })
  .refine((m) => new Set(m.tools.map((t) => t.name)).size === m.tools.length, {
    message: "tool names must be unique",
    path: ["tools"],
  });
export type MockServer = z.infer<typeof MockServer>;

/** Mocks by MCP server name. */
export type MockSet = ReadonlyMap<string, MockServer>;

/** Server names usable as a mock file name and as a key in vendor configs. */
export const MOCK_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Short forms: a tool with `result`, `content`, `input_match` or `is_error`
 * and no `responses` has that one response; `tools` may be a map of name to
 * tool.
 */
export function normalizeMock(data: unknown): unknown {
  if (!isObj(data)) return data;
  let tools = data.tools;
  if (isObj(tools)) {
    tools = Object.entries(tools).map(([name, tool]) =>
      isObj(tool) ? { name, ...tool } : typeof tool === "string" ? { name, result: tool } : tool,
    );
  }
  if (Array.isArray(tools)) {
    tools = tools.map((tool) => {
      if (!isObj(tool) || tool.responses !== undefined) return tool;
      const { result, content, input_match, is_error, ...rest } = tool;
      if ([result, content, input_match, is_error].every((v) => v === undefined)) return tool;
      const response = Object.fromEntries(
        Object.entries({ result, content, input_match, is_error }).filter(
          ([, v]) => v !== undefined,
        ),
      );
      return { ...rest, responses: [response] };
    });
  }
  return { ...data, ...(tools !== undefined ? { tools } : {}) };
}

/** Patterns of a mock that do not compile, with their field paths. */
export function badPatterns(mock: MockServer): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  mock.tools.forEach((tool, t) => {
    tool.responses.forEach((response, r) => {
      if (response.input_match === undefined) return;
      try {
        new RegExp(response.input_match);
      } catch (error) {
        out.push({
          path: `tools.${t}.responses.${r}.input_match`,
          message: `invalid regex: ${(error as Error).message}`,
        });
      }
    });
  });
  return out;
}

/** The mock answer to one call, as the mock server gives it. For tests and previews. */
export function mockAnswer(
  mock: MockServer,
  tool: string,
  args: unknown,
): { content: unknown[]; isError: boolean } | null {
  const found = mock.tools.find((t) => t.name === tool);
  if (!found) return null;
  const json = JSON.stringify(args ?? {});
  const response = found.responses.find(
    (r) => r.input_match === undefined || new RegExp(r.input_match).test(json),
  );
  if (!response)
    return {
      content: [
        { type: "text", text: `daedalyze mock: no response of ${tool} matches the arguments` },
      ],
      isError: true,
    };
  return {
    content: response.content ?? [{ type: "text", text: response.result ?? "" }],
    isError: response.is_error,
  };
}

/**
 * The mock MCP server: stdio, newline-delimited JSON-RPC, no dependencies.
 * Arguments: the mock as JSON (a file path) and the server name. It logs
 * nothing; the calls show up in the vendor's session log.
 */
export const MCP_MOCK_SCRIPT = `import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
const mock = JSON.parse(readFileSync(process.argv[2], "utf8"));
const name = process.argv[3] ?? "mock";
const send = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const answer = (tool, args) => {
  const json = JSON.stringify(args ?? {});
  const r = tool.responses.find((r) => r.input_match === undefined || new RegExp(r.input_match).test(json));
  if (!r) {
    return {
      content: [{ type: "text", text: "daedalyze mock: no response of " + tool.name + " matches the arguments" }],
      isError: true,
    };
  }
  return { content: r.content ?? [{ type: "text", text: r.result ?? "" }], isError: r.is_error === true };
};
createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return;
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
    return;
  }
  if (message.id === undefined || message.id === null) return; // a notification
  const reply = (result) => send({ jsonrpc: "2.0", id: message.id, result });
  const fail = (code, text) => send({ jsonrpc: "2.0", id: message.id, error: { code, message: text } });
  const params = message.params ?? {};
  switch (message.method) {
    case "initialize":
      reply({
        protocolVersion: params.protocolVersion ?? "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "daedalyze-mock-" + name, version: "1.0.0" },
      });
      break;
    case "ping":
      reply({});
      break;
    case "tools/list":
      reply({
        tools: mock.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })),
      });
      break;
    case "tools/call": {
      const tool = mock.tools.find((t) => t.name === params.name);
      if (tool) reply(answer(tool, params.arguments));
      else fail(-32602, "unknown tool: " + params.name);
      break;
    }
    default:
      fail(-32601, "method not found: " + message.method);
  }
});
`;
