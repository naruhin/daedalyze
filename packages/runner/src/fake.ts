import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RunOutcome, RunRequest } from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import type { Driver } from "./run.ts";

/**
 * A scripted vendor for tests and dry runs of the runner: no model, no CLI.
 * A script lists what the "agent" does; the driver turns it into trace
 * events, writes files into the working copy, and reports a cost.
 */

export type FakeAction =
  | { tool: string; input?: unknown; paths?: string[] }
  | { skill: string }
  | { agent: string; actions?: FakeAction[] }
  | { hook: string; decision?: "allow" | "block" | "modify" | "none" }
  | { load: string }
  | { write: string; text: string }
  | { reply: string };

export interface FakeScript {
  actions: FakeAction[];
  costUsd?: number;
  status?: RunOutcome["status"];
  /** Input tokens of each model call; grows by this much per call. */
  contextStep?: number;
}

export function fakeDriver(
  vendor: string,
  script: (request: RunRequest, call: number) => FakeScript | Promise<FakeScript>,
): Driver {
  let calls = 0;
  return async (request) => {
    calls += 1;
    const plan = await script(request, calls);
    const name = request.model ?? "fake";
    const events: TraceEvent[] = [];
    const inputs = new Map<string, unknown>();
    let clock = Date.parse("2026-01-01T00:00:00.000Z") + calls * 3_600_000;
    let n = 0;
    let context = 0;
    let lastMessage: string | undefined;
    const emit = (path: string[], body: Record<string, unknown>) => {
      events.push({
        ts: new Date(clock++).toISOString(),
        sessionId: request.runId,
        turn: 1,
        agentPath: path,
        vendor,
        origin: "observed",
        refs: [],
        ...body,
      } as unknown as TraceEvent);
    };
    const model = (path: string[]) => {
      context += plan.contextStep ?? 1000;
      emit(path, { type: "model.call", model: name, inputTokens: context, outputTokens: 10 });
    };
    const act = async (actions: readonly FakeAction[], path: string[]): Promise<void> => {
      for (const a of actions) {
        if (request.signal?.aborted) throw new Error("aborted");
        model(path);
        const callId = `call_${++n}`;
        if ("tool" in a) {
          if (a.input !== undefined) inputs.set(callId, a.input);
          emit(path, {
            type: "tool.call",
            callId,
            tool: a.tool,
            ...(a.paths ? { paths: a.paths } : {}),
          });
          emit(path, { type: "tool.result", callId, tool: a.tool, status: "ok" });
        } else if ("skill" in a) {
          inputs.set(callId, { skill: a.skill });
          emit(path, { type: "tool.call", callId, tool: "Skill" });
          emit(path, { type: "skill.invoked", skill: a.skill, by: "model", callId });
        } else if ("agent" in a) {
          emit(path, { type: "tool.call", callId, tool: "Agent" });
          emit(path, { type: "agent.spawned", agent: a.agent, callId });
          await act(a.actions ?? [], [...path, `${a.agent}#${n}`]);
          emit(path, { type: "agent.returned", agent: a.agent, callId });
        } else if ("hook" in a) {
          const [rawEvent] = a.hook.split(":");
          emit(path, {
            type: "hook.fired",
            rawEvent,
            hookName: a.hook,
            decision: a.decision ?? "none",
          });
        } else if ("load" in a) {
          emit(path, {
            type: "instruction.loaded",
            reason: "lazy-path",
            file: join(request.workdir, a.load),
          });
        } else if ("write" in a) {
          const file = join(request.workdir, a.write);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, a.text);
          inputs.set(callId, { file_path: a.write, content: a.text });
          emit(path, { type: "tool.call", callId, tool: "Write", paths: [file] });
          emit(path, { type: "tool.result", callId, tool: "Write", status: "ok" });
        } else {
          lastMessage = a.reply;
        }
      }
    };
    emit(["main"], { type: "session.start", from: "run", cwd: request.workdir, model: name });
    emit(["main"], {
      type: "prompt.submitted",
      bytes: Buffer.byteLength(request.prompt),
      scenario: request.runId,
    });
    await act(plan.actions, ["main"]);
    emit(["main"], { type: "session.end" });
    return {
      status: plan.status ?? "completed",
      events,
      toolInputs: inputs,
      ...(lastMessage !== undefined ? { lastMessage } : {}),
      ...(plan.costUsd !== undefined ? { costUsd: plan.costUsd } : {}),
    };
  };
}
