/**
 * The user layer (`~/.claude`, `~/.codex`): whether the numbers on screen count
 * it, and the way to change that. It is read only once the user asks for it.
 * An IDE keeps the choice in its settings; in the browser it holds until
 * `dz ui` stops.
 */
import { useMutation } from "@tanstack/react-query";
import { RELOAD_KEY, useRpc, useTransport } from "../api.ts";
import { Button } from "../components.tsx";

/** `command:` link of a setting of the extension; the panel allows only this command (shells/vscode). */
export const settingUri = (name: string): string =>
  `command:workbench.action.openSettings?${encodeURIComponent(JSON.stringify([name]))}`;

const USER_LAYER_SETTING = settingUri("daedalyze.userLayer");

/** Whether the user layer is read; `undefined` until the server has said. */
export function useUserLayer(): boolean | undefined {
  return useRpc("initialize").data?.layers.includes("user");
}

/** Reads the user layer from now on, or no longer (browser). Shown like a reload, which it is. */
export function useSetUserLayer() {
  const transport = useTransport();
  return useMutation({
    mutationKey: RELOAD_KEY,
    mutationFn: (user: boolean) => transport.request("workspace/layers", { user }),
  });
}

/** The action that counts the user layer in, in the way of the shell. */
export function CountUserLayer({
  describedBy,
  quiet = false,
}: {
  describedBy?: string;
  /** Next to a sentence, not as an action of its own. */
  quiet?: boolean;
}) {
  const transport = useTransport();
  const set = useSetUserLayer();
  const label = "Count personal settings";
  if (transport.host === "vscode") {
    return (
      <a className="dz-link" href={USER_LAYER_SETTING} aria-describedby={describedBy}>
        {label}…
      </a>
    );
  }
  const { openSettings } = transport;
  return (
    <Button
      kind={quiet ? "text" : "secondary"}
      size="sm"
      aria-describedby={describedBy}
      disabled={set.isPending}
      onClick={() => (openSettings ? openSettings() : set.mutate(true))}
    >
      {openSettings ? `${label}…` : label}
    </Button>
  );
}

/** Under the number of one vendor: what counts for it but is in no file. */
export function NotInFilesNote({ vendor }: { vendor: string }) {
  const text = useRpc("initialize").data?.vendors.find((v) => v.vendors.includes(vendor));
  return text?.notInFiles ? <p className="dz-layernote">{text.notInFiles}</p> : null;
}

/** Under a number of the project alone: what it leaves out. Nothing once the user layer is read. */
export function UserLayerNote() {
  const read = useUserLayer();
  if (read !== false) return null;
  return (
    <p className="dz-layernote">
      <span id="dz-layernote">
        This repository only: your personal settings (<code>~/.claude</code>, <code>~/.codex</code>)
        load too, but are not counted here.
      </span>{" "}
      <CountUserLayer describedBy="dz-layernote" quiet />
    </p>
  );
}
