import {
  type Addition,
  addToJson,
  type CreateRun,
  hookEventName,
  launchDirOf,
  type RepoRef,
  type RunFacts,
  readText,
} from "@daedalyze/adapter-kit";
import { parse } from "smol-toml";
import { addTable } from "./toml.ts";

/**
 * New hooks and MCP servers, after the documentation of December 2026: in
 * `.codex/` of the launch directory, hooks in `hooks.json` and servers in
 * `config.toml`. A `config.toml` that has hooks gets the new one too: Codex warns
 * when one directory has both files.
 */

const TOOL_EVENTS = ["PreToolUse", "PostToolUse", "PermissionRequest"];
const WITH_MATCHER = new Set([
  ...TOOL_EVENTS,
  "PreCompact",
  "PostCompact",
  "SessionStart",
  "SessionEnd",
  "SubagentStart",
  "SubagentStop",
]);
const EVENTS = new Set([
  ...WITH_MATCHER,
  "PreModelRequest",
  "PostModelRequest",
  "UserPromptSubmit",
  "Stop",
  "Interrupt",
]);

export const runs: RunFacts = {
  hookTools: () => ["Bash", "apply_patch", "Edit", "Write", "update_plan", "spawn_agent", "Agent"],
  rights: {
    hook: "Codex lets it run only in a project you trust, and only after you have reviewed it with /hooks. Its documentation names no sandbox for hooks, so count on all rights of your account.",
    program:
      "Codex starts it only in a project you trust. Its documentation names no sandbox for servers, so count on all rights of your account.",
    address:
      "What its tools are called with is sent to this address. Codex uses it only in a project you trust.",
  },
};

export async function add(op: CreateRun, repo: RepoRef): Promise<Addition | { cannot: string }> {
  if (op.layer === "local") return { cannot: "Codex has no local layer" };
  const launch = launchDirOf(repo);
  const dir = `${launch === "" ? "" : `${launch}/`}.codex`;
  const config = `${dir}/config.toml`;
  if (op.kind === "hook") {
    const event = hookEventName(op.event);
    if (!EVENTS.has(event)) return { cannot: `Codex has no event ${op.event}` };
    if (op.matcher !== undefined && !WITH_MATCHER.has(event))
      return { cannot: `Codex ignores a matcher at ${event}` };
    const matcher: Record<string, string> = op.matcher === undefined ? {} : { matcher: op.matcher };
    const hook = { type: "command", command: op.command };
    const file = `${dir}/hooks.json`;
    const inToml =
      (await readText(repo.root, file)) === null &&
      hasHooks((await readText(repo.root, config)) ?? "");
    if (inToml)
      return {
        file: config,
        edit: (text) =>
          addTable(text, [
            { path: ["hooks", event], list: true, values: matcher },
            { path: ["hooks", event, "hooks"], list: true, values: hook },
          ]),
      };
    return {
      file,
      edit: (text) =>
        addToJson(
          text,
          ["hooks", event],
          { ...matcher, hooks: [hook] },
          {
            append: true,
            strict: true,
          },
        ),
    };
  }
  const { server } = op;
  const values: Record<string, string | readonly string[]> = {};
  if ("url" in server) {
    values.url = server.url;
    if (server.bearerVar) values.bearer_token_env_var = server.bearerVar;
  } else {
    values.command = server.command;
    if (server.args?.length) values.args = server.args;
    if (server.envVars?.length) values.env_vars = server.envVars;
  }
  const env = "url" in server ? {} : (server.env ?? {});
  const texts = [...Object.values(values).flat(), ...Object.values(env)];
  if (texts.some((text) => /\$\{/.test(text)))
    return {
      cannot:
        "Codex does not say that it fills in variables there; hand one on by its name instead",
    };
  const path = ["mcp_servers", op.name];
  return {
    file: config,
    edit: (text) =>
      addTable(text, [
        { path, values },
        ...(Object.keys(env).length > 0 ? [{ path: [...path, "env"], values: env }] : []),
      ]),
  };
}

/** Whether a config.toml defines hooks of its own; `hooks.state` only switches others. */
function hasHooks(text: string): boolean {
  try {
    const { hooks } = parse(text);
    return typeof hooks === "object" && Object.keys(hooks).some((key) => key !== "state");
  } catch {
    // Its hooks cannot be read, by Codex neither.
    return false;
  }
}
