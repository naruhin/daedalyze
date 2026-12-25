import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ErrorCodes, HarnessService } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");

let tmp: string;
let repo: string;
let project: string;
let services: HarnessService[];
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "dz-import-"));
  repo = join(tmp, "basic");
  cpSync(join(fixtures, "basic/repo"), repo, { recursive: true });
  project = join(tmp, "home/.claude/projects", encodeProjectDir(repo));
  mkdirSync(project, { recursive: true });
  services = [];
  log("A");
});
afterEach(async () => {
  for (const service of services) await service.close();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
});

function log(id: string) {
  const text = readFileSync(join(fixtures, "traces/claude-code/project/S2.jsonl"), "utf8")
    .replaceAll("/w/basic", repo.replace(/\\/g, "/"))
    .replaceAll('"sessionId": "S2"', `"sessionId": "${id}"`);
  writeFileSync(join(project, `${id}.jsonl`), text);
}

function open() {
  const service = new HarnessService({
    path: repo,
    logsHome: join(tmp, "home"),
    store: join(tmp, "store.sqlite"),
    labels: join(tmp, "labels.sqlite"),
  });
  services.push(service);
  const notes: string[] = [];
  service.onChanged(({ reason }) => notes.push(reason));
  return { service, notes };
}

describe("the notification of an import", () => {
  it("comes with a new session and with a log that has grown, not without news", async () => {
    const { service, notes } = open();
    expect(await service.importTraces()).toMatchObject({ imported: 1 });
    expect(notes).toEqual(["import"]);
    await service.sessionList({});
    expect(await service.importTraces()).toMatchObject({ imported: 0, unchanged: 1 });
    expect(notes).toEqual(["import"]);

    log("B");
    expect(await service.importTraces()).toMatchObject({ imported: 1, unchanged: 1 });
    expect(notes).toEqual(["import", "import"]);
    expect((await service.sessionList({})).total).toBe(2);

    appendFileSync(join(project, "B.jsonl"), "\n");
    expect(await service.importTraces()).toMatchObject({ imported: 1, unchanged: 1 });
    expect(notes).toHaveLength(3);
  });

  it("comes when another program has imported what the screens do not show yet", async () => {
    const { service, notes } = open();
    expect((await service.sessionList({})).total).toBe(0);
    await open().service.importTraces();
    expect(await service.importTraces()).toMatchObject({ imported: 0, unchanged: 1 });
    expect(notes).toEqual(["import"]);
    expect((await service.sessionList({})).total).toBe(1);
  });

  it("comes for what was imported before it was stopped", async () => {
    log("B");
    const { service, notes } = open();
    const stop = new AbortController();
    const importing = service.importTraces(
      {},
      { signal: stop.signal, progress: ({ done }) => done === 1 && stop.abort() },
    );
    await expect(service.importTraces()).rejects.toMatchObject({ code: ErrorCodes.Busy });
    await expect(importing).rejects.toThrow();
    expect(notes).toEqual(["import"]);
    expect((await service.sessionList({})).total).toBe(1);
    // It does not stay busy.
    expect(await service.importTraces()).toMatchObject({ imported: 1, unchanged: 1 });
  });
});
