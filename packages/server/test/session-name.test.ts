import type { TraceEvent } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { ADAPTERS, activeTime, insideRoot, sessionStats, type ToolUse } from "../src/index.ts";

const TOOLS: ToolUse = { edits: ["Edit", "Write"], commands: ["Bash"] };
const ROOT = "/w/repo";
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString();

type Step = Record<string, unknown> & { type: string };
/** Events a minute apart. */
const session = (steps: Step[], tools: ToolUse = TOOLS) =>
  sessionStats(
    steps.map((s, i) => ({ ts: at(i), agentPath: ["main"], ...s })) as unknown as TraceEvent[],
    { startedAt: at(0), endedAt: at(steps.length - 1), model: null, cwd: ROOT },
    { root: ROOT, tools },
  );
let id = 0;
const call = (tool: string, ...paths: string[]): Step => ({
  type: "tool.call",
  callId: `c${++id}`,
  tool,
  ...(paths.length > 0 ? { paths: paths.map((p) => `${ROOT}/${p}`) } : {}),
});
const prompt: Step = { type: "prompt.submitted", bytes: 40 };
const agent: Step = { type: "agent.spawned", agent: "reviewer" };

describe("the name of a session", () => {
  it("says where the edits were, with subagents and time", () => {
    const edits = [call("Edit", "packages/ui/src/a.ts"), call("Write", "packages/ui/test/b.ts")];
    expect(session([prompt, call("Read", "docs/x.md"), ...edits, agent, agent]).name).toBe(
      "Edits in packages/ui · 2 subagents · 5 min",
    );
    expect(session([...edits, call("Edit", "docs/a.md")]).name).toBe(
      "Edits in packages/ui and docs · 2 min",
    );
    expect(session([call("Edit", "src/api/users.ts"), call("Edit", "src/api/users.ts")]).name).toBe(
      "Edits in src/api/users.ts · 1 min",
    );
    expect(session([call("Edit", "README.md"), call("Edit", "LICENSE")]).name).toBe(
      "Edits in the root folder · 1 min",
    );
  });

  it("says mostly only for at least half of the edits", () => {
    const [a, b, c, d] = ["a/x.ts", "b/x.ts", "c/x.ts", "a/y.ts"].map((p) => call("Edit", p));
    expect(session([a, b, c, d] as Step[]).name).toBe("Edits mostly in a · 3 min");
    expect(session([a, b, c] as Step[]).name).toBe("Edits in a and 2 more folders · 2 min");
  });

  it("names what was read when nothing was edited", () => {
    expect(
      session([call("Read", "packages/server/a.ts"), call("Read", "packages/server/b.ts")]).name,
    ).toBe("Reads in packages/server · 1 min");
    const denied = call("Edit", "docs/a.md");
    const result = { type: "tool.result", callId: denied.callId, tool: "Edit", status: "denied" };
    expect(session([denied, result, call("Read", "src/a.ts")]).name).toBe(
      "Reads in src/a.ts · 2 min",
    );
  });

  it("does not claim reads or edits it cannot know", () => {
    expect(session([call("Bash", "src/a.ts")]).name).toBe("Work in src/a.ts");
    expect(session([call("my_tool", "src/a.ts")], {}).name).toBe("Work in src/a.ts");
  });

  it("falls back to the skill, the commands, the prompts", () => {
    const skill = { type: "skill.invoked", skill: "deploy", by: "user" };
    expect(session([prompt, skill, call("Bash"), call("Bash")]).name).toBe(
      "deploy skill · 2 commands · 3 min",
    );
    expect(session([call("WebSearch")]).name).toBe("1 tool call");
    expect(session([prompt]).name).toBe("1 prompt");
    expect(session([]).name).toBe("No activity");
  });

  it("leaves out files outside the repository and control characters", () => {
    const outside = { ...call("Edit"), paths: ["/home/me/secret/notes.md"] };
    expect(session([outside]).name).toBe("1 tool call");
    expect(session([call("Edit", "a\u001b[2J/x.ts")]).name).toBe("Edits in a [2J/x.ts");
  });

  it("knows the tools every vendor with logs edits files with", () => {
    for (const adapter of ADAPTERS.filter((a) => a.importTrace))
      expect(adapter.builtins?.toolUse?.edits?.length, adapter.id).toBeGreaterThan(0);
  });
});

describe("its parts", () => {
  it("takes pauses out of the time", () => {
    const events = [0, 5, 14, 600, 603].map((m) => ({ ts: at(m) }));
    expect(activeTime(events)).toBe(17 * 60_000);
    expect(activeTime([])).toBeUndefined();
    const stats = session([prompt, { ...prompt, ts: at(2000) }]);
    expect(stats).toMatchObject({ activeMs: 0, name: "2 prompts" });
  });

  it("finds a path in the root", () => {
    expect(insideRoot("C:\\W\\Repo\\src\\a.ts", "c:/w/repo")).toBe("src/a.ts");
    expect(insideRoot("a.ts", "/w/repo", "/w/repo/src")).toBe("src/a.ts");
    expect(insideRoot("/w/repo/src/../a.ts", "/w/repo")).toBe("a.ts");
    expect(insideRoot("/w/repo/../x.ts", "/w/repo")).toBeUndefined();
    expect(insideRoot("/w/repo2/x.ts", "/w/repo")).toBeUndefined();
    expect(insideRoot("/W/repo/x.ts", "/w/repo")).toBeUndefined();
  });
});
