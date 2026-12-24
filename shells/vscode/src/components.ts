import * as vscode from "vscode";
import { buildTree, KIND_ICONS, type TreeElement, type VendorGroup } from "./tree.ts";

type Load = () => Promise<unknown>;

/** The "Components" view: the IR grouped vendor → kind → node. */
export class ComponentsProvider implements vscode.TreeDataProvider<TreeElement> {
  private readonly changed = new vscode.EventEmitter<TreeElement | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private roots: VendorGroup[] = [];
  private loading?: Promise<void>;
  /** Grows with every `clear`: a load begun before it must not fill the tree again. */
  private cleared = 0;
  /** Shown above the tree: an error, or nothing. */
  message: string | undefined;
  view?: vscode.TreeView<TreeElement>;

  constructor(private readonly load: Load) {}

  /** Reloads `workspace/ir`; concurrent calls share one load. */
  refresh(): Promise<void> {
    const cleared = this.cleared;
    this.loading ??= (async () => {
      try {
        const ir = (await this.load()) as Parameters<typeof buildTree>[0];
        if (cleared !== this.cleared) return;
        this.roots = buildTree(ir);
        this.setMessage(undefined);
      } catch (error) {
        if (cleared !== this.cleared) return;
        this.roots = [];
        this.setMessage(error instanceof Error ? error.message : String(error));
      } finally {
        if (cleared === this.cleared) {
          this.loading = undefined;
          this.changed.fire(undefined);
        }
      }
    })();
    return this.loading;
  }

  /**
   * Empties the tree, showing `message` instead (the server is not running).
   * Without one the view shows its welcome text (`viewsWelcome`), which VS Code
   * hides behind any message.
   */
  clear(message?: string): void {
    this.cleared++;
    this.loading = undefined;
    this.roots = [];
    this.setMessage(message);
    this.changed.fire(undefined);
  }

  private setMessage(message: string | undefined): void {
    this.message = message;
    if (this.view) this.view.message = message;
  }

  getChildren(element?: TreeElement): TreeElement[] {
    if (!element) return this.roots;
    return element.type === "component" ? [] : element.children;
  }

  getTreeItem(element: TreeElement): vscode.TreeItem {
    switch (element.type) {
      case "vendor": {
        const item = new vscode.TreeItem(element.vendor, vscode.TreeItemCollapsibleState.Expanded);
        item.id = `vendor:${element.id}`;
        item.description = `${element.count} component${element.count === 1 ? "" : "s"}`;
        item.contextValue = "vendor";
        item.iconPath = new vscode.ThemeIcon("organization");
        return item;
      }
      case "kind": {
        const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.Collapsed);
        item.id = `kind:${element.id}`;
        item.description = String(element.children.length);
        item.contextValue = "kind";
        item.iconPath = new vscode.ThemeIcon(
          KIND_ICONS[element.kind as keyof typeof KIND_ICONS] ?? "symbol-misc",
        );
        return item;
      }
      case "component": {
        const item = new vscode.TreeItem(element.label, vscode.TreeItemCollapsibleState.None);
        item.id = `node:${element.id}`;
        item.description = element.description;
        item.tooltip = element.tooltip;
        item.contextValue = "component";
        item.iconPath = new vscode.ThemeIcon(
          KIND_ICONS[element.kind as keyof typeof KIND_ICONS] ?? "symbol-misc",
        );
        item.accessibilityInformation = {
          label: `${element.label}, ${element.kind}${element.description ? `, ${element.description}` : ""}`,
        };
        item.command = {
          command: "daedalyze.openSource",
          title: "Open Source File",
          arguments: [element.location],
        };
        return item;
      }
    }
  }

  dispose(): void {
    this.changed.dispose();
  }
}
