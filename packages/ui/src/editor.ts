/**
 * Opening files from the browser. The page follows a link of the editor
 * (`vscode://file/…`); the browser asks and the system hands it over. The
 * server is not involved: it reads the repository and starts no programs.
 */
import type { FileLocation } from "./transport.ts";

/** `none`: files are not opened, their path is copied. */
export const EDITORS = ["none", "vscode", "cursor", "windsurf", "zed", "idea"] as const;
export type EditorName = (typeof EDITORS)[number];

export const EDITOR_LABELS: Record<EditorName, string> = {
  none: "Copy the path",
  vscode: "VS Code",
  cursor: "Cursor",
  windsurf: "Windsurf",
  zed: "Zed",
  idea: "JetBrains IDE",
};

/** localStorage key of the choice. */
export const EDITOR_KEY = "daedalyze.editor";

export const isEditor = (value: unknown): value is EditorName =>
  (EDITORS as readonly unknown[]).includes(value);

export function storedEditor(): EditorName {
  try {
    const value = globalThis.localStorage?.getItem(EDITOR_KEY);
    return isEditor(value) ? value : "none";
  } catch {
    return "none";
  }
}

export function saveEditor(editor: EditorName): void {
  try {
    globalThis.localStorage?.setItem(EDITOR_KEY, editor);
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}

/** The file on disk, `/`-separated; only for files inside the repository. */
function diskPath(root: string, file: string): string | undefined {
  // `~/…` and `managed:…` are outside the repository, and the page does not know where.
  if (!root || !file || /^([~/\\]|[a-z]+:)/i.test(file)) return undefined;
  const parts = file.split(/[\\/]/);
  if (parts.includes("..")) return undefined;
  // A backslash separates only on Windows; elsewhere it may be part of a name.
  const base = /^([a-z]:|\\\\)/i.test(root) ? root.replaceAll("\\", "/") : root;
  return `${base.replace(/\/+$/, "")}/${parts.join("/")}`;
}

/** The link that opens a place in the editor; `undefined` when there is none for it. */
export function editorUrl(
  editor: EditorName,
  root: string,
  location: FileLocation,
): string | undefined {
  const path = editor === "none" ? undefined : diskPath(root, location.file);
  if (!path) return undefined;
  if (editor === "idea") {
    const line = location.line ? `&line=${location.line}` : "";
    return `idea://open?file=${encodeURIComponent(path)}${line}`;
  }
  const encoded = path
    .split("/")
    .map((part, i) => (i === 0 && /^[a-z]:$/i.test(part) ? part : encodeURIComponent(part)))
    .join("/");
  const line = location.line ? `:${location.line}` : "";
  return `${editor}://file${encoded.startsWith("/") ? "" : "/"}${encoded}${line}`;
}

/** Follows a link of another program; the page stays. */
export function followLink(url: string): void {
  const link = document.createElement("a");
  link.href = url;
  link.click();
}
