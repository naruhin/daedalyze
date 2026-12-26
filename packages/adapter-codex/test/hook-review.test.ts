import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { approvalOf, eventLabel, reviewHashes } from "../src/hook-review.ts";
import { HOOKS } from "./reality/hooks.ts";

const recorded = JSON.parse(
  readFileSync(new URL("./reality/hook-hashes.json", import.meta.url), "utf8"),
) as Record<string, Record<string, string>>;

const written = Object.entries(HOOKS).flatMap(([rawEvent, groups]) =>
  groups.flatMap(({ matcher, hooks }, group) =>
    hooks.map((raw, index) => ({
      key: `${eventLabel(rawEvent)}:${group}:${index}`,
      hook: { rawEvent, raw, ...(matcher === undefined ? {} : { matcher }) },
    })),
  ),
);

describe(`the hash of a reviewed hook as in Codex ${Object.keys(recorded).join(" and ")}`, () => {
  it.each(Object.keys(recorded))("%s", (version) => {
    const known = recorded[version] ?? {};
    const made = written.flatMap(({ key, hook }) => {
      // Recorded on Linux.
      const found = reviewHashes(hook, "linux");
      const real = known[key] ?? "none";
      return found ? [[key, found.hashes.includes(real) ? real : found.hashes[0]]] : [];
    });
    expect(Object.fromEntries(made)).toEqual(known);
  });

  it("knows the state of a hook", () => {
    const raw = { type: "command", command: "echo hi" };
    const hook = { rawEvent: "Stop", raw };
    const hash = reviewHashes(hook)?.hashes[0];
    expect(approvalOf(hook, undefined)).toBe("missing");
    expect(approvalOf(hook, { enabled: true })).toBe("missing");
    expect(approvalOf(hook, { trusted_hash: hash })).toBe("given");
    // The same hook written in another way is still the reviewed one.
    expect(approvalOf({ ...hook, raw: { ...raw, timeout: 600 } }, { trusted_hash: hash })).toBe(
      "given",
    );
    const other = { ...raw, command: "echo ho" };
    expect(approvalOf({ ...hook, raw: other }, { trusted_hash: hash })).toBe("changed");
    // A later Codex may take a key into the hash that is not known here.
    expect(
      approvalOf({ ...hook, raw: { ...raw, unheardOf: 1 } }, { trusted_hash: "sha256:0" }),
    ).toBe("unknown");
    expect(approvalOf({ ...hook, raw: { type: "prompt" } }, undefined)).toBeUndefined();
  });

  it("takes the command for Windows there", () => {
    const raw = { type: "command", command: "ls", commandWindows: "dir" };
    const hashOf = (hook: object, platform: NodeJS.Platform) =>
      reviewHashes({ rawEvent: "Stop", raw: hook }, platform)?.hashes[0];
    expect(hashOf(raw, "win32")).toBe(hashOf({ type: "command", command: "dir" }, "linux"));
    expect(hashOf(raw, "linux")).toBe(hashOf({ type: "command", command: "ls" }, "linux"));
  });
});
