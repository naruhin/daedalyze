import { describe, expect, it } from "vitest";
import { handOffsIn, withHandOff, withoutHandOff } from "../src/index.ts";

const NAMES = ["planner", "builder", "reviewer", "review", "api-review"];
const agents = (text: string) => handOffsIn(text, NAMES).map((h) => h.agent);
const text = (changed: string | { cannot: string }): string => {
  if (typeof changed !== "string") throw new Error(changed.cannot);
  return changed;
};
const SKILL = "# Ship\n\nBrings a change to main.\n";

describe("handOffsIn", () => {
  it("finds the agents a text asks to start, however it says so", () => {
    expect(agents("1. **Plan.** Start the agent `planner` with the task.")).toEqual(["planner"]);
    expect(agents("Use the builder subagent for this.")).toEqual(["builder"]);
    expect(agents("Then call agents `planner`, `builder` and `reviewer`.")).toEqual([
      "planner",
      "builder",
      "reviewer",
    ]);
    expect(agents("Hand the result to the\nagent `reviewer`.")).toEqual(["reviewer"]);
    expect(agents("Ask @agent-planner first.")).toEqual(["planner"]);
    expect(agents('Agent(subagent_type: "builder", prompt: "…")')).toEqual(["builder"]);
  });

  it("does not take every mention for one", () => {
    expect(agents("Check what the builder agent wrote.")).toEqual([]);
    expect(agents("Never start the agent `planner` here.")).toEqual([]);
    expect(agents("Do not use the builder agent for questions.")).toEqual([]);
    expect(agents("Run the planner. The agent is slow.")).toEqual([]);
    expect(agents("Start the agent `unknown`.")).toEqual([]);
    expect(agents("Mail someone@agent-planner")).toEqual([]);
  });

  it("does not mix up names that begin or end alike", () => {
    expect(agents("Start the agent `reviewer`.")).toEqual(["reviewer"]);
    expect(agents("Start the agent `api-review`.")).toEqual(["api-review"]);
    expect(agents("Use the api-review agent.")).toEqual(["api-review"]);
    expect(agents("Start the agent `review-all`.")).toEqual([]);
  });

  it("says where it stands", () => {
    expect(handOffsIn("# A\r\n\r\nFirst start the agent `planner`,\r\nthen go on.", NAMES)).toEqual(
      [{ agent: "planner", line: 2, quote: "First start the agent `planner`," }],
    );
  });

  it("is quick on a long text", () => {
    const long = `${"use the tool and run it again, then start ".repeat(8000)}\n`.repeat(4);
    const start = performance.now();
    expect(agents(long)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe("withHandOff", () => {
  it("builds a chain step by step, which is found again", () => {
    let after = text(withHandOff(SKILL, { agent: "planner", task: "write a plan of the change." }));
    after = text(withHandOff(after, { agent: "reviewer" }));
    after = text(withHandOff(after, { agent: "builder", task: "make it", before: "reviewer" }));
    expect(after).toMatchInlineSnapshot(`
      "# Ship

      Brings a change to main.

      ## Hand on the work

      Start these agents one after the other, each only after the one before has answered. An agent sees only what you write to it, so give it the task and the answers it needs in full.

      1. Start the agent \`planner\`: write a plan of the change.
      2. Start the agent \`builder\`: make it.
      3. Start the agent \`reviewer\`.
      "
    `);
    expect(handOffsIn(after, NAMES).map((h) => [h.agent, h.step])).toEqual([
      ["planner", { number: 1, task: "write a plan of the change" }],
      ["builder", { number: 2, task: "make it" }],
      ["reviewer", { number: 3 }],
    ]);
  });

  it("changes and moves a step that is there, and keeps what stands below it", () => {
    const start = text(withHandOff(SKILL, { agent: "planner", task: "plan" }));
    const three = text(
      withHandOff(text(withHandOff(start, { agent: "builder" })), { agent: "reviewer" }),
    );
    const noted = three.replace("`builder`.", "`builder`.\n   It may ask once.");
    const moved = text(withHandOff(noted, { agent: "builder", before: "planner" }));
    expect(moved).toContain(
      "1. Start the agent `builder`.\n   It may ask once.\n2. Start the agent `planner`: plan.\n3. Start the agent `reviewer`.",
    );
    expect(text(withHandOff(moved, { agent: "builder", before: null }))).toContain(
      "3. Start the agent `builder`.\n   It may ask once.",
    );
    expect(text(withHandOff(noted, { agent: "builder", task: "build" }))).toContain(
      "2. Start the agent `builder`: build.\n   It may ask once.",
    );
    // Nothing asked for: nothing changes.
    expect(withHandOff(noted, { agent: "builder" })).toBe(noted);
    expect(withHandOff(noted, { agent: "builder", before: "nobody" })).toHaveProperty("cannot");
    expect(withHandOff(noted, { agent: "builder", before: "builder" })).toHaveProperty("cannot");
  });

  it("leaves what follows the section where it is", () => {
    const start = `${text(withHandOff(SKILL, { agent: "planner" }))}\nOne more thing.\n\n## Answer\n\nShort.\n`;
    const after = text(withHandOff(start, { agent: "builder" }));
    expect(after).toContain(
      "1. Start the agent `planner`.\n2. Start the agent `builder`.\n\nOne more thing.\n\n## Answer\n\nShort.\n",
    );
  });
});

describe("withoutHandOff", () => {
  it("takes a step away and numbers the others anew", () => {
    let after = SKILL;
    for (const agent of ["planner", "builder", "reviewer"])
      after = text(withHandOff(after, { agent }));
    after = text(withoutHandOff(after, "planner"));
    expect(after).toContain("1. Start the agent `builder`.\n2. Start the agent `reviewer`.");
  });

  it("takes the section away with the last step, unless somebody wrote in it", () => {
    const one = text(withHandOff(SKILL, { agent: "planner" }));
    expect(withoutHandOff(one, "planner")).toBe(SKILL);
    expect(withoutHandOff(`${one}\n## Answer\n\nShort.\n`, "planner")).toBe(
      `${SKILL}\n## Answer\n\nShort.\n`,
    );
    const noted = `${one}\nAsk the user first.\n`;
    expect(withoutHandOff(noted, "planner")).toContain("Ask the user first.");
  });

  it("does not touch words written by hand", () => {
    expect(withoutHandOff("Start the agent `planner`.", "planner")).toHaveProperty("cannot");
  });
});
