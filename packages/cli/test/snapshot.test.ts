import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSnapshot, type Snapshot, snapshotText } from "@daedalyze/engine";
import { TraceStore } from "@daedalyze/store";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-snapshot-"));
const VARIABLES = ["XDG_CACHE_HOME", "XDG_DATA_HOME"] as const;
const previous = VARIABLES.map((name) => [name, process.env[name]] as const);
afterAll(() => {
  for (const [name, value] of previous) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(tmp, { recursive: true, force: true });
});

let n = 0;
let base = "";
const at = (...parts: string[]) => join(base, ...parts);
const put = (file: string, text: string): void => {
  mkdirSync(join(at(file), ".."), { recursive: true });
  writeFileSync(at(file), text);
};
const git = (repo: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd: at(repo), encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );

const skill = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: How to ${name}\n---\n${body}\n`;

/** Two people with the same commit; Ann's own skill takes the place of that of the project. */
beforeEach(() => {
  base = join(tmp, String(n++));
  process.env.XDG_CACHE_HOME = at("cache");
  process.env.XDG_DATA_HOME = at("data");
  put("repo/CLAUDE.md", "# Project\n\nRun the tests.\n");
  put("repo/.claude/skills/deploy/SKILL.md", skill("deploy", "Use the script."));
  git("repo", "init", "-q");
  git("repo", "add", "-A");
  git("repo", "commit", "-qm", "one");
  put("ann/.claude/skills/deploy/SKILL.md", skill("deploy", "Push to the server of Ann."));
  mkdirSync(at("bob/.claude"), { recursive: true });
});

async function dz(...args: string[]) {
  let out = "";
  let err = "";
  const code = await run(args, {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
  });
  return { code, out, err };
}

async function take(file: string, home: string | null, repo = "repo", ...more: string[]) {
  const user = home ? ["--user", "--home", at(home)] : [];
  const result = await dz("snapshot", at(repo), ...user, "--out", at(file), "--yes", ...more);
  expect(result.err).toContain("written: ");
  expect(result.code).toBe(EXIT.ok);
  return { ...result, file: parseSnapshot(readFileSync(at(file), "utf8")) };
}

async function against(file: string, home: string | null, repo = "repo", ...more: string[]) {
  const user = home ? ["--user", "--home", at(home)] : [];
  const args = ["doctor", at(repo), "--against", at(file), ...user, "--format", "json", ...more];
  const { code, out, err } = await dz(...args);
  if (code === EXIT.config) return { code, err, texts: [], notes: "" };
  const result = JSON.parse(out) as { differences: { text: string }[]; notes: string[] };
  return {
    code,
    err,
    texts: result.differences.map((d) => d.text),
    notes: result.notes.join("\n"),
  };
}

const change = (file: string, edit: (s: Snapshot) => void): void => {
  const snapshot = parseSnapshot(readFileSync(at(file), "utf8"));
  edit(snapshot);
  writeFileSync(at(file), snapshotText(snapshot));
};

describe("dz doctor --against", () => {
  it("names the personal skill that overrides that of the project first", async () => {
    await take("ann.json", "ann");
    put("bob/.claude/CLAUDE.md", "# Bob\n\nAnswer briefly.\n");
    const { code, texts } = await against("ann.json", "bob");
    expect(code).toBe(EXIT.findings);
    expect(texts).toEqual([
      "Claude Code skill deploy (project) is overridden in the file by Claude Code skill deploy (user), not here",
      expect.stringMatching(
        /^Claude Code instruction ~\/\.claude\/CLAUDE\.md \(user\) is only here: loaded always/,
      ),
    ]);

    await take("bob.json", "bob");
    expect((await against("bob.json", "ann")).texts[0]).toBe(
      "Claude Code skill deploy (project) is overridden here by Claude Code skill deploy (user), not in the file",
    );
  });

  it("reads well in a narrow terminal, and a name in the file cannot steer it", async () => {
    await take("ann.json", "ann");
    change("ann.json", (snapshot) => {
      snapshot.components.push({
        id: "claude-code:skill:project:\u001b[31mred",
        load: "on-invoke",
        settings: "0123456789abcdef",
      });
    });
    let out = "";
    await run(["doctor", at("repo"), "--against", at("ann.json"), "--user", "--home", at("bob")], {
      stdout: (text) => {
        out += text;
      },
      stderr: () => {},
      terminal: { columns: 60, color: false },
    });
    expect(out).toContain("2 differences");
    expect(out).not.toContain("\u001b");
    expect(Math.max(...out.split("\n").map((line) => line.length))).toBeLessThanOrEqual(60);
  });

  it("the same machine has no differences, uncommitted changes included", async () => {
    put("repo/CLAUDE.md", "# Project\n\nRun all the tests.\n");
    const { file } = await take("ann.json", "ann");
    expect(file.changed.map((c) => c.file)).toEqual(["CLAUDE.md"]);
    expect(await against("ann.json", "ann")).toMatchObject({ code: EXIT.ok, texts: [] });
  });

  it("another commit and uncommitted changes come before everything else", async () => {
    await take("ann.json", "ann");
    put("repo/README.md", "x");
    git("repo", "add", "-A");
    git("repo", "commit", "-qm", "two");
    put("repo/CLAUDE.md", "# Project\n\nRun all the tests, twice.\n");
    put("repo/.claude/skills/new/SKILL.md", skill("new", "x"));
    put("repo/CLAUDE.local.md", "Mine.\n");
    const { texts } = await against("ann.json", "bob");
    expect(texts[0]).toMatch(/^another commit: [0-9a-f]{12} here, [0-9a-f]{12} in the file$/);
    // The local file is not meant to be committed.
    expect(texts[1]).toBe(
      "2 harness files not as committed here: .claude/skills/new/SKILL.md, CLAUDE.md",
    );
    expect(texts[2]).toContain("is overridden in the file by");
    expect(texts.slice(3).join("\n")).toMatch(/CLAUDE\.local\.md \(local\) is only here/);
    expect(texts.at(-1)).toMatch(/^Claude Code instruction CLAUDE\.md \(project\): other text/);
  });

  it("without --user on one side personal settings are not compared, and it says so", async () => {
    await take("ann.json", "ann");
    expect(await against("ann.json", null)).toMatchObject({
      code: EXIT.ok,
      texts: [],
      notes: expect.stringContaining("Personal settings were not compared: add --user here."),
    });
    await take("plain.json", null);
    expect(await against("plain.json", "ann")).toMatchObject({
      code: EXIT.ok,
      notes: expect.stringContaining("the file was made without --user"),
    });
  });

  it("the same checkout with other line endings, in another place, has no differences", async () => {
    put(
      "repo/.mcp.json",
      '{\n "mcpServers": { "db": { "command": "node", "args": ["db.js"] } }\n}\n',
    );
    put(
      "repo/.claude/settings.json",
      '{\n "hooks": {"Stop": [{"hooks": [{"type": "command", "command": "a\\nb"}]}]}\n}\n',
    );
    git("repo", "add", "-A");
    git("repo", "commit", "-qm", "two");
    await take("ann.json", "ann");
    cpSync(at("repo"), at("deep/er/clone"), { recursive: true });
    cpSync(at("ann"), at("other-home"), { recursive: true });
    for (const file of [
      "deep/er/clone/CLAUDE.md",
      "deep/er/clone/.mcp.json",
      "deep/er/clone/.claude/settings.json",
      "deep/er/clone/.claude/skills/deploy/SKILL.md",
      "other-home/.claude/skills/deploy/SKILL.md",
    ])
      writeFileSync(at(file), readFileSync(at(file), "utf8").replaceAll("\n", "\r\n"));
    expect(await against("ann.json", "other-home", "deep/er/clone")).toMatchObject({
      code: EXIT.ok,
      texts: [],
    });
  });

  it("a hook above the others does not make each of them another one", async () => {
    const hooks = (...commands: string[]) =>
      JSON.stringify({
        hooks: { Stop: commands.map((command) => ({ hooks: [{ type: "command", command }] })) },
      });
    put("ann/.claude/settings.json", hooks("one", "two"));
    put("bob/.claude/skills/deploy/SKILL.md", skill("deploy", "Push to the server of Ann."));
    put("bob/.claude/settings.json", hooks("zero", "one", "two"));
    await take("ann.json", "ann");
    const { texts } = await against("ann.json", "bob");
    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatch(/^Claude Code hook Stop.* is only here: not part of the context$/);
  });

  it("the version of a CLI is that of the newest session, else unknown", async () => {
    const { file } = await take("ann.json", "ann");
    expect(file.vendors).toEqual({ "claude-code": null });
    expect((await against("ann.json", "ann")).notes).toContain(
      "The version of Claude Code is unknown here and in the file",
    );

    const store = await TraceStore.open(at("sessions.db"));
    for (const [day, version] of [
      ["01", "2.1.0"],
      ["05", "2.2.0"],
    ] as const)
      store.putSession({
        vendor: "claude-code",
        sessionId: day,
        sources: [],
        events: [
          {
            type: "session.start",
            vendor: "claude-code",
            sessionId: day,
            ts: `2026-12-${day}T10:00:00.000Z`,
            vendorVersion: version,
            agentPath: [],
            origin: "observed",
            refs: [],
            from: "log",
          },
        ],
      });
    store.close();
    change("ann.json", (s) => {
      s.vendors["claude-code"] = { version: "2.0.9", seen: "2026-11-30" };
      s.tool = "0.2.0";
    });
    const { texts } = await against("ann.json", "ann", "repo", "--store", at("sessions.db"));
    expect(texts[0]).toMatch(/^Daedalyze \S+ here, 0\.2\.0 in the file$/);
    expect(texts[1]).toBe(
      "Claude Code 2.2.0 (session of 2026-12-05) here, 2.0.9 (session of 2026-11-30) in the file",
    );
  });

  it("is of the same start: that of the file, unless another one is asked for", async () => {
    put("repo/api/CLAUDE.md", "Rules of the API.\n");
    await take("api.json", "ann", "repo", "--launch", "api");
    expect((await against("api.json", "ann")).code).toBe(EXIT.ok);
    expect(await against("api.json", "ann", "repo", "--launch", ".")).toMatchObject({
      code: EXIT.config,
      err: expect.stringContaining("is of a start in api, not in the root"),
    });
  });

  it("asks whether it is the same repository when nothing is in common", async () => {
    await take("ann.json", "ann");
    put("two/AGENTS.md", "Another one.\n");
    expect((await against("ann.json", "ann", "two")).notes).toContain("is it the same repository?");
  });

  it("refuses files that are not a snapshot, are damaged, or of a newer version", async () => {
    await take("ann.json", "ann");
    const good = JSON.parse(readFileSync(at("ann.json"), "utf8"));
    for (const [content, message] of [
      ["{", "it is not JSON"],
      ["null", "it is not a file of `dz snapshot`"],
      [JSON.stringify({ ...good, version: 2 }), "a newer Daedalyze wrote it"],
      [JSON.stringify({ ...good, components: [{}] }), "it is damaged: components.0"],
      [JSON.stringify({ ...good, launch: "../other" }), "leaves the repository"],
    ] as const) {
      put("bad.json", content);
      expect(await against("bad.json", "ann")).toMatchObject({
        code: EXIT.config,
        err: expect.stringContaining(message),
      });
    }
    expect((await against("none.json", "ann")).code).toBe(EXIT.config);
  });
});

describe("dz snapshot", () => {
  it("holds no text, no value and no path, and says which personal names it has", async () => {
    const key = "hunter2-very-secret";
    put(
      "ann/.claude/settings.json",
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: `${at("ann")}/x --token ${key}` }] }],
        },
        env: { MY_TOKEN: key },
      }),
    );
    put(
      "repo/.mcp.json",
      JSON.stringify({ mcpServers: { db: { command: at("repo", "db"), env: { DB_KEY: key } } } }),
    );
    const { out } = await take("ann.json", "ann");
    expect(out).toContain("- Claude Code skill deploy (user): loaded on-invoke");
    const text = readFileSync(at("ann.json"), "utf8");
    for (const part of [
      key,
      "DB_KEY",
      "MY_TOKEN",
      "Push",
      "Run the tests",
      "How to",
      "dz-snapshot-",
    ])
      expect(text, part).not.toContain(part);
  });

  it("a secret is no difference, another option is", async () => {
    const mcp = (...args: string[]) =>
      put("repo/.mcp.json", JSON.stringify({ mcpServers: { db: { command: "db", args } } }));
    mcp("--api-key", "mine", "--url=https://x.dev/?token=mine", "--read-only");
    const digests = async () =>
      (await take("s.json", null)).file.components.find((c) => c.id.includes("mcpServer"))
        ?.settings;
    const first = await digests();
    mcp("--api-key", "yours", "--url=https://x.dev/?token=yours", "--read-only");
    expect(await digests()).toBe(first);
    mcp("--api-key", "yours", "--url=https://x.dev/?token=yours");
    expect(await digests()).not.toBe(first);
  });

  it("a word after `token` in a description is no secret, one after an option is", async () => {
    const settings = async (description: string, command: string) => {
      put("repo/.claude/skills/deploy/SKILL.md", `---\ndescription: ${description}\n---\nx\n`);
      put(
        "repo/.claude/settings.json",
        JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command }] }] } }),
      );
      const { components } = (await take("s.json", null)).file;
      return ["skill", "hook"].map((k) => components.find((c) => c.id.includes(k))?.settings);
    };
    const [skillA, hookA] = await settings("Count the token budget", "x --token a; K_TOKEN=a y");
    const [skillB, hookB] = await settings("Count the token price", "x --token b; K_TOKEN=b y");
    expect(skillB).not.toBe(skillA);
    expect(hookB).toBe(hookA);
  });

  it("--hide-personal puts numbers there, and the comparison still works", async () => {
    put("ann/.claude/skills/secret-client/SKILL.md", skill("secret-client", "x"));
    const { out } = await take("ann.json", "ann", "repo", "--hide-personal");
    expect(out + readFileSync(at("ann.json"), "utf8")).not.toContain("secret-client");
    expect(await against("ann.json", "ann")).toMatchObject({ code: EXIT.ok, texts: [] });
    const { texts } = await against("ann.json", "bob");
    expect(texts[0]).toMatch(
      /^Claude Code skill deploy \(project\) is overridden in the file by Claude Code skill #\d, name hidden \(user\), not here$/,
    );
    expect(texts).toHaveLength(2);
  });

  it("writes only when told to, and not over another file", async () => {
    const shown = await dz("snapshot", at("repo"));
    expect(shown).toMatchObject({
      code: EXIT.ok,
      err: expect.stringContaining("nothing was written"),
    });
    expect(shown.out).toContain("add --user");
    expect((await dz("snapshot", at("repo"), "--out", at("new.json"))).code).toBe(EXIT.config);
    expect(existsSync(at("new.json"))).toBe(false);
    put("notes.json", "{}");
    const other = await dz("snapshot", at("repo"), "--out", at("notes.json"), "--yes");
    expect(other).toMatchObject({
      code: EXIT.config,
      err: expect.stringContaining("another file"),
    });
    expect(readFileSync(at("notes.json"), "utf8")).toBe("{}");
    await take("ann.json", "ann");
    await take("ann.json", "bob");
  });

  // The digests are in the repository, so that every system of the CI must come to the same.
  it.each(["managed", "codex-plugins", "copilot-user"])(
    "gives the same digests of %s on every system",
    async (name) => {
      const home = join(fixtures, name, "home");
      const { code, out } = await dz(
        "snapshot",
        join(fixtures, name, "repo"),
        "--user",
        "--home",
        home,
        "--format",
        "json",
      );
      expect(code).toBe(EXIT.ok);
      const { components } = (JSON.parse(out) as { snapshot: Snapshot }).snapshot;
      const lines = components.map((c) => JSON.stringify(c)).join("\n");
      await expect(`${lines}\n`).toMatchFileSnapshot(`./snapshots/${name}.txt`);
    },
  );
});
