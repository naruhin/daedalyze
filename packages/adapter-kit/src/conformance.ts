import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { HarnessIR, TraceEvent } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import type { HarnessAdapter, LayerSet, RepoRef } from "./adapter.ts";
import { countLines } from "./fs.ts";
import { managedDiskPath } from "./managed.ts";
import { sortIR } from "./normalize.ts";

export interface ConformanceOptions {
  /**
   * Fixture directory with two children: `repo/` (the repository to parse) and
   * `expected/<adapter id>.ir.json` (the golden IR).
   */
  fixture: string;
  /**
   * Vendor ids the nodes may carry. Defaults to the adapter id. A generic
   * adapter such as `custom` takes the vendor from the parsed repository's
   * config and lists it here.
   */
  vendors?: string[];
  /** Layers to parse. Default: the adapter's own default. */
  layers?: LayerSet;
  /** Launch directory, repo-relative. */
  launchDir?: string;
  /**
   * Fake home directory for the user layer, relative to the fixture. Default:
   * `home` when the fixture has one. Files of nodes that start with `~/` are
   * checked against it.
   */
  home?: string;
  /**
   * Fake system directory of the managed layer, relative to the fixture.
   * Default: `managed` when the fixture has one.
   */
  managed?: string;
}

const UPDATE = process.env.UPDATE_GOLDEN === "1";

/**
 * The checks every adapter must pass on a fixture. Call it from a test file:
 *
 *   conformanceSuite(adapter, { fixture: "<repo>/fixtures/basic" });
 *
 * Run with UPDATE_GOLDEN=1 to (re)write the golden IR after an intended change.
 */
export function conformanceSuite(adapter: HarnessAdapter, options: ConformanceOptions): void {
  const homeDir = join(options.fixture, options.home ?? "home");
  const managedDir = join(options.fixture, options.managed ?? "managed");
  const repo: RepoRef = {
    root: join(options.fixture, "repo"),
    ...(existsSync(homeDir) ? { homeDir } : {}),
    ...(existsSync(managedDir) ? { managedDirs: { [adapter.id]: managedDir } } : {}),
    ...(options.launchDir ? { launchDir: options.launchDir } : {}),
  };
  const parse = () => adapter.parse(repo, options.layers);
  const goldenPath = join(options.fixture, "expected", `${adapter.id}.ir.json`);
  const vendors = [...(options.vendors ?? [adapter.id])].sort();

  describe(`conformance: ${adapter.id} on fixture "${basename(options.fixture)}"`, () => {
    it("detects the vendor and names the files it recognised", async () => {
      const detection = await adapter.detect(repo);
      expect(detection).not.toBeNull();
      expect(detection?.vendor).toBe(adapter.id);
      expect(detection?.files.length).toBeGreaterThan(0);
      for (const file of detection?.files ?? []) {
        expect(existsSync(join(repo.root, file)), `detected file ${file} exists`).toBe(true);
      }
    });

    it("does not detect a vendor in an empty directory", async () => {
      expect(await adapter.detect({ root: join(options.fixture, "expected") })).toBeNull();
    });

    it("parses into an IR that satisfies the schema", async () => {
      const ir = await parse();
      const result = HarnessIR.safeParse(ir);
      expect(
        result.success,
        result.success ? "" : JSON.stringify(result.error.issues, null, 2),
      ).toBe(true);
      expect([...ir.vendors].sort()).toEqual(vendors);
      expect(ir.nodes.length).toBeGreaterThan(0);
    });

    it("gives every node a unique id owned by this vendor", async () => {
      const ir = await parse();
      const ids = ir.nodes.map((node) => node.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const node of ir.nodes) {
        expect(vendors, node.id).toContain(node.vendor);
        expect(node.id.startsWith(`${node.vendor}:${node.kind}:`), node.id).toBe(true);
      }
    });

    it("points every node at an existing file and a line range inside it", async () => {
      const ir = await parse();
      for (const node of ir.nodes) {
        const inHome = node.source.file.startsWith("~/");
        const managed = managedDiskPath(repo, node.source.file);
        const path = managed
          ? managed
          : inHome
            ? join(repo.homeDir ?? "<no homeDir>", node.source.file.slice(2))
            : join(repo.root, node.source.file);
        expect(existsSync(path), `${node.id} -> ${node.source.file}`).toBe(true);
        expect(node.source.file.includes("\\"), "source paths are POSIX").toBe(false);
        const [start, end] = node.source.range;
        expect(start, node.id).toBeLessThanOrEqual(end);
        expect(end, node.id).toBeLessThanOrEqual(countLines(readFileSync(path, "utf8")));
      }
    });

    it("only has edges between nodes that exist", async () => {
      const ir = await parse();
      const ids = new Set(ir.nodes.map((node) => node.id));
      for (const edge of ir.edges) {
        expect(ids.has(edge.from), `edge.from ${edge.from}`).toBe(true);
        expect(ids.has(edge.to), `edge.to ${edge.to}`).toBe(true);
      }
    });

    it("is deterministic", async () => {
      const first = JSON.stringify(sortIR(await parse()));
      const second = JSON.stringify(sortIR(await parse()));
      expect(second).toBe(first);
    });

    it("resolves the session-start context to known nodes", async () => {
      const ir = await parse();
      const ids = new Set(ir.nodes.map((node) => node.id));
      const loaded = adapter.resolveContext(ir, { phase: "session-start" });
      // A harness made only of `instructed` and `never` nodes has nothing the
      // harness itself loads at start.
      const loadable = ir.nodes.some((n) => n.load === "always" || n.load === "on-invoke");
      if (loadable) expect(loaded.length).toBeGreaterThan(0);
      for (const item of loaded) {
        expect(ids.has(item.nodeId), item.nodeId).toBe(true);
      }
    });

    it("matches the golden IR", async () => {
      const actual: unknown = JSON.parse(JSON.stringify(sortIR(await parse())));
      if (UPDATE) {
        mkdirSync(dirname(goldenPath), { recursive: true });
        writeFileSync(goldenPath, `${JSON.stringify(actual, null, 2)}\n`);
        return;
      }
      expect(
        existsSync(goldenPath),
        `golden IR is missing: run with UPDATE_GOLDEN=1 to create ${goldenPath}`,
      ).toBe(true);
      expect(actual).toEqual(JSON.parse(readFileSync(goldenPath, "utf8")));
    });
  });
}

export interface TraceConformanceOptions {
  /**
   * Fixture directory with `project/` (vendor logs, read through
   * `traceSources(..., { from })`) and `expected/<adapter id>.events.json`.
   */
  fixture: string;
  /**
   * Strings of the logged prompts, tool inputs and tool results. None of them
   * may appear in the events: imports keep sizes and digests only.
   */
  privateText: string[];
}

/**
 * The checks every `importTrace` must pass: events match the schema, each
 * session starts and ends once, sources point at real lines, results follow
 * their calls, no logged content leaks, and the output equals the golden.
 */
export function traceConformanceSuite(
  adapter: HarnessAdapter,
  options: TraceConformanceOptions,
): void {
  const project = join(options.fixture, "project");
  const goldenPath = join(options.fixture, "expected", `${adapter.id}.events.json`);
  const relative = (file: string) => file.slice(project.length + 1).replace(/\\/g, "/");

  async function load(): Promise<Record<string, TraceEvent[]>> {
    if (!adapter.traceSources || !adapter.importTrace)
      throw new Error(`${adapter.id} does not import traces`);
    const sessions: Record<string, TraceEvent[]> = {};
    for (const source of await adapter.traceSources({ root: project }, { from: project })) {
      const events: TraceEvent[] = [];
      for await (const event of adapter.importTrace(source)) events.push(event);
      sessions[relative(source.path)] = events;
    }
    return sessions;
  }

  describe(`${adapter.id} trace conformance: ${basename(options.fixture)}`, () => {
    it("declares traceImport and implements traceSources and importTrace", () => {
      expect(adapter.capabilities.traceImport).toBe(true);
      expect(typeof adapter.traceSources).toBe("function");
      expect(typeof adapter.importTrace).toBe("function");
    });

    it("emits schema-valid events, one start and one end per session", async () => {
      const sessions = await load();
      expect(Object.keys(sessions).length).toBeGreaterThan(0);
      for (const [file, events] of Object.entries(sessions)) {
        for (const event of events) {
          const parsed = TraceEvent.safeParse(event);
          expect(parsed.success, `${file}: ${JSON.stringify(event)}`).toBe(true);
          expect(event.vendor).toBe(adapter.id);
          expect(event.sessionId).toBe(events[0]?.sessionId);
        }
        expect(events[0]?.type).toBe("session.start");
        expect(events.at(-1)?.type).toBe("session.end");
        expect(events.filter((e) => e.type === "session.start")).toHaveLength(1);
        expect(events.filter((e) => e.type === "session.end")).toHaveLength(1);
      }
    });

    it("mines one prompt per prompt event of the main agent, with the same turns", async () => {
      if (!adapter.minePrompts || !adapter.traceSources) return;
      for (const source of await adapter.traceSources({ root: project }, { from: project })) {
        const events: TraceEvent[] = [];
        for await (const event of adapter.importTrace?.(source) ?? []) events.push(event);
        const wanted = events
          .filter((e) => e.type === "prompt.submitted" && e.agentPath.length === 1)
          .map((e) => [e.turn, e.ts]);
        const mined = [];
        for await (const p of adapter.minePrompts(source)) mined.push([p.turn, p.ts]);
        expect(mined, relative(source.path)).toEqual(wanted);
      }
    });

    it("follows a growing log to the events of the import", async () => {
      if (!adapter.followTrace || !adapter.traceSources) return;
      const copy = mkdtempSync(join(tmpdir(), "dz-follow-"));
      try {
        const key = (e: TraceEvent) =>
          [e.source?.file, e.source?.line, e.type, "callId" in e ? e.callId : ""].join("|");
        const comparable = (events: TraceEvent[], root: string) =>
          events
            .filter((e) => e.type !== "session.end")
            .map((e) => ({
              ...e,
              source: e.source && { ...e.source, file: e.source.file.slice(root.length) },
              // A follower may know the id before the agent's result is logged.
              ...(e.type === "agent.spawned" ? { agentId: undefined } : {}),
            }))
            .sort((x, y) => key(x).localeCompare(key(y)));
        const imported = await load();
        for (const source of await adapter.traceSources({ root: project }, { from: project })) {
          const target = (file: string) => join(copy, file.slice(project.length + 1));
          cpSync(project, copy, { recursive: true, filter: (from) => !from.endsWith(".jsonl") });
          const follower = adapter.followTrace({
            path: target(source.path),
            ...(source.sessionId ? { sessionId: source.sessionId } : {}),
            files: source.files.map(target),
          });
          const events = new Map<number, TraceEvent>();
          const poll = async () => {
            const batch = await follower.poll();
            expect(batch.reset).toBe(false);
            for (const item of batch.events) {
              // Nobody asked for the text of calls.
              expect(item).not.toHaveProperty("text");
              events.set(item.seq, item.event);
            }
          };
          await poll();
          for (const file of source.files) {
            const bytes = readFileSync(file);
            // An odd step cuts lines, and characters, in the middle.
            const step = Math.max(97, Math.ceil(bytes.length / 60));
            for (let at = 0; at < bytes.length; at += step) {
              appendFileSync(target(file), bytes.subarray(at, at + step));
              await poll();
            }
          }
          for (let i = 0; i < 25; i++) await poll();
          expect(comparable([...events.values()], copy)).toEqual(
            comparable(imported[relative(source.path)] ?? [], project),
          );
          for (const file of source.files) rmSync(target(file));
        }
      } finally {
        rmSync(copy, { recursive: true, force: true });
      }
    });

    it("points every source at an existing line of a session file", async () => {
      for (const events of Object.values(await load())) {
        for (const event of events) {
          if (!event.source) continue;
          const raw = readFileSync(event.source.file);
          const text = event.source.file.endsWith(".zst")
            ? zstdDecompressSync(raw).toString("utf8")
            : raw.toString("utf8");
          const lines = countLines(text);
          expect(event.source.line).toBeLessThanOrEqual(lines);
        }
      }
    });

    it("pairs every tool result with an earlier call of the same tool", async () => {
      for (const events of Object.values(await load())) {
        const calls = new Map<string, string>();
        for (const event of events) {
          if (event.type === "tool.call") calls.set(event.callId, event.tool);
          if (event.type === "tool.result") expect(calls.get(event.callId)).toBe(event.tool);
        }
      }
    });

    it("keeps no logged content", async () => {
      const text = JSON.stringify(await load());
      for (const secret of options.privateText) expect(text, secret).not.toContain(secret);
    });

    it("matches the golden events", async () => {
      const sessions = await load();
      const actual = Object.fromEntries(
        Object.entries(sessions).map(([file, events]) => [
          file,
          events.map((e) =>
            e.source ? { ...e, source: { ...e.source, file: relative(e.source.file) } } : e,
          ),
        ]),
      );
      if (UPDATE) {
        mkdirSync(dirname(goldenPath), { recursive: true });
        writeFileSync(goldenPath, `${JSON.stringify(actual, null, 2)}\n`);
      }
      expect(existsSync(goldenPath), `golden events are missing: run with UPDATE_GOLDEN=1`).toBe(
        true,
      );
      expect(actual).toEqual(JSON.parse(readFileSync(goldenPath, "utf8")));
    });
  });
}
