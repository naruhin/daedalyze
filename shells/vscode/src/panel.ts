import type { FileLocation, WebviewMessage } from "@daedalyze/ui/src/transport.ts";
import * as vscode from "vscode";
import { makeNonce, messageHtml, resolveTheme, type UiTheme, webviewHtml } from "./html.ts";
import { Relay, type SendRequest } from "./relay.ts";

type Focus = Extract<WebviewMessage, { type: "focus" }>;

/** The UI theme from `daedalyze.theme`. */
export function currentTheme(): UiTheme {
  const setting = vscode.workspace.getConfiguration("daedalyze").inspect<string>("theme");
  return resolveTheme(
    setting?.workspaceFolderValue ?? setting?.workspaceValue ?? setting?.globalValue,
  );
}

export interface PanelHost {
  send: SendRequest;
  open(location: FileLocation, column: vscode.ViewColumn): void;
}

/** The webview panel with the UI bundle. One at a time. */
export class HarnessPanel {
  private static current?: HarnessPanel;

  private readonly relay: Relay;
  private ready = false;
  /** Set once the panel is closed: a late `load` must not touch the webview. */
  private disposed = false;
  private queued?: Focus;
  /** The theme the page shows: written into its HTML, then sent on changes. */
  private theme: UiTheme = currentTheme();
  private loadedTheme?: UiTheme;
  private readonly disposables: vscode.Disposable[] = [];

  /** Shows the panel (creating it if needed) and, if given, focuses an item in the UI. */
  static show(extensionUri: vscode.Uri, host: PanelHost, focus?: Focus): HarnessPanel {
    const existing = HarnessPanel.current;
    if (existing) {
      existing.panel.reveal(existing.panel.viewColumn);
      if (focus) existing.focus(focus);
      return existing;
    }
    const panel = new HarnessPanel(extensionUri, host);
    HarnessPanel.current = panel;
    if (focus) panel.focus(focus);
    return panel;
  }

  /** Forwards a server notification to the open panel, if any. */
  static notify(method: string, params: unknown): void {
    HarnessPanel.current?.relay.notify(method, params);
  }

  /**
   * Sends the theme to the open panel; the UI switches without a reload.
   * `setting`: the user changed `daedalyze.theme`, which also replaces a
   * choice made in the panel header. Otherwise only a change is sent.
   */
  static updateTheme(setting = false): void {
    HarnessPanel.current?.setTheme(currentTheme(), setting);
  }

  static disposeCurrent(): void {
    HarnessPanel.current?.panel.dispose();
  }

  private readonly panel: vscode.WebviewPanel;

  private constructor(extensionUri: vscode.Uri, host: PanelHost) {
    const root = vscode.Uri.joinPath(extensionUri, "media", "ui");
    this.panel = vscode.window.createWebviewPanel(
      "daedalyze",
      "Daedalyze",
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        // The theme switch links to its setting; no other command can be run from the page.
        enableCommandUris: ["workbench.action.openSettings"],
        retainContextWhenHidden: true,
        localResourceRoots: [root],
      },
    );
    this.panel.iconPath = {
      light: vscode.Uri.joinPath(extensionUri, "media", "icon-light.svg"),
      dark: vscode.Uri.joinPath(extensionUri, "media", "icon-dark.svg"),
    };
    this.relay = new Relay({
      send: host.send,
      post: (message) => void this.panel.webview.postMessage(message),
      open: (location) => {
        // Beside the panel, so the UI stays visible.
        host.open(location, vscode.ViewColumn.Beside);
      },
      notice: ({ text, session }) => {
        void vscode.window.showInformationMessage(text, "Show Session").then((choice) => {
          if (choice)
            HarnessPanel.show(extensionUri, host, { type: "focus", route: "live", session });
        });
      },
      ready: () => {
        this.ready = true;
        // The setting may have changed while the page loaded.
        if (this.theme !== this.loadedTheme) {
          void this.panel.webview.postMessage({ type: "theme", theme: this.theme });
        }
        if (this.queued) {
          void this.panel.webview.postMessage(this.queued);
          this.queued = undefined;
        }
      },
    });
    this.disposables.push(
      this.panel.webview.onDidReceiveMessage((data: unknown) => this.relay.handle(data)),
      this.panel.onDidDispose(() => this.dispose()),
    );
    this.load(root).catch(() => {
      // The panel went away in between; nothing to show.
    });
  }

  private setTheme(theme: UiTheme, force: boolean): void {
    if (theme === this.theme && !force) return;
    this.theme = theme;
    // Before `ready` the page may not listen yet; `ready` sends it then.
    if (this.ready) void this.panel.webview.postMessage({ type: "theme", theme });
  }

  focus(focus: Focus): void {
    if (this.ready) void this.panel.webview.postMessage(focus);
    else this.queued = focus;
  }

  private async load(root: vscode.Uri): Promise<void> {
    let html: string | undefined;
    try {
      html = new TextDecoder().decode(
        await vscode.workspace.fs.readFile(vscode.Uri.joinPath(root, "index.html")),
      );
    } catch {
      html = undefined;
    }
    // Closed while the file was read: setting `html` now would throw "Webview is disposed".
    if (this.disposed) return;
    const webview = this.panel.webview;
    if (html === undefined) {
      webview.html = messageHtml(
        webview.cspSource,
        "The Daedalyze UI is missing",
        "This build of the extension has no media/ui/index.html. Build it with `pnpm build` in the repository of Daedalyze.",
      );
      return;
    }
    this.loadedTheme = this.theme;
    webview.html = webviewHtml(html, {
      cspSource: webview.cspSource,
      nonce: makeNonce(),
      theme: this.theme,
      asset: (path) =>
        webview.asWebviewUri(vscode.Uri.joinPath(root, ...path.split("/"))).toString(),
    });
  }

  private dispose(): void {
    this.disposed = true;
    if (HarnessPanel.current === this) HarnessPanel.current = undefined;
    this.relay.dispose();
    for (const disposable of this.disposables) disposable.dispose();
    this.disposables.length = 0;
  }
}
