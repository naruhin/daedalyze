import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { encodeProjectDir } from "../../../packages/adapter-claude-code/src/index.ts";

/**
 * Activates the extension against a fake `vscode` module, with the real server
 * run from the sources (tsx). HOME and the cache point at a temp directory, so
 * nothing of the user's own harness, logs or store is read.
 */
const fake = vi.hoisted(() => {
  // biome-ignore lint/suspicious/noExplicitAny: a loose fake of the vscode API.
  type Any = any;
  const nodePath = require("node:path") as typeof import("node:path");
  const fsp = require("node:fs/promises") as typeof import("node:fs/promises");

  class Uri {
    constructor(
      readonly scheme: string,
      readonly fsPath: string,
    ) {}
    static file(path: string) {
      return new Uri("file", nodePath.resolve(path));
    }
    static joinPath(base: Uri, ...parts: string[]) {
      return Uri.file(nodePath.join(base.fsPath, ...parts));
    }
    static parse(value: string) {
      return new Uri("https", value);
    }
    toString() {
      return `${this.scheme}://${this.fsPath.replace(/\\/g, "/")}`;
    }
  }

  class EventEmitter<T> {
    private readonly listeners = new Set<(value: T) => void>();
    event = (listener: (value: T) => void) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
    fire(value: T) {
      for (const listener of this.listeners) listener(value);
    }
    dispose() {
      this.listeners.clear();
    }
  }

  class Position {
    constructor(
      readonly line: number,
      readonly character: number,
    ) {}
  }
  class Range {
    readonly start: Position;
    readonly end: Position;
    constructor(a: Any, b: Any, c?: number, d?: number) {
      if (typeof a === "number") {
        this.start = new Position(a, b);
        this.end = new Position(c ?? a, d ?? b);
      } else {
        this.start = a;
        this.end = b;
      }
    }
  }
  class Diagnostic {
    source?: string;
    code?: string;
    constructor(
      readonly range: Range,
      readonly message: string,
      readonly severity: number,
    ) {}
  }
  class TreeItem {
    [key: string]: unknown;
    constructor(
      readonly label: string,
      readonly collapsibleState: number,
    ) {}
  }
  class ThemeIcon {
    constructor(readonly id: string) {}
  }
  class Disposable {
    constructor(private readonly fn: () => void) {}
    dispose() {
      this.fn();
    }
  }
  class RelativePattern {
    constructor(
      readonly base: Any,
      readonly pattern: string,
    ) {}
  }

  const state = {
    settings: {} as Record<string, unknown>,
    folders: [] as Any[],
    commands: new Map<string, (...args: Any[]) => unknown>(),
    diagnostics: new Map<string, Diagnostic[]>(),
    tree: undefined as Any,
    view: undefined as Any,
    panels: [] as Any[],
    watchers: [] as Any[],
    output: [] as string[],
    errors: [] as string[],
    errorActions: [] as string[][],
    configListeners: [] as ((event: Any) => void)[],
    warnings: [] as string[],
    infos: [] as string[],
    infoActions: [] as string[][],
    /** The button the user presses in the next information message. */
    answer: undefined as string | undefined,
    statusBar: [] as string[],
    shown: [] as { uri: Uri; options: Any }[],
    colorThemeKind: 2,
    contexts: {} as Record<string, unknown>,
    executed: [] as Any[][],
  };

  const vscode = {
    Uri,
    EventEmitter,
    Position,
    Range,
    Diagnostic,
    TreeItem,
    ThemeIcon,
    Disposable,
    RelativePattern,
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1, Beside: -2, One: 1 },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    ProgressLocation: { Notification: 15 },
    FileType: { File: 1, Directory: 2 },
    ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
    window: {
      get activeColorTheme() {
        return { kind: state.colorThemeKind };
      },
      onDidChangeActiveColorTheme: () => ({ dispose() {} }),
      createOutputChannel: () => ({
        append: (text: string) => state.output.push(text),
        appendLine: (text: string) => state.output.push(`${text}\n`),
        show() {},
        dispose() {},
      }),
      createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
      createTreeView: (_id: string, options: Any) => {
        state.tree = options.treeDataProvider;
        state.view = { message: undefined, dispose() {} };
        return state.view;
      },
      createWebviewPanel: () => {
        const received = new EventEmitter<unknown>();
        const disposed = new EventEmitter<void>();
        const panel = {
          posted: [] as Any[],
          receive: (data: unknown) => received.fire(data),
          viewColumn: 1,
          reveal() {},
          onDidDispose: disposed.event,
          dispose: () => disposed.fire(),
          webview: {
            html: "",
            cspSource: "vscode-res:",
            asWebviewUri: (uri: Uri) => ({ toString: () => `vscode-res:${uri.toString()}` }),
            postMessage: async (message: unknown) => {
              panel.posted.push(message);
              return true;
            },
            onDidReceiveMessage: received.event,
          },
        };
        state.panels.push(panel);
        return panel;
      },
      showTextDocument: async (uri: Uri, options: Any) => {
        state.shown.push({ uri, options });
      },
      showErrorMessage: async (message: string, ...actions: string[]) => {
        state.errors.push(message);
        state.errorActions.push(actions);
        return undefined;
      },
      showWarningMessage: async (message: string) => {
        state.warnings.push(message);
        return undefined;
      },
      showInformationMessage: async (message: string, ...actions: string[]) => {
        state.infos.push(message);
        state.infoActions.push(actions);
        return state.answer;
      },
      setStatusBarMessage: (text: string) => {
        state.statusBar.push(text);
        return { dispose() {} };
      },
      withProgress: (_options: Any, task: Any) =>
        task(
          { report() {} },
          { isCancellationRequested: false, onCancellationRequested: () => ({ dispose() {} }) },
        ),
    },
    languages: {
      createDiagnosticCollection: () => ({
        set: (uri: Uri, list: Diagnostic[]) => state.diagnostics.set(uri.fsPath, list),
        clear: () => state.diagnostics.clear(),
        dispose() {},
      }),
    },
    workspace: {
      get workspaceFolders() {
        return state.folders;
      },
      getConfiguration: () => ({
        get: (key: string) => state.settings[key],
        inspect: (key: string) => ({ key, globalValue: state.settings[key] }),
      }),
      onDidChangeConfiguration: (listener: (event: Any) => void) => {
        state.configListeners.push(listener);
        return {
          dispose: () => state.configListeners.splice(state.configListeners.indexOf(listener), 1),
        };
      },
      onDidChangeWorkspaceFolders: () => ({ dispose() {} }),
      asRelativePath: (uri: Uri) =>
        nodePath.relative(state.folders[0].uri.fsPath, uri.fsPath).replace(/\\/g, "/"),
      createFileSystemWatcher: () => {
        const events = {
          create: new EventEmitter<Uri>(),
          change: new EventEmitter<Uri>(),
          del: new EventEmitter<Uri>(),
        };
        const watcher = {
          fire: (uri: Uri) => events.change.fire(uri),
          onDidCreate: events.create.event,
          onDidChange: events.change.event,
          onDidDelete: events.del.event,
          dispose() {},
        };
        state.watchers.push(watcher);
        return watcher;
      },
      fs: {
        readFile: async (uri: Uri) => new Uint8Array(await fsp.readFile(uri.fsPath)),
        stat: async (uri: Uri) => ({
          type: (await fsp.stat(uri.fsPath)).isDirectory() ? 2 : 1,
        }),
      },
    },
    commands: {
      registerCommand: (id: string, fn: (...args: Any[]) => unknown) => {
        state.commands.set(id, fn);
        return { dispose: () => state.commands.delete(id) };
      },
      executeCommand: async (id: string, ...args: Any[]) => {
        if (id === "setContext") state.contexts[args[0]] = args[1];
        else state.executed.push([id, ...args]);
      },
    },
    env: { openExternal: async () => true },
  };
  return { vscode, state, Uri };
});

vi.mock("vscode", () => fake.vscode);

const { activate, deactivate } = await import("../src/extension.ts");

const root = fileURLToPath(new URL("../../..", import.meta.url));
const shell = join(root, "shells", "vscode");
const repo = join(root, "fixtures", "basic", "repo");
const tmp = mkdtempSync(join(tmpdir(), "dz-vscode-ext-"));
// The extension root of the test: a stand-in for the UI bundle, so the test does not need
// `pnpm build` (media/ui is a build output, absent from a clean checkout).
const extension = join(tmp, "extension");
mkdirSync(join(extension, "media", "ui"), { recursive: true });
writeFileSync(
  join(extension, "media", "ui", "index.html"),
  `<!doctype html>
<html lang="en">
  <head><script type="module" crossorigin src="./assets/index.js"></script></head>
  <body><div id="root"></div></body>
</html>
`,
);
const saved = { ...process.env };

const until = async (check: () => boolean, ms = 30_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};

function context(workspace = new Map<string, unknown>()) {
  return {
    workspaceState: {
      get: (key: string) => workspace.get(key),
      update: async (key: string, value: unknown) => void workspace.set(key, value),
    },
    subscriptions: [] as { dispose(): unknown }[],
    extensionUri: fake.Uri.file(extension),
    extension: { id: "daedalyze.daedalyze-vscode" },
    // The server from the sources instead of the bundle: node runs it with --import tsx.
    asAbsolutePath: (path: string) =>
      path === "dist/daedalyze.mjs" ? join(root, "packages/cli/src/bin.ts") : join(shell, path),
  };
}

beforeAll(() => {
  process.env.HOME = tmp;
  process.env.USERPROFILE = tmp;
  process.env.XDG_CACHE_HOME = tmp;
  // By URL: the server's working directory is the analysed folder, which may be a temp copy.
  process.env.NODE_OPTIONS = `--import ${pathToFileURL(join(root, "node_modules/tsx/dist/loader.mjs")).href}`;
  fake.state.folders = [{ uri: fake.Uri.file(repo), name: "repo", index: 0 }];
});

afterAll(async () => {
  await deactivate();
  for (const key of ["HOME", "USERPROFILE", "XDG_CACHE_HOME", "NODE_OPTIONS"]) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  rmSync(tmp, { recursive: true, force: true });
});

describe("extension", () => {
  it("reports a missing Node.js with what to do", async () => {
    fake.state.settings = { nodePath: join(tmp, "no-such-node"), problems: true };
    const ctx = context();
    activate(ctx as never);
    await until(() => fake.state.errors.length > 0);
    expect(fake.state.errors[0]).toContain("daedalyze.nodePath");
    expect(fake.state.errorActions[0]).toContain("Get Node.js");
    // The view shows its welcome text for this, which any message would hide.
    expect(fake.state.view.message).toBeUndefined();
    expect(fake.state.contexts["daedalyze.noNode"]).toBe(true);
    await fake.state.commands.get("daedalyze.gettingStarted")?.();
    expect(fake.state.executed.at(-1)).toEqual([
      "workbench.action.openWalkthrough",
      "daedalyze.daedalyze-vscode#start",
      false,
    ]);
    await deactivate();
    for (const disposable of ctx.subscriptions) disposable.dispose();
  });

  it("fills Problems and Components, relays the webview and opens files safely", async () => {
    fake.state.settings = { nodePath: process.execPath, userLayer: false, problems: true };
    fake.state.diagnostics.clear();
    const ctx = context();
    activate(ctx as never);
    const { state } = fake;

    // Problems panel from findings/list.
    await until(() => state.diagnostics.size > 0);
    const claude = state.diagnostics.get(join(repo, "CLAUDE.md"));
    expect(claude?.map((d) => [d.range.start.line, d.severity, d.code, d.source])).toEqual([
      [0, 1, "drift/diverged", "Daedalyze"],
      [9, 2, "drift/missing", "Daedalyze"],
    ]);

    // Components tree from workspace/ir.
    await until(() => state.tree.getChildren().length > 0);
    expect(state.contexts["daedalyze.noNode"]).toBe(false);
    const vendors = state.tree.getChildren();
    expect(vendors.map((v: { vendor: string }) => v.vendor)).toEqual(["claude-code", "codex"]);
    const kinds = state.tree.getChildren(vendors[0]);
    const agent = state.tree.getChildren(
      kinds.find((k: { kind: string }) => k.kind === "agent"),
    )[0];
    const item = state.tree.getTreeItem(agent);
    expect(item.label).toBe("code-reviewer");
    expect(item.description).toBe("≈22 tokens");
    expect(item.contextValue).toBe("component");
    expect(item.command).toMatchObject({
      command: "daedalyze.openSource",
      arguments: [{ file: ".claude/agents/code-reviewer.md", line: 1 }],
    });

    // Clicking a component opens its file at the line.
    await state.commands.get("daedalyze.openSource")?.({ file: "CLAUDE.md", line: 10 });
    expect(state.shown.at(-1)?.uri.fsPath).toBe(join(repo, "CLAUDE.md"));
    expect(state.shown.at(-1)?.options.selection.start.line).toBe(9);

    // The webview: page with CSP, requests relayed, focus delivered after ready.
    state.commands.get("daedalyze.showInGraph")?.(agent);
    const panel = state.panels.at(-1);
    await until(() => panel.webview.html !== "");
    expect(panel.webview.html).toContain("Content-Security-Policy");
    // No theme setting: the page starts in the editor's colours.
    expect(panel.webview.html).toMatch(/<html[^>]* data-theme="ide"/);
    panel.receive({ type: "ready" });
    expect(panel.posted).toContainEqual({
      type: "focus",
      nodeId: "claude-code:agent:project:code-reviewer",
    });

    // A change of the theme setting reaches the open page without a reload.
    state.settings.theme = "daedalyze";
    for (const listener of state.configListeners) {
      listener({ affectsConfiguration: (key: string) => key === "daedalyze.theme" });
    }
    expect(panel.posted).toContainEqual({ type: "theme", theme: "daedalyze" });
    delete state.settings.theme;
    panel.receive({ type: "rpc", id: 1, method: "initialize" });
    await until(() => panel.posted.some((m: { message?: { id?: number } }) => m.message?.id === 1));
    const reply = panel.posted.find((m: { message?: { id?: number } }) => m.message?.id === 1);
    expect(reply.message.result.protocolVersion).toBe(1);

    // Open from the webview: inside the folder opens beside, outside is refused.
    panel.receive({ type: "open", location: { file: "../../../package.json", line: 1 } });
    await until(() => state.warnings.length > 0);
    expect(state.warnings[0]).toContain("not a file inside the workspace folder");
    const shown = state.shown.length;
    panel.receive({ type: "open", location: { file: "AGENTS.md", line: 2 } });
    await until(() => state.shown.length > shown);
    expect(state.shown.at(-1)?.uri.fsPath).toBe(join(repo, "AGENTS.md"));
    expect(state.shown.at(-1)?.options.viewColumn).toBe(-2);

    // A change of a harness file reloads the server; the webview hears about it.
    const changed = () =>
      panel.posted.filter(
        (m: { message?: { method?: string } }) => m.message?.method === "workspace/changed",
      ).length;
    state.watchers.at(-1).fire(fake.Uri.file(join(repo, ".claude/settings.json")));
    await until(() => changed() === 1);
    await state.commands.get("daedalyze.reload")?.();
    await until(() => changed() === 2);

    await deactivate();
    for (const disposable of ctx.subscriptions) disposable.dispose();
  }, 90_000);

  it("stops on a broken config.yaml with its reason and restarts when the file is fixed", async () => {
    const folder = join(tmp, "broken");
    cpSync(repo, folder, { recursive: true });
    mkdirSync(join(folder, ".daedalyze"), { recursive: true });
    const config = join(folder, ".daedalyze", "config.yaml");
    writeFileSync(config, "rules: [unclosed\n");
    const { state } = fake;
    state.folders = [{ uri: fake.Uri.file(folder), name: "broken", index: 0 }];
    state.settings = { nodePath: process.execPath, userLayer: false, problems: true };
    state.errors.length = 0;
    state.errorActions.length = 0;
    state.diagnostics.clear();
    const ctx = context();
    try {
      activate(ctx as never);
      await until(() => state.errors.length > 0);
      expect(state.errors[0]).toMatch(/config\.yaml/);
      expect(state.errorActions[0]).not.toContain("Get Node.js");
      expect(state.view.message).toBe(state.errors[0]);
      // No restart loop: one failure, one message.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      expect(state.errors).toHaveLength(1);

      // Saving a fixed config brings the server back without a manual reload.
      writeFileSync(config, "");
      state.watchers.at(-1).fire(fake.Uri.file(config));
      await until(() => state.diagnostics.size > 0);
      expect(state.view.message).toBeUndefined();
      expect(state.tree.getChildren().length).toBeGreaterThan(0);

      // A server that fails later leaves no stale problems or components behind.
      state.settings = { ...state.settings, nodePath: join(tmp, "no-such-node") };
      for (const listener of state.configListeners) {
        listener({ affectsConfiguration: (key: string) => key === "daedalyze.nodePath" });
      }
      await until(() => state.errors.length > 1);
      expect(state.diagnostics.size).toBe(0);
      expect(state.tree.getChildren()).toEqual([]);
    } finally {
      await deactivate();
      for (const disposable of ctx.subscriptions) disposable.dispose();
      state.folders = [{ uri: fake.Uri.file(repo), name: "repo", index: 0 }];
    }
  }, 90_000);

  it("imports new sessions on opening only for a folder where the user agreed", async () => {
    const { state } = fake;
    const folder = join(tmp, "sessions");
    cpSync(repo, folder, { recursive: true });
    const logs = join(tmp, ".claude", "projects", encodeProjectDir(folder));
    mkdirSync(logs, { recursive: true });
    const recorded = readFileSync(
      join(root, "fixtures/traces/claude-code/project/S2.jsonl"),
      "utf8",
    ).replaceAll("/w/basic", folder.replace(/\\/g, "/"));
    const write = (id: string) =>
      writeFileSync(
        join(logs, `${id}.jsonl`),
        recorded.replaceAll('"sessionId": "S2"', `"sessionId": "${id}"`),
      );
    write("A");
    const workspace = new Map<string, unknown>();
    /** Opens the folder, does something, closes it; returns how many sessions are imported. */
    const session = async (act: () => Promise<void> = async () => {}) => {
      const ctx = context(workspace);
      state.contexts["daedalyze.ready"] = false;
      state.tree = undefined;
      state.panels.length = 0;
      activate(ctx as never);
      try {
        await until(() => state.contexts["daedalyze.ready"] === true);
        await act();
        state.commands.get("daedalyze.open")?.();
        const panel = state.panels.at(-1);
        await until(() => panel.webview.html !== "");
        // The answer comes after a running import: the list is asked for until it is quiet.
        let total = -1;
        for (let id = 1; id < 40; id++) {
          panel.receive({ type: "rpc", id, method: "sessions/list" });
          const reply = () =>
            panel.posted.find((m: { message?: { id?: number } }) => m.message?.id === id);
          await until(() => reply() !== undefined);
          const now = reply().message.result.total;
          if (now === total && id > 8) break;
          total = now;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return total;
      } finally {
        await deactivate();
        for (const disposable of ctx.subscriptions) disposable.dispose();
      }
    };
    state.folders = [{ uri: fake.Uri.file(folder), name: "sessions", index: 0 }];
    // What a repository could bring along in .vscode/settings.json is not a consent.
    state.settings = { nodePath: process.execPath, problems: false, autoImport: true };
    state.infos.length = 0;
    state.infoActions.length = 0;
    try {
      expect(await session()).toBe(0);
      expect(state.contexts["daedalyze.autoImport"]).toBe(false);

      // An import by hand offers it.
      state.answer = "Import New Ones on Opening";
      expect(
        await session(async () => void (await state.commands.get("daedalyze.import")?.())),
      ).toBe(1);
      expect(state.infoActions).toEqual([["Open Sessions", "Import New Ones on Opening"]]);
      expect(state.contexts["daedalyze.autoImport"]).toBe(true);

      state.answer = undefined;
      state.statusBar.length = 0;
      expect(await session()).toBe(1);
      expect(state.statusBar).toEqual([]);
      write("B");
      expect(await session()).toBe(2);
      expect(state.statusBar).toEqual(["Daedalyze: imported 1 session"]);
      expect(state.infos).toHaveLength(1);

      write("C");
      await session(async () => void (await state.commands.get("daedalyze.autoImportOff")?.()));
      write("D");
      expect(state.contexts["daedalyze.autoImport"]).toBe(false);
      expect(await session()).toBe(3);
    } finally {
      state.answer = undefined;
      state.folders = [{ uri: fake.Uri.file(repo), name: "repo", index: 0 }];
    }
  }, 120_000);

  it("opens user-layer files only while the user layer is on", async () => {
    // HOME and USERPROFILE point at the temp directory (beforeAll).
    mkdirSync(join(tmp, ".claude"), { recursive: true });
    mkdirSync(join(tmp, ".ssh"), { recursive: true });
    writeFileSync(join(tmp, ".claude", "CLAUDE.md"), "# user\n\nline 3\n");
    writeFileSync(join(tmp, ".ssh", "id_rsa"), "secret\n");
    const { state } = fake;
    // An unusable node keeps the server down: opening files does not need it.
    state.settings = { nodePath: join(tmp, "no-such-node"), userLayer: true, problems: true };
    state.warnings.length = 0;
    const ctx = context();
    try {
      activate(ctx as never);
      const open = state.commands.get("daedalyze.openSource");
      const shown = state.shown.length;
      await open?.({ file: "~/.claude/CLAUDE.md", line: 3 });
      expect(state.shown).toHaveLength(shown + 1);
      expect(state.shown.at(-1)?.uri.fsPath).toBe(join(tmp, ".claude", "CLAUDE.md"));
      expect(state.shown.at(-1)?.options.selection.start.line).toBe(2);

      await open?.({ file: "~/.ssh/id_rsa", line: 1 });
      await open?.({ file: "~/../x", line: 1 });
      expect(state.shown).toHaveLength(shown + 1);
      expect(state.warnings).toHaveLength(2);

      state.settings = { ...state.settings, userLayer: false };
      await open?.({ file: "~/.claude/CLAUDE.md", line: 1 });
      expect(state.shown).toHaveLength(shown + 1);
      expect(state.warnings).toHaveLength(3);
    } finally {
      await deactivate();
      for (const disposable of ctx.subscriptions) disposable.dispose();
    }
  }, 60_000);
});
