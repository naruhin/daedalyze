import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CallContext,
  dispatch,
  ErrorCodes,
  HarnessService,
  type SessionDetail,
  type SessionsParams,
  type SessionsResult,
} from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-session-labels-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const repo = join(tmp, "basic");
cpSync(join(fixtures, "basic/repo"), repo, { recursive: true });
const home = join(tmp, "home");
const project = join(home, ".claude", "projects", encodeProjectDir(repo));
mkdirSync(project, { recursive: true });
const s2 = readFileSync(join(fixtures, "traces/claude-code/project/S2.jsonl"), "utf8").replaceAll(
  "/w/basic",
  repo.replace(/\\/g, "/"),
);
for (const id of ["A", "B", "C", "D"]) {
  writeFileSync(
    join(project, `${id}.jsonl`),
    s2.replaceAll('"sessionId": "S2"', `"sessionId": "${id}"`),
  );
}

const context: CallContext = { signal: new AbortController().signal, notify: () => {} };
const cache = join(tmp, "cache");
const labels = join(tmp, "data", "labels.sqlite");
const open = () =>
  new HarnessService({ path: repo, logsHome: home, store: join(cache, "store.sqlite"), labels });

let service: HarnessService;
const call = <T>(method: string, params: unknown) =>
  dispatch(service, method, params, context) as Promise<T>;
const label = (sessionId: string, change: object) =>
  call("sessions/label", { vendor: "claude-code", sessionId, ...change });
const list = async (params: SessionsParams = {}) =>
  (await call<SessionsResult>("sessions/list", params)).sessions;
const ids = async (params: SessionsParams) => (await list(params)).map((s) => s.sessionId);

beforeEach(async () => {
  service = open();
  await service.importTraces({});
});
afterEach(async () => {
  await service.close();
  rmSync(join(tmp, "data"), { recursive: true, force: true });
  rmSync(cache, { recursive: true, force: true });
});

describe("sessions/label", () => {
  it("shows the own name and pin in the list and on the session, next to the automatic name", async () => {
    const seen: string[] = [];
    service.onChanged(({ reason }) => seen.push(reason));
    expect(await label("B", { name: " Login  bug " })).toEqual({ name: "Login bug" });
    expect(await label("B", { pinned: true })).toEqual({ name: "Login bug", pinned: true });
    expect(seen).toEqual(["label", "label"]);

    const listed = (await list()).find((s) => s.sessionId === "B");
    expect(listed?.label).toEqual({ name: "Login bug", pinned: true });
    expect(listed?.summary?.name).toBeTruthy();
    const detail = await call<SessionDetail>("sessions/get", {
      vendor: "claude-code",
      sessionId: "B",
    });
    expect(detail.label).toEqual(listed?.label);
    expect(detail.summary).toEqual(listed?.summary);

    expect(await label("B", { name: "", pinned: false })).toEqual({});
    expect((await list()).every((s) => s.label === undefined)).toBe(true);
  });

  it("keeps names and pins when the cache is deleted and the logs are imported again", async () => {
    await label("C", { name: "Release", pinned: true });
    await service.close();
    rmSync(cache, { recursive: true });
    service = open();
    expect(await list()).toEqual([]);
    expect(await service.importTraces({})).toMatchObject({ imported: 4 });
    expect((await list()).find((s) => s.sessionId === "C")?.label).toEqual({
      name: "Release",
      pinned: true,
    });
  });

  it("puts pinned sessions first only when asked, across pages and orders", async () => {
    const plain = await ids({});
    const last = plain.at(-1) as string;
    const third = plain[2] as string;
    await label(last, { pinned: true });
    await label(third, { pinned: true });
    expect(await ids({})).toEqual(plain);
    const pinned = [third, last, plain[0], plain[1]];
    expect(await ids({ pinnedFirst: true })).toEqual(pinned);
    expect(await ids({ pinnedFirst: true, limit: 2, offset: 1 })).toEqual(pinned.slice(1, 3));
    expect(await ids({ pinnedFirst: true, sort: "peak" })).toEqual(pinned);
    expect(await ids({ pinnedFirst: true, vendor: "codex" })).toEqual([]);
  });

  it("sees what another process changed", async () => {
    await label("A", { name: "One" });
    const other = open();
    await other.label({ vendor: "claude-code", sessionId: "A", name: "Two" });
    await other.close();
    expect((await list()).find((s) => s.sessionId === "A")?.label).toEqual({ name: "Two" });
  });

  it("refuses unknown sessions, long names and calls that change nothing", async () => {
    await expect(label("nope", { pinned: true })).rejects.toMatchObject({
      code: ErrorCodes.NotFound,
    });
    for (const change of [{}, { name: "x".repeat(201) }, { name: 1 }, { pinned: true, extra: 1 }]) {
      await expect(label("A", change), JSON.stringify(change)).rejects.toMatchObject({
        code: ErrorCodes.InvalidParams,
      });
    }
    // Neither reading nor a refused call makes a file.
    expect(existsSync(labels)).toBe(false);
  });

  it("lists the sessions when the labels cannot be read, and says why on a change", async () => {
    mkdirSync(join(tmp, "data"));
    writeFileSync(labels, "this is not a database, but it is long enough to look at".repeat(20));
    expect(await list()).toHaveLength(4);
    await expect(label("A", { name: "x" })).rejects.toThrow(/not a database/);
    expect(readdirSync(join(tmp, "data"))).toContain("labels.sqlite");
  });
});
