import { homedir } from "node:os";
import type {
  FindingsResult,
  ImportProgressNotification,
  ImportResultMessage,
} from "@daedalyze/server/protocol";
import type { FileLocation } from "@daedalyze/ui/src/transport.ts";
import * as vscode from "vscode";
import { CancellationTokenSource } from "vscode-jsonrpc";
import { ComponentsProvider } from "./components.ts";
import { type DiagnosticSeverity, groupFindings } from "./diagnostics.ts";
import { HarnessPanel } from "./panel.ts";
import {
  movedUserLayer,
  resolveSource,
  resolveSourceReal,
  type SourceRoots,
  safeLine,
} from "./paths.ts";
import { errorPayload, type SendRequest } from "./relay.ts";
import { type FailureCause, probeNode, ServerClient, serveArgs } from "./server.ts";
import type { ComponentItem } from "./tree.ts";
import { debounce, HARNESS_GLOB, isHarnessFile } from "./watch.ts";

const SECTION = "daedalyze";
const CANCELLED = -32800;
const BUSY = -32003;
/** The server went away: that is reported by itself. */
const UNAVAILABLE = -32099;

const SEVERITY: Record<DiagnosticSeverity, vscode.DiagnosticSeverity> = {
  error: vscode.DiagnosticSeverity.Error,
  warning: vscode.DiagnosticSeverity.Warning,
  information: vscode.DiagnosticSeverity.Information,
};

let client: ServerClient | undefined;

const config = () => vscode.workspace.getConfiguration(SECTION);

/** The folder the server analyses: the first of the workspace. */
const folder = (): vscode.WorkspaceFolder | undefined => vscode.workspace.workspaceFolders?.[0];

/** A context key for the `when` clauses of package.json. */
const setContext = (key: string, value: boolean) =>
  void vscode.commands.executeCommand("setContext", `${SECTION}.${key}`, value);

/** Where reported files may be opened: the folder, and the user layer when it is read. */
function sourceRoots(root: vscode.WorkspaceFolder): SourceRoots {
  return {
    workspace: root.uri.fsPath,
    home: (config().get<boolean>("userLayer") ?? false) ? homedir() : undefined,
    moved: movedUserLayer(process.env, root.uri.fsPath),
  };
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Daedalyze");
  const diagnostics = vscode.languages.createDiagnosticCollection("daedalyze");
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  status.name = "Daedalyze import";
  status.command = "daedalyze.open";
  context.subscriptions.push(output, diagnostics, status);

  const server = new ServerClient({
    log: (text) => output.append(text),
    async launch() {
      const root = folder();
      if (!root) return { error: "Open a folder to analyse its harness." };
      if (root.uri.scheme !== "file") {
        return { error: "Daedalyze analyses folders on disk only." };
      }
      const configured = (config().get<string>("nodePath") ?? "").trim();
      const command = configured || "node";
      const check = await probeNode(command, configured !== "");
      if (!check.ok) return { error: check.message, node: true };
      output.appendLine(`Node.js v${check.version}`);
      return {
        command,
        args: serveArgs(
          context.asAbsolutePath("dist/daedalyze.mjs"),
          root.uri.fsPath,
          config().get<boolean>("userLayer") ?? false,
        ),
        cwd: root.uri.fsPath,
      };
    },
  });
  client = server;

  // ---------- requests, with the import status ----------

  let importing = 0;
  const showImport = (text?: string) => {
    if (importing === 0) {
      status.hide();
      return;
    }
    status.text = `$(sync~spin) ${text ?? "Importing sessions"}`;
    status.tooltip = "Daedalyze is importing sessions";
    status.show();
  };

  const send: SendRequest = async (method, params, token) => {
    if (method !== "trace/import") {
      const result = await server.request(method, params, token);
      // A step of the walkthrough is done.
      if (method === "edit/apply") setContext("fixed", true);
      return result;
    }
    importing++;
    showImport();
    try {
      return await server.request(method, params, token);
    } finally {
      importing--;
      showImport();
    }
  };

  const log = (what: string) => (error: unknown) =>
    output.appendLine(`${what}: ${errorPayload(error).message}`);

  // ---------- opening files ----------

  async function openLocation(location: FileLocation, column?: vscode.ViewColumn): Promise<void> {
    const root = folder();
    const file = typeof location?.file === "string" ? location.file : "";
    const target = root ? await resolveSourceReal(sourceRoots(root), file) : undefined;
    if (!target) {
      void vscode.window.showWarningMessage(
        `Daedalyze did not open "${file}": it is not a file inside the workspace folder${
          file.startsWith("~")
            ? " or the user layer (~/.claude, ~/.codex, ~/.copilot, ~/.cursor, ~/.agents)"
            : ""
        }.`,
      );
      return;
    }
    const uri = vscode.Uri.file(target);
    const stat = await vscode.workspace.fs.stat(uri);
    if (stat.type & vscode.FileType.Directory) {
      await vscode.commands.executeCommand("revealInExplorer", uri);
      return;
    }
    const position = new vscode.Position(safeLine(location.line) - 1, 0);
    await vscode.window.showTextDocument(uri, {
      selection: new vscode.Range(position, position),
      preview: true,
      ...(column !== undefined ? { viewColumn: column } : {}),
    });
  }

  const panelHost = {
    send,
    open: (location: FileLocation, column: vscode.ViewColumn) =>
      void openLocation(location, column).catch(log("Cannot open file")),
  };

  // ---------- Problems ----------

  let problemsRun = 0;
  async function refreshProblems(): Promise<void> {
    const run = ++problemsRun;
    const root = folder();
    if (!root || !(config().get<boolean>("problems") ?? true)) {
      diagnostics.clear();
      return;
    }
    const result = (await send("findings/list", undefined)) as FindingsResult | undefined;
    if (run !== problemsRun || !result) return;
    diagnostics.clear();
    const roots = sourceRoots(root);
    for (const [file, specs] of groupFindings(result.findings)) {
      const target = resolveSource(roots, file);
      if (!target) continue;
      diagnostics.set(
        vscode.Uri.file(target),
        specs.map((spec) => {
          const diagnostic = new vscode.Diagnostic(
            new vscode.Range(spec.line, 0, spec.line, Number.MAX_SAFE_INTEGER),
            spec.message,
            SEVERITY[spec.severity],
          );
          diagnostic.source = spec.source;
          diagnostic.code = spec.code;
          return diagnostic;
        }),
      );
    }
  }

  // ---------- Components view ----------

  const components = new ComponentsProvider(() => send("workspace/ir", undefined));
  const view = vscode.window.createTreeView("daedalyze.components", {
    treeDataProvider: components,
    showCollapseAll: true,
  });
  components.view = view;
  context.subscriptions.push(view, components);

  const refreshAll = () => {
    void components.refresh();
    void refreshProblems().catch(log("Cannot list findings"));
  };

  // ---------- server events ----------

  context.subscriptions.push(
    new vscode.Disposable(
      server.onNotification((method, params) => {
        HarnessPanel.notify(method, params);
        if (method === "workspace/changed") refreshAll();
        if (method === "trace/progress" && importing > 0) {
          const progress = params as ImportProgressNotification;
          showImport(`Importing ${progress.vendor} ${progress.done}/${progress.total}`);
        }
      }),
    ),
  );

  let lastFailure: string | undefined;
  context.subscriptions.push(
    new vscode.Disposable(
      server.onState((state, restarted) => {
        switch (state.status) {
          case "starting":
            view.message = "Starting the analysis server…";
            return;
          case "running":
            lastFailure = undefined;
            view.message = undefined;
            setContext("noNode", false);
            setContext("ready", true);
            refreshAll();
            // The UI drops what it cached from the previous process.
            if (restarted) HarnessPanel.notify("workspace/changed", { reason: "reload" });
            void importOnOpening();
            return;
          case "failed":
            // What the last server reported may be fixed already: show nothing stale.
            problemsRun++;
            diagnostics.clear();
            // Without Node.js the view says what to do, with buttons (viewsWelcome).
            setContext("noNode", state.cause === "node");
            components.clear(state.cause === "node" ? undefined : state.message);
            if (state.message !== lastFailure) {
              lastFailure = state.message;
              void showFailure(state.message, state.cause);
            }
            return;
          case "stopped":
            return;
        }
      }),
    ),
  );

  async function showFailure(message: string, cause: FailureCause): Promise<void> {
    // Settings and a Node.js download help only when Node.js is the problem.
    const actions =
      cause === "node"
        ? ["Open Settings", "Get Node.js", "Show Output"]
        : cause === "launch"
          ? ["Show Output"]
          : ["Show Output", "Reload"];
    const choice = await vscode.window.showErrorMessage(message, ...actions);
    if (choice === "Open Settings") {
      await vscode.commands.executeCommand("workbench.action.openSettings", `${SECTION}.nodePath`);
    } else if (choice === "Get Node.js") {
      await vscode.env.openExternal(vscode.Uri.parse("https://nodejs.org/en/download"));
    } else if (choice === "Show Output") {
      output.show();
    } else if (choice === "Reload") {
      await server.restart();
    }
  }

  // ---------- harness file watcher ----------

  const reload = debounce(() => {
    const state = server.current;
    if (state.status === "running") {
      void send("workspace/reload", undefined).catch(log("Reload failed"));
    } else if (
      server.restartPending ||
      (state.status === "failed" && (state.cause === "exit" || state.cause === "crash"))
    ) {
      // The server stopped on a broken file (config.yaml): the change may have fixed it.
      // A missing Node.js is not fixed by editing the harness.
      void server.restart();
    }
  }, 500);
  context.subscriptions.push({ dispose: () => reload.cancel() });

  let watcher: vscode.FileSystemWatcher | undefined;
  const watch = () => {
    watcher?.dispose();
    watcher = undefined;
    const root = folder();
    if (!root) return;
    watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, HARNESS_GLOB),
    );
    const changed = (uri: vscode.Uri) => {
      if (isHarnessFile(vscode.workspace.asRelativePath(uri, false))) reload();
    };
    watcher.onDidCreate(changed);
    watcher.onDidChange(changed);
    watcher.onDidDelete(changed);
  };
  watch();
  context.subscriptions.push({ dispose: () => watcher?.dispose() });

  // ---------- commands ----------

  const showPanel = (focus?: Parameters<typeof HarnessPanel.show>[2]) =>
    HarnessPanel.show(context.extensionUri, panelHost, focus);

  async function importLogs(): Promise<void> {
    const source = new CancellationTokenSource();
    try {
      const result = (await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Daedalyze: importing sessions",
          cancellable: true,
        },
        async (progress, token) => {
          const cancel = token.onCancellationRequested(() => source.cancel());
          const off = server.onNotification((method, params) => {
            if (method !== "trace/progress") return;
            const { vendor, done, total } = params as ImportProgressNotification;
            progress.report({ message: `${vendor} ${done}/${total}` });
          });
          try {
            return await send("trace/import", undefined, source.token);
          } finally {
            off();
            cancel.dispose();
          }
        },
      )) as ImportResultMessage;
      for (const failure of result.failed) {
        output.appendLine(`Import of ${failure.session} failed: ${failure.error}`);
      }
      const parts = [`${result.imported} imported`, `${result.unchanged} unchanged`];
      if (result.failed.length > 0) parts.push(`${result.failed.length} failed (see the output)`);
      const always = "Import New Ones on Opening";
      const choice = await vscode.window.showInformationMessage(
        `Daedalyze: sessions ${parts.join(", ")}.`,
        ...["Open Sessions", ...(autoImport() ? [] : [always])],
      );
      if (choice === always) await setAutoImport(true);
      else if (choice) showPanel({ type: "focus", route: "sessions" });
    } catch (error) {
      const { code, message } = errorPayload(error);
      if (code === CANCELLED) return;
      void vscode.window.showErrorMessage(
        code === BUSY
          ? "Daedalyze: an import is already running."
          : `Daedalyze: import failed: ${message}`,
      );
    } finally {
      source.dispose();
    }
  }

  /**
   * Whether new sessions are imported when this folder opens. Not a setting: the repository
   * could bring one along in `.vscode/settings.json`, and the consent is the user's.
   */
  const autoImportKey = () => `autoImport:${folder()?.uri.toString() ?? ""}`;
  const autoImport = () => context.workspaceState.get<boolean>(autoImportKey()) ?? false;
  const showAutoImport = () => setContext("autoImport", autoImport());
  async function setAutoImport(on: boolean): Promise<void> {
    await context.workspaceState.update(autoImportKey(), on || undefined);
    showAutoImport();
  }

  /** The folder whose opening was dealt with: a restart of the server is none. */
  let opened: string | undefined;
  async function importOnOpening(): Promise<void> {
    const root = folder()?.uri.toString();
    if (root === opened) return;
    opened = root;
    if (!autoImport()) return;
    try {
      const { imported, failed } = (await send("trace/import", undefined)) as ImportResultMessage;
      for (const failure of failed) {
        output.appendLine(`Import of ${failure.session} failed: ${failure.error}`);
      }
      if (imported === 0) return;
      const text = `Daedalyze: imported ${imported} ${imported === 1 ? "session" : "sessions"}`;
      vscode.window.setStatusBarMessage(text, 8000);
    } catch (error) {
      const { code, message } = errorPayload(error);
      if (code === CANCELLED || code === BUSY || code === UNAVAILABLE) return;
      void vscode.window.showErrorMessage(`Daedalyze: import failed: ${message}`);
    }
  }
  showAutoImport();

  context.subscriptions.push(
    vscode.commands.registerCommand("daedalyze.open", () => {
      showPanel();
    }),
    vscode.commands.registerCommand("daedalyze.import", () => importLogs()),
    vscode.commands.registerCommand("daedalyze.autoImportOn", () => setAutoImport(true)),
    vscode.commands.registerCommand("daedalyze.autoImportOff", () => setAutoImport(false)),
    vscode.commands.registerCommand("daedalyze.gettingStarted", () =>
      vscode.commands.executeCommand(
        "workbench.action.openWalkthrough",
        `${context.extension.id}#start`,
        false,
      ),
    ),
    vscode.commands.registerCommand("daedalyze.reload", async () => {
      if (server.current.status === "failed" || server.current.status === "stopped") {
        await server.restart();
        return;
      }
      await send("workspace/reload", undefined).catch(
        (error: unknown) =>
          void vscode.window.showErrorMessage(
            `Daedalyze: reload failed: ${errorPayload(error).message}`,
          ),
      );
    }),
    // The id keeps its old name (keybindings may use it); it opens the component's page.
    vscode.commands.registerCommand("daedalyze.showInGraph", (item?: ComponentItem) => {
      if (item?.type === "component") showPanel({ type: "focus", nodeId: item.id });
      else showPanel({ type: "focus", route: "structure" });
    }),
    vscode.commands.registerCommand("daedalyze.openSource", (location?: FileLocation) => {
      if (location) return openLocation(location);
    }),
  );

  // ---------- settings and folders ----------

  let serverRoot = folder()?.uri.toString();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (
        event.affectsConfiguration(`${SECTION}.nodePath`) ||
        event.affectsConfiguration(`${SECTION}.userLayer`)
      ) {
        void server.restart();
      } else if (event.affectsConfiguration(`${SECTION}.problems`)) {
        void refreshProblems().catch(log("Cannot list findings"));
      } else if (event.affectsConfiguration(`${SECTION}.theme`)) {
        HarnessPanel.updateTheme(true);
      }
    }),
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      const root = folder()?.uri.toString();
      if (root === serverRoot) return;
      serverRoot = root;
      showAutoImport();
      diagnostics.clear();
      watch();
      void server.restart();
    }),
  );
  if (folder()) void server.start();
}

export async function deactivate(): Promise<void> {
  HarnessPanel.disposeCurrent();
  const running = client;
  client = undefined;
  await running?.stop();
}
