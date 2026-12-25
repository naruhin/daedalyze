import { relative } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { TraceEvent } from "@daedalyze/ir";
import { HarnessService, HintReader, inOrder, type LiveSessionInfo } from "@daedalyze/server";
import type { Hint } from "@daedalyze/server/live-model";
import { untoldText } from "@daedalyze/server/words";
import type { Command } from "commander";
import {
  type CommonOptions,
  EXIT,
  FORMAT_VERSION,
  harnessOptions,
  type IO,
  json,
  pad,
  padStart,
  withCommon,
} from "./common.ts";
import { loadHarness, UsageError } from "./harness.ts";
import { describeEvent, hintLines, shortId } from "./trace.ts";

export interface LiveHooks {
  /** Resolves when following should stop; default: SIGINT or SIGTERM. */
  stopped: () => Promise<void>;
}

/** How often the list is read while waiting for a session to start. */
const LIST_MS = 1000;
/** How long one request waits for news. */
const WAIT_MS = 25_000;

interface LiveOptions extends CommonOptions {
  session?: string;
  new?: boolean;
  list?: boolean;
  all?: boolean;
}

const clock = (ts: string): string => {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? pad("", 8) : date.toTimeString().slice(0, 8);
};

const statusText = (s: LiveSessionInfo): string =>
  s.waitingFor ? `waiting: ${s.waitingFor}` : s.status;

function sessionLine(s: LiveSessionInfo, root: string): string {
  const where = relative(root, s.cwd).replaceAll("\\", "/") || ".";
  const started = s.startedAt ? clock(s.startedAt) : "?";
  return `${pad(shortId(s.sessionId), 10)} ${pad(s.vendor, 12)} ${pad(statusText(s), 20)} since ${pad(started, 9)} ${pad(s.entrypoint ?? "", 14)} ${where}${s.name ? `  ${s.name}` : ""}`;
}

/** Tokens in the main agent's context and its model, from its last model call. */
function contextOf(events: readonly TraceEvent[]): { tokens: number; model: string } | undefined {
  const last = events.findLast((e) => e.type === "model.call" && e.agentPath.length <= 1);
  if (last?.type !== "model.call") return undefined;
  return {
    tokens: last.inputTokens + (last.cachedTokens ?? 0) + (last.cacheWriteTokens ?? 0),
    model: last.model,
  };
}

export function registerLiveCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  hooks: LiveHooks,
): void {
  withCommon(
    root
      .command("live")
      .description(
        "follow a running session: tools, skills, agents, hooks and tokens as they come",
      ),
    ["text", "json"],
  )
    .option("--session <id>", "session id or its prefix; needed when several are running")
    .option("--new", "wait for the next session that starts")
    .option("--list", "only list the running sessions")
    .option("--all", "print the events from before attaching too")
    .action(async (path: string, options: LiveOptions) => {
      if (options.new && options.session)
        throw new UsageError("--new and --session cannot be used together");
      const asJson = options.format === "json";
      const harness = await loadHarness(harnessOptions(path, options));
      const { repo } = harness;
      const service = new HarnessService({
        ...harnessOptions(path, options),
        ...(options.home ? { logsHome: options.home } : {}),
      });
      const abort = new AbortController();
      const { signal } = abort;
      try {
        const before = (await service.liveList()).sessions;
        if (options.list) {
          if (asJson) io.stdout(json({ sessions: before }));
          else if (before.length === 0) io.stdout("no running sessions in this repository\n");
          else {
            io.stdout(before.map((s) => `${sessionLine(s, repo.root)}\n`).join(""));
            for (const note of new Set(before.map((s) => untoldText(s.vendor, s.untold))))
              if (note) io.stdout(`${note}\n`);
          }
          onExit(EXIT.ok);
          return;
        }
        hooks.stopped().then(() => abort.abort());

        const pick = async (): Promise<LiveSessionInfo> => {
          if (options.session) {
            const id = options.session;
            const found = before.filter((s) => s.sessionId.startsWith(id));
            const exact = found.find((s) => s.sessionId === id) ?? found[0];
            if (!exact) throw new UsageError(`no running session ${id}; see daedalyze live --list`);
            if (found.length > 1 && exact.sessionId !== id)
              throw new UsageError(`session id ${id} is ambiguous`);
            return exact;
          }
          const only = before[0];
          if (!options.new && before.length === 1 && only) return only;
          if (!options.new && before.length > 1) {
            io.stderr(before.map((s) => `${sessionLine(s, repo.root)}\n`).join(""));
            throw new UsageError(
              `${before.length} sessions are running: choose one with --session <id>, or --new to wait for the next`,
            );
          }
          io.stderr("waiting for a session to start in this repository\n");
          const known = new Set(before.map((s) => s.sessionId));
          for (;;) {
            await sleep(LIST_MS, undefined, { signal });
            const started = (await service.liveList()).sessions.find(
              (s) => !known.has(s.sessionId),
            );
            if (started) return started;
          }
        };

        const { vendor, sessionId } = await pick();
        const reader = new HintReader(harness, vendor);
        const printed = new Map<number, TraceEvent>();
        /** Hints already told, by id: after a fresh start the same ones come up again. */
        const told = new Set<string>();
        const tell = (hints: readonly Hint[]) => {
          for (const h of hints) {
            if (told.has(h.id)) continue;
            told.add(h.id);
            const hint = reader.describe(h);
            if (asJson) io.stdout(`${JSON.stringify({ hint })}\n`);
            else io.stdout(`${hintLines(hint, `${clock(h.ts)}   !`).join("\n")}\n`);
          }
        };
        const line = (event: TraceEvent) => {
          const indent = "  ".repeat(Math.max(0, event.agentPath.length - 1));
          const mark = event.refs.length > 0 ? " *" : "";
          return `${clock(event.ts)} ${padStart(event.turn ?? "", 3)}  ${indent}${pad(event.type, 20)} ${describeEvent(event, repo.root)}${mark}\n`;
        };
        let session: LiveSessionInfo | undefined;
        let cursor: string | undefined;
        /** Until the first response without `more`: what happened before attaching. */
        let history: TraceEvent[] | undefined = [];
        for (;;) {
          const batch = await service.liveEvents(
            { vendor, sessionId, ...(cursor ? { cursor, waitMs: WAIT_MS } : {}) },
            signal,
          );
          cursor = batch.cursor;
          if (batch.reset) printed.clear();
          if (JSON.stringify(session) !== JSON.stringify(batch.session)) {
            if (asJson)
              io.stdout(
                `${JSON.stringify({ ...(session ? {} : { formatVersion: FORMAT_VERSION }), session: batch.session })}\n`,
              );
            else if (!session) {
              const note = untoldText(vendor, batch.session.untold);
              io.stdout(`${sessionLine(batch.session, repo.root)}\n${note ? `${note}\n` : ""}`);
            } else if (statusText(session) !== statusText(batch.session) && batch.session.running)
              io.stdout(
                `${clock(new Date().toISOString())}      -- ${statusText(batch.session)}\n`,
              );
            session = batch.session;
          }
          const events = inOrder(batch.events);
          // The model only goes forward. The history comes log by log, and an event may change:
          // then it takes all of them in anew, in their order.
          const anew =
            history !== undefined || batch.reset || events.some((e) => printed.has(e.seq));
          for (const { seq, event } of events) {
            const again = printed.has(seq);
            printed.set(seq, event);
            if (history && !options.all) history.push(event);
            else if (asJson) io.stdout(`${JSON.stringify({ seq, event })}\n`);
            // A change to a printed event is a detail (a hook's decision): only JSON has it.
            else if (!again) io.stdout(line(event));
            if (!anew) tell(reader.take({ seq, event }));
          }
          if (history && batch.more) continue;
          if (anew) {
            reader.reset();
            for (const item of inOrder([...printed].map(([seq, event]) => ({ seq, event }))))
              reader.take(item);
            if (!history) tell(reader.list);
          }
          if (batch.more) continue;
          if (history && !options.all && !asJson && history.length > 0) {
            const context = contextOf(history);
            const { limits } = await service.liveLimits({ vendor });
            const limit = limits.find((l) => l.model === context?.model);
            const left =
              context && limit && limit.tokens > context.tokens
                ? `, about ${limit.tokens - context.tokens} left before a compaction (median of ${limit.compactions}, some come earlier)`
                : "";
            io.stdout(
              `${history.length} events so far${context ? `, ${context.tokens} tokens in context${left}` : ""} (--all prints them); * bound to a component of the config\n`,
            );
          }
          if (history) tell(reader.list);
          history = undefined;
          if (!batch.session.running) {
            if (!asJson) io.stdout("the session ended\n");
            break;
          }
        }
        onExit(EXIT.ok);
      } catch (error) {
        if (!signal.aborted) throw error;
        onExit(EXIT.ok);
      } finally {
        await service.close();
      }
    });
}
