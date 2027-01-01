/**
 * A made-up running session for the demo (demo.tsx): SAMPLE events on the
 * components of fixtures/basic, some before attaching and the rest one after
 * another as time goes on. Only for screenshots and UI work.
 */
import type {
  LiveCrewMember,
  LiveCrewsResult,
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

/** Tokens in the context when the first step plays. */
const FIRST_CONTEXT = 73_600;

/** Milliseconds between two steps while it plays. */
const STEP_MS = 650;

/** What the sessions of the map have called: from nearly nothing to a long day's work. */
const CREWS: Record<string, readonly (readonly [kind: string, label: string, uses: number])[]> = {
  [ID]: [
    ["tool", "Read", 41],
    ["tool", "Bash", 24],
    ["tool", "Edit", 12],
    ["agent", "code-reviewer", 2],
    ["skill", "security-checklist", 1],
    ["mcpServer", "tracker", 5],
  ],
  [ASKS]: [
    ["tool", "Bash", 6],
    ["command", "release-notes", 1],
    ["tool", "Read", 4],
  ],
  "demo-more-0": [
    ["tool", "Grep", 310],
    ["tool", "Bash", 940],
    ["tool", "Read", 720],
    ["tool", "Edit", 260],
    ["agent", "Explore", 18],
    ["agent", "code-reviewer", 6],
    ["mcpServer", "tracker", 64],
    ["mcpServer", "browser", 120],
    ["skill", "security-checklist", 3],
    ["tool", "Write", 33],
    ["command", "release-notes", 2],
    ["tool", "WebSearch", 14],
    ["skill", "write-tests", 5],
    ["mcpServer", "docs", 1],
    ["tool", "Glob", 21],
  ],
  "demo-more-1": [
    ["tool", "Read", 9],
    ["mcpServer", "docs", 3],
  ],
  "demo-more-2": [
    ["tool", "Bash", 88],
    ["tool", "Edit", 30],
    ["tool", "Read", 52],
    ["mcpServer", "docs", 8],
    ["agent", "Explore", 1],
  ],
  "demo-more-3": [
    ["tool", "Read", 16],
    ["tool", "WebSearch", 7],
    ["tool", "Grep", 11],
    ["skill", "security-checklist", 1],
  ],
};
/** Components of the busy ones with an open call, one after another. */
const CREW_STEP_MS = 3000;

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

/** `full`: how full the context is before the first step that plays, 0..1; for the weather. */
export function demoLive(now = Date.now(), full?: number) {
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
  /** More of them for the map: `?view=map`. */
  const others = () =>
    [
      { name: "Search in the settings", status: "busy", since: 12 },
      { name: "Which database for the tests?", status: "waiting", waitingFor: "answer", since: 4 },
      { name: "Update the dependencies", status: "idle", since: 9 },
      { name: "Old idea about caching", status: "idle", since: 60 * 50 },
    ].map(({ since, ...more }, i) =>
      info(`demo-more-${i}`, {
        ...(more as Partial<LiveSessionInfo>),
        startedAt: new Date(now - (i + since + 30) * 60_000).toISOString(),
        since: new Date(now - since * 60_000).toISOString(),
      }),
    );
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
        ...others(),
      ],
    }),
    crews: (): LiveCrewsResult => ({
      crews: Object.entries(CREWS).map(([sessionId, crew]) => {
        const status =
          sessionId === ID ? demo().status : sessionId === ASKS ? "waiting" : undefined;
        const busy = status === "busy" || sessionId === "demo-more-0";
        const step = Math.floor(Date.now() / CREW_STEP_MS) % crew.length;
        return {
          vendor: VENDOR,
          sessionId,
          calls: crew.reduce((sum, [, , uses]) => sum + uses, 0),
          size: sessionId === "demo-more-0" ? 29 : crew.length,
          members: crew.map(([kind, label, uses], i): LiveCrewMember => {
            const open = busy && (i === step || (kind === "agent" && i % 2 === 0));
            const held = status === "waiting" && i === 0;
            return {
              key: `${kind}:${label}`,
              kind,
              label,
              uses,
              ...(open ? { state: "open" } : held ? { state: "held" } : {}),
            };
          }),
        };
      }),
    }),
    limits: (): LiveLimitsResult => ({
      limits: [
        {
          model: "claude-opus-5-5",
          tokens: full ? Math.round(FIRST_CONTEXT / full) : 160_000,
          compactions: 6,
        },
      ],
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
