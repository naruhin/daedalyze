import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HandOffParams, HandOffPlan, NewComponent } from "../src/index.ts";
import { HarnessService } from "../src/index.ts";

let root: string;
let svc: HarnessService;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "dz-handoff-"));
  svc = new HarnessService({ path: root, store: ":memory:", runStore: ":memory:" });
});
afterEach(async () => {
  await svc.close();
  await rm(root, { recursive: true, force: true });
});

const put = async (file: string, text: string) => {
  await mkdir(dirname(join(root, file)), { recursive: true });
  await writeFile(join(root, file), text);
};
const read = (file: string) => readFile(join(root, file), "utf8");

/** Shows a change and writes it, as the UI does. */
async function apply(plan: { patch?: { ops: never[] } } | object) {
  if (!("patch" in plan)) throw new Error(JSON.stringify(plan));
  const change = plan.patch as { ops: never[] };
  const result = await svc.editPreview(change);
  if (!("preview" in result)) throw new Error(JSON.stringify(result));
  await svc.editApply({ ...change, id: result.preview.id });
  return result.preview;
}
const make = async (component: NewComponent) => apply(await svc.createPlan(component));
const link = async (params: HandOffParams) => apply(await svc.handOffPlan(params));
const planned = (plan: HandOffPlan) => {
  if ("refused" in plan) throw new Error(JSON.stringify(plan));
  return plan;
};
const reasons = (plan: HandOffPlan) => ("refused" in plan ? plan.refused : []);

const agent = (name: string, tools = "") =>
  `---\nname: ${name}\ndescription: Does the ${name} step.\n${tools}---\n\nDo the ${name} step.\n`;
const skill = (text = "Brings a change to main.") =>
  `---\nname: ship\ndescription: Ships a change.\n---\n\n${text}\n`;
const SHIP = "claude-code:skill:project:ship";

/** Seven changes, each planned, shown and written: too much for the usual time on a slow machine. */
const LONG_MS = process.env.CI ? 60_000 : 20_000;

describe("a chain of three agents, on the screen alone", () => {
  it(
    "is built for Claude Code and Codex, and lint has no error for it",
    async () => {
      const vendors = ["claude-code", "codex"];
      const fields = (what: string) => ({ description: what });
      await make({
        kind: "skill",
        name: "ship",
        fields: fields("Ships a change."),
        text: "Ship it.",
        vendors,
      });
      for (const name of ["planner", "builder", "reviewer"])
        await make({
          kind: "agent",
          name,
          fields: fields(`The ${name}.`),
          text: "Do it.",
          vendors,
        });
      await link({ from: SHIP, to: "planner", task: "write a plan" });
      await link({ from: SHIP, to: "reviewer" });
      const last = await svc.handOffPlan({ from: SHIP, to: "builder", before: "reviewer" });
      expect(planned(last)).toMatchObject({
        vendors,
        holds: [
          { vendor: "claude-code", can: "yes" },
          { vendor: "codex", can: "yes" },
        ],
        notes: [],
      });
      await apply(last);

      const steps =
        "1. Start the agent `planner`: write a plan.\n2. Start the agent `builder`.\n3. Start the agent `reviewer`.\n";
      expect(await read(".claude/skills/ship/SKILL.md")).toContain(steps);
      expect(await read(".agents/skills/ship/SKILL.md")).toContain(steps);
      expect((await svc.findings()).findings.filter((f) => f.level === "error")).toEqual([]);

      const { links } = await svc.structure();
      const asked = links.filter((l) => l.type === "asks");
      expect(asked).toHaveLength(6);
      expect(asked).toContainEqual({
        type: "asks",
        from: { node: SHIP },
        to: { agent: "claude-code:agent:planner" },
        asked: {
          file: ".claude/skills/ship/SKILL.md",
          line: 12,
          quote: "1. Start the agent `planner`: write a plan.",
          step: { number: 1, task: "write a plan" },
          can: "yes",
          reason: "the main agent may start any agent",
        },
      });

      await link({ from: SHIP, to: "planner", remove: true });
      expect(await read(".agents/skills/ship/SKILL.md")).toContain(
        "\n\n1. Start the agent `builder`.\n2.",
      );
      expect((await svc.structure()).links.filter((l) => l.type === "asks")).toHaveLength(4);
    },
    LONG_MS,
  );
});

describe("what a vendor decides", () => {
  it("gives a Claude Code agent the tool it needs, and says what that means", async () => {
    await put(".claude/agents/lead.md", agent("lead", "tools: Read, Grep\n"));
    await put(".claude/agents/builder.md", agent("builder"));
    const from = "claude-code:agent:project:lead";
    const plan = planned(await svc.handOffPlan({ from, to: "builder" }));
    expect(plan.notes).toEqual([
      { vendor: "claude-code", text: expect.stringContaining("only with the tool Agent") },
    ]);
    expect(plan.holds).toMatchObject([
      { can: "yes", reason: expect.stringContaining("has Agent") },
    ]);
    await apply(plan);
    expect(await read(".claude/agents/lead.md")).toContain("tools: Read, Grep, Agent\n");
    // The other way round they would start each other for ever.
    const back = await svc.handOffPlan({ from: "claude-code:agent:project:builder", to: "lead" });
    expect(reasons(back)).toMatchObject([{ reason: expect.stringContaining("without end") }]);
  });

  it("refuses what would have no effect", async () => {
    await put(".claude/agents/lead.md", agent("lead", "disallowedTools: Agent\n"));
    await put(".claude/agents/builder.md", agent("builder"));
    const plan = await svc.handOffPlan({ from: "claude-code:agent:project:lead", to: "builder" });
    expect(reasons(plan)).toMatchObject([{ reason: expect.stringContaining("no effect") }]);
  });

  it("does not promise that a Codex agent can start another", async () => {
    const toml = (name: string) =>
      `name = "${name}"\ndescription = "The ${name}."\ndeveloper_instructions = """\nDo it.\n"""\n`;
    await put(".codex/agents/lead.toml", toml("lead"));
    await put(".codex/agents/builder.toml", toml("builder"));
    const plan = planned(
      await svc.handOffPlan({ from: "codex:agent:project:lead", to: "builder", task: "build" }),
    );
    expect(plan.holds).toMatchObject([
      { can: "unknown", reason: expect.stringContaining("depth") },
    ]);
    await apply(plan);
    expect(await read(".codex/agents/lead.toml")).toContain("1. Start the agent `builder`: build.");
    const { links } = await svc.structure();
    expect(links.find((l) => l.type === "asks")?.asked).toMatchObject({ line: 10, can: "unknown" });
  });
});

describe("what is refused", () => {
  beforeEach(async () => {
    await put(".claude/skills/ship/SKILL.md", skill("Start the agent `planner`, then rest."));
    await put(".claude/agents/planner.md", agent("planner"));
    await put(".agents/skills/ship/SKILL.md", skill());
  });

  it("words written by hand are not taken away, but quoted", async () => {
    const plan = await svc.handOffPlan({ from: SHIP, to: "planner", remove: true });
    expect(reasons(plan)).toEqual([
      {
        vendor: "claude-code",
        reason:
          ".claude/skills/ship/SKILL.md:6 was written by hand (“Start the agent `planner`, then rest.”), so change the text there",
      },
    ]);
  });

  it("a vendor without the agent is left out, or named when it was asked for", async () => {
    const plan = planned(await svc.handOffPlan({ from: SHIP, to: "planner" }));
    expect(plan.vendors).toEqual(["claude-code"]);
    expect(plan.notes.map((n) => n.vendor).sort()).toEqual(["claude-code", "codex"]);
    const named = await svc.handOffPlan({ from: SHIP, to: "planner", vendors: ["codex"] });
    expect(reasons(named)).toEqual([
      { vendor: "codex", reason: "it has no agent planner; create it first" },
    ]);
  });

  it("only skills, commands and agents hand work on, and not to themselves", async () => {
    await put("CLAUDE.md", "# Rules\n\n- Use the planner agent first.\n");
    const { links } = await svc.structure();
    const said = links.find(
      (l) => l.type === "asks" && "node" in l.from && l.from.node.includes("CLAUDE"),
    );
    expect(said?.asked).toMatchObject({ line: 3 });
    expect(
      reasons(
        await svc.handOffPlan({ from: "claude-code:instruction:project:CLAUDE.md", to: "planner" }),
      ),
    ).toHaveLength(1);
    expect(
      reasons(await svc.handOffPlan({ from: "claude-code:agent:project:planner", to: "planner" })),
    ).toHaveLength(1);
    expect(reasons(await svc.handOffPlan({ from: "nobody", to: "planner" }))).toHaveLength(1);
  });
});
