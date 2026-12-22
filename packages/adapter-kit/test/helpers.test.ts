import { describe, expect, it } from "vitest";
import {
  asStringList,
  classifyRule,
  countLines,
  extractRules,
  hooksFromEventMap,
  lineAt,
  normalizeHookEvent,
  parseFrontmatter,
  ruleHash,
} from "../src/index.ts";

describe("parseFrontmatter", () => {
  it("splits frontmatter from the body and reports where the body starts", () => {
    const parsed = parseFrontmatter("---\nname: reviewer\ntools: Read, Grep\n---\n\nBody line\n");
    expect(parsed.data).toEqual({ name: "reviewer", tools: "Read, Grep" });
    expect(parsed.yaml).toBe("name: reviewer\ntools: Read, Grep");
    expect(parsed.body).toBe("\nBody line\n");
    expect(parsed.bodyStartLine).toBe(5);
  });

  it("returns the whole text as body when there is no frontmatter", () => {
    const parsed = parseFrontmatter("# Title\n");
    expect(parsed.data).toEqual({});
    expect(parsed.bodyStartLine).toBe(1);
  });

  it("survives invalid YAML", () => {
    expect(parseFrontmatter("---\n: : :\n  - [\n---\nBody\n").body).toBe("Body\n");
  });
});

describe("asStringList", () => {
  it("accepts a comma-separated string and an array", () => {
    expect(asStringList("Read, Grep ,Glob")).toEqual(["Read", "Grep", "Glob"]);
    expect(asStringList(["Read", "Grep"])).toEqual(["Read", "Grep"]);
    expect(asStringList(42)).toBeUndefined();
  });
});

describe("line helpers", () => {
  it("counts lines with and without a trailing newline", () => {
    expect(countLines("")).toBe(1);
    expect(countLines("a")).toBe(1);
    expect(countLines("a\nb\n")).toBe(2);
    expect(countLines("a\nb")).toBe(2);
  });

  it("maps an offset to a line", () => {
    expect(lineAt("a\nbc\nd", 0)).toBe(1);
    expect(lineAt("a\nbc\nd", 2)).toBe(2);
    expect(lineAt("a\nbc\nd", 5)).toBe(3);
  });
});

describe("extractRules", () => {
  const body = [
    "# Rules",
    "",
    "- Run tests before every commit.",
    "- Never access the database",
    "  directly from handlers.",
    "",
    "```sh",
    "- not a rule",
    "```",
    "1. Keep functions small.",
    "",
  ].join("\n");

  it("takes top-level list items with their continuation lines", () => {
    expect(extractRules(body, 10).map(({ text, range }) => ({ text, range }))).toEqual([
      { text: "Run tests before every commit.", range: [12, 12] },
      { text: "Never access the database directly from handlers.", range: [13, 14] },
      { text: "Keep functions small.", range: [19, 19] },
    ]);
  });

  it("gives the same hash to the same rule regardless of case and spacing", () => {
    expect(ruleHash("Run  tests before every COMMIT.")).toBe(
      ruleHash("run tests before every commit."),
    );
    expect(ruleHash("Run tests")).not.toBe(ruleHash("Run lint"));
  });
});

describe("hooks", () => {
  it("normalises known event names and keeps unknown ones as other", () => {
    expect(normalizeHookEvent("PreToolUse")).toBe("pre-tool-use");
    expect(normalizeHookEvent("SomethingNew")).toBe("other");
  });

  it("builds one node per hook entry", () => {
    const nodes = hooksFromEventMap({
      vendor: "test",
      layer: "project",
      file: "hooks.json",
      events: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              { type: "command", command: "./check.sh" },
              { type: "prompt", prompt: "is it safe?" },
            ],
          },
        ],
      },
      rangeOf: () => [1, 1],
    });
    expect(nodes.map((node) => node.name)).toEqual(["PreToolUse:Bash:0.0", "PreToolUse:Bash:0.1"]);
    expect(nodes[0]?.handler).toEqual({ type: "command", command: "./check.sh" });
    expect(nodes[1]?.handler).toEqual({ type: "opaque" });
    expect(nodes.every((node) => node.load === "never")).toBe(true);
  });
});

describe("classifyRule", () => {
  const cases: [string, "high" | "low", string][] = [
    ["Never commit secrets.", "high", "marker:never"],
    ["Tests MUST pass in CI.", "high", "marker:must"],
    ["Do  not push to main.", "high", "marker:do not"],
    ["Don’t edit generated files.", "high", "marker:don't"],
    ["Коммиты всегда подписываются.", "high", "marker:всегда"],
    ["Тесты должны проходить локально.", "high", "marker:должны"],
    ["Run `pnpm check` before finishing.", "high", "imperative:run"],
    ["**Keep** functions small.", "high", "imperative:keep"],
    ["Используй pnpm, а не npm.", "high", "imperative:используй"],
    ["Пишите тесты на каждую фичу.", "high", "imperative:пишите"],
    ["Не коммить .env.", "high", "imperative:не"],
    ["No direct database access.", "high", "imperative:no"],
    ["**Stack**: TypeScript, Node 22", "low", "definition"],
    ["**Database:** PostgreSQL; must stay on 16.", "low", "definition"],
    ["`docs/architecture.md`", "low", "code"],
    ["[Architecture](docs/architecture.md)", "low", "link"],
    ["https://example.com/handbook", "low", "link"],
    ["docs/architecture.md", "low", "path"],
    ["Payments are processed by an external provider.", "low", "no-marker"],
    ["Сценарий оплаты описан в вики.", "low", "no-marker"],
    ["Mustard is a condiment.", "low", "no-marker"],
  ];

  it.each(cases)("%s -> %s (%s)", (text, confidence, signal) => {
    expect(classifyRule(text)).toEqual({ confidence, signal });
  });

  it("accepts extra markers", () => {
    expect(classifyRule("Prefer composition over inheritance.").confidence).toBe("high");
    expect(classifyRule("Composition is preferred.").confidence).toBe("low");
    expect(classifyRule("Composition is preferred.", ["preferred"])).toEqual({
      confidence: "high",
      signal: "marker:preferred",
    });
  });
});

describe("extractRules sections", () => {
  it("skips numbered items under procedural headings but keeps bullets there", () => {
    const body = [
      "## Release steps",
      "1. Bump the version.",
      "2. Run the release script.",
      "- Never release on Fridays.",
      "### Notes",
      "1. Run smoke tests after a deploy.",
      "## Шаги проверки",
      "1. Запусти тесты.",
      "## Rules",
      "1. Always review migrations.",
    ].join("\n");
    expect(extractRules(body).map((rule) => rule.text)).toEqual([
      "Never release on Fridays.",
      "Always review migrations.",
    ]);
  });
});
