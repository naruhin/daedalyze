import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BLUEPRINT_NAMES, BLUEPRINTS } from "@daedalyze/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

let repo = "";
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-init-"));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const read = (file: string) => readFileSync(join(repo, file), "utf8");

async function dz(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const io = { stdout: (t: string) => (stdout += t), stderr: (t: string) => (stderr += t) };
  const code = await run(argv, io);
  return { code, stdout, stderr };
}
const forVendors = (vendors: readonly string[]) => vendors.flatMap((v) => ["--vendor", v]);
const init = (vendors: readonly string[], ...rest: string[]) =>
  dz("init", repo, ...forVendors(vendors), ...rest);

/** Shows the change, writes exactly that, and gives what was shown and the files written. */
async function start(vendors: readonly string[], ...rest: string[]) {
  const shown = await init(vendors, ...rest);
  expect(shown.stderr).toBe("");
  const id = /--confirm ([0-9a-f]{64})/.exec(shown.stdout)?.[1] ?? "";
  const written = await init(vendors, ...rest, "--confirm", id);
  expect(written).toMatchObject({ code: EXIT.ok, stderr: "" });
  const files = /^written: (.*)$/m.exec(written.stdout)?.[1]?.split(", ") ?? [];
  return { shown: shown.stdout, written: written.stdout, files };
}

describe("dz init", () => {
  it("makes the fewest files the vendors need, and writes only what was shown", async () => {
    const shown = await init(["claude-code", "codex", "copilot-cli"]);
    expect(shown.stdout).toContain("nothing was written");
    expect(existsSync(join(repo, "AGENTS.md"))).toBe(false);
    // Whoever is named first: AGENTS.md is read by all three.
    const { shown: text, files } = await start(["claude-code", "codex", "copilot-cli"]);
    expect(files).toEqual(["AGENTS.md"]);
    expect(text).toContain("claude-code reads AGENTS.md itself and needs no copy");
    expect(text).toContain("copilot-cli reads AGENTS.md itself and needs no copy");
  });

  it("makes the file of the one vendor that is named", async () => {
    expect((await start(["claude-code"])).files).toEqual(["CLAUDE.md"]);
  });

  it("asks for a vendor where nothing says for whom it is", async () => {
    const { code, stderr } = await dz("init", repo);
    expect(code).toBe(EXIT.config);
    expect(stderr).toContain("name each vendor: --vendor claude-code");
    expect((await init(["cursor"])).stderr).toContain("no harness for cursor");
  });

  it("leaves alone what is there", async () => {
    put("CLAUDE.md", "# Shop\n");
    const { code, stdout } = await dz("init", repo);
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("claude-code has CLAUDE.md already");
    expect(stdout).toContain("nothing to change");
    expect((await start(["claude-code", "codex"])).files).toEqual(["AGENTS.md"]);
    expect(read("CLAUDE.md")).toBe("# Shop\n");
  });
});

describe.each(BLUEPRINT_NAMES)("dz init --blueprint %s", (name) => {
  const { skill, agents, scenarios } = BLUEPRINTS[name];

  it("has no finding for two vendors, equal components and valid scenarios", async () => {
    const { shown, written, files } = await start(["claude-code", "codex"], "--blueprint", name);
    expect(files).toHaveLength(2 * (1 + agents.length) + Object.keys(scenarios).length);
    expect(written).toContain(`dz run --dataset ${name} --dry-run`);

    const lint = JSON.parse((await dz("lint", repo, "--format", "json")).stdout);
    expect(lint.findings).toEqual([]);
    const drift = JSON.parse((await dz("drift", repo, "--all", "--format", "json")).stdout);
    expect(drift.items.map((i: { status: string }) => i.status)).toEqual(
      [skill, ...agents].map(() => "same"),
    );
    // Unknown names of skills and agents would be warnings.
    const dataset = await dz("dataset", "validate", repo);
    expect(dataset.stdout).toContain("0 errors, 0 warnings");

    // Each agent the skill hands work to is there, and each that is there gets work.
    const named = [...skill.text.matchAll(/`((?:chain|refine)-\w+)`/g)].map((m) => m[1]);
    expect([...new Set(named)].sort()).toEqual(agents.map((a) => a.name).sort());
    expect(shown).toContain("only asked for in the texts, no hook enforces it:");
  });

  it("limits the agents that only read where the vendor can, and names where it cannot", async () => {
    const { shown } = await start(["claude-code", "codex"], "--blueprint", name);
    for (const { name: agent, readOnly } of agents) {
      const file = read(`.claude/agents/${agent}.md`);
      if (readOnly) expect(file).toContain("tools: Read, Grep, Glob\n");
      else expect(file).not.toContain("tools:");
      expect(shown.includes(`codex: read-only ${agent}: it cannot limit one agent`)).toBe(
        readOnly === true,
      );
    }
    expect(shown).toContain("claude-code: no tool to change files for");
  });

  it("gives Copilot CLI its own names of tools, and no copy next to Claude Code", async () => {
    const both = await init(["copilot-cli", "claude-code"], "--blueprint", name);
    expect(both.stdout).toContain(
      `copilot-cli reads .claude/skills/${skill.name}/SKILL.md, .claude/agents/`,
    );
    expect(both.stdout).not.toContain(".github/");
    await start(["copilot-cli"], "--blueprint", name);
    const checker = agents.find((a) => a.readOnly)?.name;
    expect(read(`.github/agents/${checker}.agent.md`)).toMatch(/read[\s\S]*search/);
  });

  it("adds a vendor later, and keeps files that were changed", async () => {
    await start(["claude-code"], "--blueprint", name);
    const [scenario] = Object.keys(scenarios);
    const file = `.daedalyze/scenarios/${name}/${scenario}.yaml`;
    const mine = `# mine\n${read(file)}`;
    put(file, mine);
    const { shown, files } = await start(["claude-code", "codex"], "--blueprint", name);
    expect(shown).toContain(`${file} is there and stays as it is`);
    expect(files.every((f) => f.startsWith(".codex/") || f.startsWith(".agents/"))).toBe(true);
    expect(read(file)).toBe(mine);

    const again = await init(["claude-code", "codex"], "--blueprint", name);
    expect(again.stdout).toContain("nothing to change");
    const agent = `.claude/agents/${agents[0]?.name}.md`;
    put(
      agent,
      "---\nname: x\ndescription: Another.\n---\n\nSomething else.\n".replace(
        "x",
        agents[0]?.name ?? "",
      ),
    );
    const refused = await init(["claude-code"], "--blueprint", name);
    expect(refused.code).toBe(EXIT.config);
    expect(refused.stderr).toContain(`${agent} is there already and is another agent`);
  });
});
