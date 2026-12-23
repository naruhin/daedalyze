/**
 * A made-up running session for the demo (demo.tsx): SAMPLE events on the
 * components of fixtures/basic, some before attaching and the rest one after
 * another as time goes on. Only for screenshots and UI work.
 */
import type {
  LiveEventsParams,
  LiveEventsResult,
  LiveLimitsResult,
  LiveListResult,
  LiveSessionInfo,
} from "@daedalyze/server/protocol";

type FeedEvent = LiveEventsResult["events"][number];
type Event = FeedEvent["event"];
/** An event without what every event of the sample shares. */
type Step = { path?: string[]; text?: string; run?: FeedEvent["run"]; [field: string]: unknown };

const VENDOR = "claude-code";
const ID = "demo";
/** The same sample as a session of yesterday that has ended. */
const PAST = "demo-past";
/** It is stopped at a call until the user allows it. */
const ASKS = "demo-asks";
const SUB = ["main", "code-reviewer#a1"];
const SKILL = "claude-code:skill:project:security-checklist";
const COMMAND = "claude-code:command:project:release-notes";
const AGENT = "claude-code:agent:project:code-reviewer";
const MCP = "claude-code:mcpServer:project:tracker";
const GUARD = "claude-code:hook:project:PreToolUse:Bash:0.0";
const RULES = "claude-code:instruction:project:.claude/rules/api.md";

const WRITE = { id: "wf/write", name: "Write the jokes" };
const VOTE = { id: "wf/vote", name: "Vote" };

/** Milliseconds between two steps while it plays. */
const STEP_MS = 650;

/** The sample as groups of events logged together. */
function script(): Step[][] {
  const out: Step[][] = [];
  let context = 21_400;
  let calls = 0;
  const reply = (output: number, path?: string[], size?: number): Step => {
    if (!path) context += output;
    return {
      type: "model.call",
      model: "claude-opus-5-5",
      inputTokens: 4,
      outputTokens: output,
      cachedTokens: (size ?? context) - 4,
      ...(path ? { path } : {}),
    };
  };
  const call = (
    tool: string,
    bytes: number,
    more: {
      file?: string;
      status?: "ok" | "error" | "denied";
      with?: Step[];
      path?: string[];
      between?: Step[][];
      /** Its command or pattern. */
      text?: string;
    } = {},
  ) => {
    const callId = `c${++calls}`;
    const own = more.path ? { path: more.path } : {};
    out.push([
      reply(120 + ((calls * 137) % 600), more.path, more.path ? 9000 + calls * 700 : undefined),
      {
        type: "tool.call",
        tool,
        callId,
        ...own,
        ...(more.file ? { paths: [more.file] } : {}),
        ...(more.text ? { text: more.text } : {}),
      },
      ...(more.with ?? []).map((s) => ({ ...s, callId, ...own })),
    ]);
    for (const group of more.between ?? []) out.push(group);
    out.push([
      {
        type: "tool.result",
        tool,
        callId,
        status: more.status ?? "ok",
        resultBytes: bytes,
        ...own,
      },
      ...(tool === "Agent"
        ? [{ type: "agent.returned", agent: "code-reviewer", agentId: "a1", callId, refs: [AGENT] }]
        : []),
    ]);
    if (!more.path) context += Math.round(bytes / 2.2);
  };
  out.push([{ type: "session.start", from: "log", vendorVersion: "2.1.200" }]);
  out.push([{ type: "prompt.submitted", bytes: 210 }]);
  call("Read", 9200, { file: "/w/basic/src/api/users.ts" });
  out.push([
    {
      type: "instruction.loaded",
      reason: "lazy-path",
      file: "/w/basic/.claude/rules/api.md",
      refs: [RULES],
    },
  ]);
  call("Grep", 5100, { text: "session\\.(verify|refresh)", file: "/w/basic/src" });
  call("Read", 31_000, { file: "/w/basic/src/api/session.ts" });
  call("Bash", 2100, {
    text: "git log --oneline -5 -- src/api/session.ts",
    with: [
      {
        type: "hook.fired",
        rawEvent: "PreToolUse",
        hookName: "PreToolUse:Bash",
        decision: "allow",
        refs: [GUARD],
      },
    ],
  });
  call("Skill", 7400, {
    with: [{ type: "skill.invoked", skill: "security-checklist", by: "model", refs: [SKILL] }],
  });
  call("Edit", 900, { file: "/w/basic/src/api/session.ts" });
  call("Bash", 14_800, { status: "error", text: "pnpm test -- session" });
  call("Read", 22_000, { file: "/w/basic/test/session.test.ts" });
  call("mcp__tracker__search", 12_500, {
    with: [{ type: "mcp.call", server: "tracker", tool: "search", refs: [MCP] }],
  });
  call("WebFetch", 300, { status: "denied", text: "https://example.com/docs/sessions" });
  const live = out.length;
  call("Agent", 5200, {
    text: "Review the session check",
    with: [{ type: "agent.spawned", agent: "code-reviewer", agentId: "a1", refs: [AGENT] }],
    between: (() => {
      const main = out.length;
      call("Read", 11_000, { file: "/w/basic/src/api/users.ts", path: SUB });
      call("Grep", 3000, { path: SUB, text: "verifySession" });
      call("Bash", 6000, { path: SUB, status: "error", text: "pnpm typecheck" });
      call("Read", 26_000, { file: "/w/basic/src/api/session.ts", path: SUB });
      return out.splice(main);
    })(),
  });
  call("Edit", 1200, { file: "/w/basic/src/api/session.ts" });
  call("Bash", 41_000, { text: "SESSION_SECRET=[REDACTED] pnpm test --reporter verbose" });
  call("WebFetch", 200, { status: "denied", text: "https://example.com/changelog" });
  call("Read", 64_000, { file: "/w/basic/docs/architecture.md" });
  out.push([
    {
      type: "hook.fired",
      rawEvent: "PreToolUse",
      hookName: "PreToolUse:Bash",
      decision: "block",
      refs: [GUARD],
    },
  ]);
  call("Bash", 2600, { status: "error", text: "git push origin main" });
  out.push([
    { type: "context.compacted", tokensBefore: context, tokensAfter: 24_000, trigger: "auto" },
  ]);
  context = 24_000;
  call("Read", 8000, { file: "/w/basic/src/api/users.ts" });
  out.push([{ type: "prompt.submitted", bytes: 90 }]);
  out.push([{ type: "skill.invoked", skill: "release-notes", by: "user", refs: [COMMAND] }]);
  // A workflow: many runs of one agent at once, which end one after another.
  const NAMES =
    "Taxi driver,Night guard,Barista,Old sailor,The cat,Plumber,Teacher,Robot,Chess coach,Postman,Beekeeper,Dentist,Astronaut,Librarian,Magician,Grandmother,Goalkeeper,Baker,Detective,Tour guide".split(
      ",",
    );
  const flow = [...NAMES, "Judge A", "Judge B", "Judge C"].map((name, i) => ({
    agentId: `w${i}`,
    run: { name, group: i < NAMES.length ? WRITE : VOTE },
  }));
  const FLOW = "workflow-subagent";
  call("Workflow", 900);
  out.push(
    flow.flatMap(({ agentId, run }) => {
      const path = ["main", `${FLOW}#${agentId}`];
      const size = 9000 + agentId.length * 400;
      return [
        { type: "agent.spawned", agent: FLOW, agentId, run },
        reply(200, path, size),
        ...(Number(agentId.slice(1)) % 3 === 0
          ? []
          : [{ type: "tool.call", tool: "WebSearch", callId: `f-${agentId}`, path }]),
      ];
    }),
  );
  for (let i = 0; i < flow.length; i += 4)
    out.push(
      flow.slice(i, i + 4).map(({ agentId }) => ({ type: "agent.returned", agent: FLOW, agentId })),
    );
  call("Bash", 5000, { text: "git diff --stat" });
  call("Edit", 700, { file: "/w/basic/CHANGELOG.md" });
  out.push([reply(900)]);
  return Object.assign(out, { live });
}

export function demoLive(now = Date.now()) {
  const groups = script() as Step[][] & { live: number };
  const startedAt = new Date(now - 11 * 60_000).toISOString();
  let seq = 0;
  /** Each event with the moment it is logged: before attaching, or `now` and on. */
  const events = groups.flatMap((group, i) => {
    const at =
      i < groups.live ? now - (groups.live - i) * 20_000 : now + (i - groups.live + 1) * STEP_MS;
    return group.map(({ path, text, run, ...step }) => ({
      at,
      seq: ++seq,
      text,
      run,
      event: {
        ts: new Date(at).toISOString(),
        sessionId: ID,
        agentPath: path ?? ["main"],
        vendor: VENDOR,
        origin: "observed",
        refs: [],
        ...step,
      } as unknown as Event,
    }));
  });
  const end = events.at(-1)?.at ?? now;
  const info = (id: string, more: Partial<LiveSessionInfo>): LiveSessionInfo => ({
    vendor: VENDOR,
    sessionId: id,
    cwd: "/w/basic",
    running: true,
    status: "idle",
    startedAt,
    entrypoint: "cli",
    via: "registry",
    started: true,
    ...more,
  });
  const demo = () =>
    info(ID, { name: "Fix the session check", status: Date.now() < end ? "busy" : "idle" });
  const asks = () =>
    info(ASKS, { name: "Release notes", status: "waiting", waitingFor: "permission" });
  // Up to a command without its result.
  const asked = events.slice(
    0,
    events.findLastIndex(
      (e) =>
        e.event.type === "tool.call" &&
        e.event.tool === "Bash" &&
        e.event.agentPath.length === 1 &&
        e.at < now,
    ) + 1,
  );
  return {
    list: (): LiveListResult => ({
      cursor: "demo",
      vendors: [VENDOR],
      sessions: [
        info("5f2c81d0-new", {
          started: false,
          entrypoint: "claude-vscode",
          startedAt: new Date(now - 40_000).toISOString(),
        }),
        demo(),
        asks(),
      ],
    }),
    limits: (): LiveLimitsResult => ({
      limits: [{ model: "claude-opus-5-5", tokens: 160_000, compactions: 6 }],
    }),
    async events(params: LiveEventsParams, signal?: AbortSignal): Promise<LiveEventsResult> {
      const after = params.cursor === undefined ? 0 : Number(params.cursor);
      if (params.sessionId === PAST) {
        const day = 24 * 60 * 60_000;
        const at = (ms: number) => new Date(ms - day).toISOString();
        return structuredClone({
          session: info(PAST, {
            running: false,
            status: "unknown",
            via: "log",
            startedAt: at(events[0]?.at ?? now),
          }),
          cursor: String(events.at(-1)?.seq),
          reset: params.cursor === undefined,
          events: (params.cursor === undefined ? events : []).map((e) => ({
            seq: e.seq,
            // Slower than the running one: its steps are for the eye.
            event: { ...e.event, ts: at(now + (e.at - now) * (e.at > now ? 8 : 1)) },
            ...(params.texts && e.text ? { text: e.text } : {}),
            ...(e.run ? { run: e.run } : {}),
          })),
          more: false,
        });
      }
      const own = params.sessionId === ID ? events : params.sessionId === ASKS ? asked : [];
      const deadline = Date.now() + (params.waitMs ?? 0);
      for (;;) {
        signal?.throwIfAborted();
        const news = own.filter((e) => e.seq > after && e.at <= Date.now());
        if (news.length > 0 || Date.now() >= deadline) {
          return structuredClone({
            session:
              params.sessionId === ID
                ? demo()
                : params.sessionId === ASKS
                  ? asks()
                  : info(params.sessionId, { started: false }),
            cursor: String(news.at(-1)?.seq ?? after),
            reset: params.cursor === undefined,
            events: news.map((e) => ({
              seq: e.seq,
              event: e.event,
              ...(params.texts && e.text ? { text: e.text } : {}),
              ...(e.run ? { run: e.run } : {}),
            })),
            more: false,
          });
        }
        await new Promise((done) => setTimeout(done, 100));
      }
    },
  };
}
