import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { LabelStore, labelKey, MAX_SESSION_NAME } from "../src/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-labels-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("LabelStore", () => {
  it("changes the name and the pin apart from each other", async () => {
    const store = await LabelStore.open(":memory:");
    expect(store.set("codex", "1", { name: "Login bug" })).toEqual({ name: "Login bug" });
    expect(store.set("codex", "1", { pinned: true })).toEqual({ name: "Login bug", pinned: true });
    expect(store.set("codex", "1", { name: null })).toEqual({ pinned: true });
    // The same id at another vendor is another session.
    expect(store.set("claude-code", "1", { name: "Other" })).toEqual({ name: "Other" });
    expect([...store.all()]).toEqual([
      [labelKey("codex", "1"), { pinned: true }],
      [labelKey("claude-code", "1"), { name: "Other" }],
    ]);
    store.close();
  });

  it("forgets a session without a name and a pin; a blank name is none", async () => {
    const store = await LabelStore.open(":memory:");
    store.set("codex", "1", { name: "x", pinned: true });
    expect(store.set("codex", "1", { name: "  ", pinned: false })).toEqual({});
    expect(store.all().size).toBe(0);
    store.close();
  });

  it("keeps a name on one line, without control characters, up to the limit", async () => {
    const store = await LabelStore.open(":memory:");
    expect(store.set("codex", "1", { name: " Fix\r\n\u001b[31mred\t bug " })).toEqual({
      name: "Fix [31mred bug",
    });
    expect(() => store.set("codex", "1", { name: "x".repeat(MAX_SESSION_NAME + 1) })).toThrow(
      /at most 200/,
    );
    expect(store.all().get(labelKey("codex", "1"))?.name).toBe("Fix [31mred bug");
    store.close();
  });

  it("is there after reopening, and does not touch the file of a newer version", async () => {
    const file = join(tmp, "data", "labels.sqlite");
    const first = await LabelStore.open(file);
    first.set("codex", "1", { name: "Kept", pinned: true });
    first.close();
    const again = await LabelStore.open(file);
    expect(again.all().get(labelKey("codex", "1"))).toEqual({ name: "Kept", pinned: true });
    again.close();

    const db = new DatabaseSync(file);
    db.exec("PRAGMA user_version = 99");
    db.close();
    await expect(LabelStore.open(file)).rejects.toThrow(/newer Daedalyze/);
  });
});
