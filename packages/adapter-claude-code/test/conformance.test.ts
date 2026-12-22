import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { conformanceSuite } from "@daedalyze/adapter-kit/conformance";
import { describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic");

conformanceSuite(adapter, { fixture });

describe("claude-code specifics on fixture basic", () => {
  const repo = { root: join(fixture, "repo") };

  it("loads a path-scoped rule file only for matching paths", async () => {
    const ir = await adapter.parse(repo);
    const rule = "claude-code:instruction:project:.claude/rules/api.md";

    const atStart = adapter.resolveContext(ir, { phase: "session-start" }).map((i) => i.nodeId);
    expect(atStart).toContain("claude-code:instruction:project:CLAUDE.md");
    expect(atStart).not.toContain(rule);

    const inApi = adapter.resolveContext(ir, { phase: "file-access", path: "src/api/users.ts" });
    expect(inApi.map((i) => i.nodeId)).toContain(rule);

    const elsewhere = adapter.resolveContext(ir, { phase: "file-access", path: "docs/readme.md" });
    expect(elsewhere.map((i) => i.nodeId)).not.toContain(rule);
  });

  it("lists skills and agents as metadata at session start", async () => {
    const ir = await adapter.parse(repo);
    const loaded = adapter.resolveContext(ir, { phase: "session-start" });
    const skill = loaded.find((i) => i.nodeId === "claude-code:skill:project:security-checklist");
    expect(skill?.part).toBe("metadata");
  });

  it("reads hooks with their line range in settings.json", async () => {
    const ir = await adapter.parse(repo);
    const hooks = ir.nodes.filter((node) => node.kind === "hook");
    expect(hooks).toHaveLength(2);
    const pre = hooks.find((hook) => hook.rawEvent === "PreToolUse");
    expect(pre?.matcher).toBe("Bash");
    expect(pre?.handler).toEqual({ type: "command", command: "./scripts/guard-bash.sh" });
    expect(pre?.source.range[0]).toBeGreaterThan(1);
  });
});

describe("rule selection on fixture basic", () => {
  const repo = { root: join(fixture, "repo") };
  const rulesOfClaudeMd = (ir: Awaited<ReturnType<typeof adapter.parse>>) =>
    ir.nodes.filter(
      (node) =>
        node.kind === "rule" && node.source.file === "CLAUDE.md" && node.layer === "project",
    );

  it("keeps only requirements in strict mode", async () => {
    const rules = rulesOfClaudeMd(await adapter.parse(repo));
    expect(rules.map((rule) => (rule.kind === "rule" ? rule.text : ""))).toEqual(
      expect.arrayContaining([
        "Run `npm test` before every commit.",
        "Keep public API changes backwards compatible.",
      ]),
    );
    expect(rules).toHaveLength(3);
    expect(rules.every((rule) => rule.ext?.ruleConfidence === "high")).toBe(true);
  });

  it("keeps reference items as low in mode all, but never procedure steps", async () => {
    const root = mkdtempSync(join(tmpdir(), "dz-rules-"));
    try {
      cpSync(repo.root, root, { recursive: true });
      mkdirSync(join(root, ".daedalyze"));
      writeFileSync(join(root, ".daedalyze/config.yaml"), "rules:\n  mode: all\n");
      const rules = rulesOfClaudeMd(await adapter.parse({ root }));
      expect(rules).toHaveLength(7);
      const low = rules.filter((rule) => rule.ext?.ruleConfidence === "low");
      expect(low.map((rule) => rule.ext?.ruleSignal).sort()).toEqual([
        "code",
        "definition",
        "definition",
        "no-marker",
      ]);
      expect(rules.some((rule) => rule.kind === "rule" && rule.text.includes("Bump"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
