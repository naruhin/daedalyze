/**
 * Records what a real Copilot CLI puts into its context, which MCP tools it
 * offers and which hooks it runs, for the example repositories of
 * `packages/adapter-copilot-cli/test/reality/cases.ts`.
 *
 * No account, key or network is needed: the model is a stand-in in this
 * process. Copilot starts MCP servers and hooks of the repository it runs in,
 * so this is for our own examples only, in a container without a network
 * (`<dir>` holds the unpacked npm package `@github/copilot-linux-x64`):
 *
 *   docker run --rm --network none -v "$PWD:/src" -v "<dir>:/cp:ro" -w /src node:22 \
 *     node scripts/copilot-context.ts /cp/copilot [part of a case name]
 *
 * With a part of a name it prints those cases and writes nothing.
 */
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CASES,
  type Case,
  filled,
  instructionMarks,
} from "../packages/adapter-copilot-cli/test/reality/cases.ts";

const RECORD = fileURLToPath(
  new URL("../packages/adapter-copilot-cli/test/reality/recorded.json", import.meta.url),
);
const TASK = "SUBTASK";
const ETC = "/etc/github-copilot";

const [bin, only] = process.argv.slice(2);
if (!bin) throw new Error("usage: node scripts/copilot-context.ts <path to copilot> [case]");
if (!existsSync("/.dockerenv")) throw new Error("run it in a container, see the head of this file");
const base = mkdtempSync(join(tmpdir(), "dz-copilot-context-"));

/** Offers one tool, named by its argument. */
const FAKE_MCP = `import { createInterface } from "node:readline";
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const result = method === "initialize"
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
    : method === "tools/list"
      ? { tools: [{ name: process.argv[2], description: "fake", inputSchema: { type: "object", properties: {} } }] }
      : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
}
`;

interface Message {
  role: string;
  content?: string | { text?: string }[] | null;
}
interface Body {
  messages: Message[];
  tools?: { function: { name: string; description: string } }[];
}

const textOf = ({ content }: Message): string =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");

function put(root: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

/** A model that makes the given tool calls and then says it is done. */
async function standIn(calls: [name: string, args: object][]) {
  const requests: Body[] = [];
  const left = [...calls];
  let count = 0;
  const server = createServer((request, response) => {
    let raw = "";
    request.on("data", (part) => {
      raw += part;
    });
    request.on("end", () => {
      if (!request.url?.includes("chat/completions")) {
        response.setHeader("content-type", "application/json");
        response.end('{"data":[{"id":"m"}]}');
        return;
      }
      const body = JSON.parse(raw) as Body;
      requests.push(body);
      const call = isSubagent(body) ? undefined : left.shift();
      const id = `c${++count}`;
      const send = (delta: object, finish_reason: string | null = null) =>
        response.write(
          `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
        );
      response.setHeader("content-type", "text/event-stream");
      if (call) {
        const [name, args] = call;
        const tool = { index: 0, id, type: "function" };
        send({
          role: "assistant",
          tool_calls: [{ ...tool, function: { name, arguments: JSON.stringify(args) } }],
        });
        send({}, "tool_calls");
      } else {
        send({ role: "assistant", content: "done" });
        send({}, "stop");
      }
      response.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { requests, port: (server.address() as AddressInfo).port, close: () => server.close() };
}

const isSubagent = (body: Body): boolean =>
  body.messages.some((m) => m.role === "user" && textOf(m).trimEnd().endsWith(TASK));

async function record(example: Case, index: number): Promise<string[]> {
  const at = join(base, `${index}`);
  const [root, home, log] = [join(at, "repo"), join(at, "home"), join(at, "hooks.log")];
  const mcp = join(at, "fake-mcp.mjs");
  const cwd = join(root, example.launch ?? "");
  mkdirSync(cwd, { recursive: true });
  put(at, { "fake-mcp.mjs": FAKE_MCP, "hooks.log": "" });
  const places = { root, home, mcp };
  put(root, filled(example.files, places));
  if (example.etc) {
    rmSync(ETC, { recursive: true, force: true });
    put(ETC, filled(example.etc, places));
  }
  for (const [path, target] of Object.entries(example.links ?? {})) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    symlinkSync(target, join(root, path));
  }
  execFileSync("git", ["init", "-q", root]);
  const calls: [string, object][] = [];
  if (example.view) calls.push(["view", { path: join(root, example.view) }]);
  if (example.agent) {
    const task = { name: "w", description: "a task", prompt: TASK };
    calls.push(["task", { agent_type: example.agent, ...task }]);
  }
  const model = await standIn(calls);
  const providers = {
    providers: [{ name: "local", baseUrl: `http://127.0.0.1:${model.port}/v1` }],
    models: [{ id: "m", provider: "local" }],
  };
  put(home, {
    ...filled(example.home ?? {}, places),
    ".copilot/providers.json": JSON.stringify(providers),
    ".copilot/config.json": JSON.stringify({
      trustedFolders: [example.trustsLaunchOnly ? cwd : root],
      installedPlugins: (example.installed ?? []).map(({ path, ...plugin }) => ({
        enabled: true,
        ...plugin,
        version: "1.0.0",
        installed_at: "2026-12-01T00:00:00Z",
        source: { source: "local", path: join(home, "origin", plugin.name) },
        cache_path: join(home, ".copilot/installed-plugins", path),
      })),
    }),
  });
  const { code, stderr } = await run(cwd, {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CACHE_HOME: join(base, "cache"),
    COPILOT_OFFLINE: "true",
    COPILOT_AUTO_UPDATE: "false",
    HOOK_LOG: log,
  });
  model.close();
  const [first] = model.requests;
  if (code !== 0 || !first) throw new Error(`${example.name}: exit ${code}\n${stderr}`);
  if (only && stderr) console.error(stderr);

  const start = marksOf(first, root);
  const main = model.requests.filter((r) => !isSubagent(r));
  const seen = new Set(start);
  const last = main.at(-1);
  const later = [
    ...(last && main.length > 1 ? marksOf(last, root).filter((m) => !m.startsWith("I-")) : []),
    ...(last?.messages.filter((m) => m.role === "user") ?? []).flatMap((m) =>
      instructionMarks(textOf(m)),
    ),
  ];
  const sub = model.requests.find(isSubagent);
  if (example.agent && !sub) throw new Error(`${example.name}: the subagent did not start`);
  return [
    ...start,
    ...[...new Set(later)].filter((m) => !seen.has(m)).map((m) => `on view: ${m}`),
    ...(sub ? marksOf(sub, root).map((m) => `subagent: ${m}`) : []),
    ...readFileSync(log, "utf8")
      .split("\n")
      .flatMap((m) => (m.trim() ? [`hook ${m.trim()}`] : [])),
  ].sort();
}

function run(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stderr: string }> {
  const flags = ["--model", "local/m", "-p", "Go", "--allow-all"];
  const child = spawn(bin as string, flags, {
    cwd,
    env,
    stdio: ["ignore", "ignore", "pipe"],
    timeout: 60_000,
  });
  let stderr = "";
  child.stderr.on("data", (part) => {
    stderr += part;
  });
  return new Promise((done) => child.on("close", (code) => done({ code, stderr })));
}

/** What a request to the model tells about the harness. */
function marksOf(body: Body, root: string): string[] {
  const text = body.messages.map(textOf).join("\n");
  const skills = [
    ...text.matchAll(
      /<skill>\s*<name>(.*?)<\/name>\s*<description>([\s\S]*?)<\/description>\s*<location>(.*?)<\/location>/g,
    ),
  ];
  const task = body.tools?.find((t) => t.function.name === "task")?.function.description ?? "";
  const agents = task.split("User-provided custom agents:")[1] ?? "";
  return [
    ...instructionMarks(text),
    ...[...text.matchAll(/^\| (.+?) \| '(.+?)' \|/gm)].map(
      ([, globs, file]) =>
        `listed ${file?.replace(`${root}/`, "").replace(/^.*\/home\//, "~/")} for ${globs}`,
    ),
    ...skills
      .filter(([, , , place]) => place !== "builtin")
      .map(
        ([, name, about]) =>
          `skill ${name}: ${about && about.length > 80 ? `${about.length} characters` : about}`,
      ),
    ...[...agents.matchAll(/^- \*\*(.+?)\*\*: (.*)$/gm)].map(
      ([, id, about]) => `agent ${id}: ${about}`,
    ),
    ...(body.tools ?? [])
      .filter((t) => t.function.description === "fake")
      .map((t) => `tool ${t.function.name}`),
  ];
}

try {
  const chosen = CASES.filter((c) => !only || c.name.includes(only));
  const found: Record<string, string[]> = {};
  // The first run unpacks the CLI into the cache, the others share it.
  const all = [...chosen.entries()];
  const queue = all.filter(([, c]) => !c.etc);
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [index, example] = next;
      try {
        found[example.name] = await record(example, index);
      } catch (error) {
        if (!only) throw error;
        console.error(error);
      }
    }
  };
  const [head] = queue;
  if (head) {
    await record(head[1], 1000);
    await Promise.all(Array.from({ length: 5 }, work));
  }
  // There is one system directory for all of them.
  queue.push(...all.filter(([, c]) => c.etc));
  await work();
  const ordered = Object.fromEntries(chosen.map((c) => [c.name, found[c.name] ?? []]));
  if (only) console.log(JSON.stringify(ordered, null, 2));
  else {
    const version = execFileSync(bin, ["--version"], {
      env: {
        ...process.env,
        HOME: base,
        XDG_CACHE_HOME: join(base, "cache"),
        COPILOT_AUTO_UPDATE: "false",
      },
    })
      .toString()
      .match(/\d+\.\d+\.\d+/)?.[0];
    const old = existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, "utf8")) : {};
    writeFileSync(
      RECORD,
      `${JSON.stringify({ ...old, [version ?? "unknown"]: ordered }, null, 2)}\n`,
    );
  }
} finally {
  rmSync(base, { recursive: true, force: true });
}
