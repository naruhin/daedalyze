import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

let repo = "";
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const SKILL = ".claude/skills/ship/SKILL.md";
const read = () => readFileSync(join(repo, SKILL), "utf8");
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-handoff-"));
  put(SKILL, "---\nname: ship\ndescription: Ships a change.\n---\n\nShip it.\n");
  for (const name of ["planner", "builder"])
    put(
      `.claude/agents/${name}.md`,
      `---\nname: ${name}\ndescription: The ${name}.\n---\n\nDo it.\n`,
    );
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

async function dz(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const code = await run(argv, io);
  return { code, stdout, stderr };
}
/** Shows the change, then writes exactly that. */
async function hand(...argv: string[]) {
  const shown = await dz("handoff", "ship", ...argv.slice(0, 1), repo, ...argv.slice(1));
  expect(shown.stderr).toBe("");
  const id = /--confirm ([0-9a-f]{64})/.exec(shown.stdout)?.[1] ?? "";
  const args = ["handoff", "ship", ...argv.slice(0, 1), repo, ...argv.slice(1), "--confirm", id];
  expect((await dz(...args)).code).toBe(EXIT.ok);
  return shown.stdout;
}

describe("dz handoff", () => {
  it("adds, moves and takes away a step, and says that it is only asked for", async () => {
    const shown = await hand("builder", "--task", "make it");
    expect(shown).toContain("skill ship hands work to builder, for claude-code");
    expect(shown).toContain("claude-code: allowed: the main agent may start any agent");
    expect(shown).toContain("only asked for");
    await hand("planner", "--before", "builder");
    expect(read()).toContain(
      "1. Start the agent `planner`.\n2. Start the agent `builder`: make it.\n",
    );
    await hand("planner", "--last");
    expect(read()).toContain(
      "1. Start the agent `builder`: make it.\n2. Start the agent `planner`.\n",
    );
    expect(await hand("builder", "--remove")).toContain("no longer hands work to builder");
    await hand("planner", "--remove");
    expect(read()).toBe("---\nname: ship\ndescription: Ships a change.\n---\n\nShip it.\n");
  });

  it("refuses with the reason, and writes nothing", async () => {
    const before = read();
    const unknown = await dz("handoff", "ship", "nobody", repo);
    expect(unknown).toMatchObject({ code: EXIT.config, stdout: "" });
    expect(unknown.stderr).toContain("has no agent nobody; create it first");
    expect((await dz("handoff", "ship", "planner", repo, "--remove", "--last")).code).toBe(
      EXIT.config,
    );
    expect((await dz("handoff", "ship", "planner", repo, "--before", "x", "--last")).code).toBe(
      EXIT.config,
    );
    const json = await dz("handoff", "ship", "nobody", repo, "--format", "json");
    expect(json.code).toBe(EXIT.config);
    expect(JSON.parse(json.stdout).refused).toHaveLength(1);
    expect(read()).toBe(before);
  });

  it("gives the plan with the preview as JSON", async () => {
    const { stdout } = await dz("handoff", "ship", "planner", repo, "--format", "json");
    expect(JSON.parse(stdout).handoff).toMatchObject({
      from: "claude-code:skill:project:ship",
      to: "planner",
      vendors: ["claude-code"],
      holds: [{ vendor: "claude-code", can: "yes" }],
    });
  });
});
