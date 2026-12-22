/** Small parts the Context screen and the item page share. */
import type { ComponentResult, Finding } from "@daedalyze/server/protocol";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useRpc } from "../../api.ts";
import { Button, Icon, kindStyle } from "../../ui/index.ts";
import { useLoadout } from "./state.ts";

/** A node of the IR, as the protocol gives it. */
export type IRNode = ComponentResult["node"];

/** IR nodes of `workspace/ir` by id (cached; the same call the shell makes). */
export function useNodes(): ReadonlyMap<string, IRNode> {
  const ir = useRpc("workspace/ir");
  return useMemo(() => new Map((ir.data?.nodes ?? []).map((n) => [n.id, n])), [ir.data]);
}

/** Findings of `findings/list` by node id. */
export function useFindingsByNode(): ReadonlyMap<string, Finding[]> {
  const list = useRpc("findings/list");
  return useMemo(() => {
    const by = new Map<string, Finding[]>();
    for (const f of list.data?.findings ?? []) {
      if (!f.nodeId) continue;
      const group = by.get(f.nodeId);
      if (group) group.push(f);
      else by.set(f.nodeId, [f]);
    }
    return by;
  }, [list.data]);
}

/**
 * The one what-if control: a labelled "Loaded / Off" switch. `name` names the
 * item for screen readers; `disabled` when there is nothing to save (size
 * unknown). It never changes a file.
 */
export function KeepSwitch({
  nodeId,
  name,
  disabled,
}: {
  nodeId: string;
  name: string;
  disabled?: boolean;
}) {
  const off = useLoadout((s) => s.off.has(nodeId));
  const toggle = useLoadout((s) => s.toggleOff);
  return (
    <button
      type="button"
      className="ld-keep"
      aria-pressed={!off}
      aria-label={`${name}: ${off ? "off in the what-if, press to load it again" : "loaded, press to switch it off in the what-if"}`}
      disabled={disabled}
      title={disabled ? "Size unknown: no saving to show" : undefined}
      onClick={() => toggle(nodeId)}
    >
      <i aria-hidden="true" />
      {off ? "Off" : "Loaded"}
    </button>
  );
}

/**
 * A small card of the shelves (not loaded at start, hooks, ghosts): an icon
 * in the kind colour, a name, a line under it and a figure at the right.
 * `tone`: `dead` (red hatch) or `ghost` (grey, italic name).
 */
export function MiniCard({
  kind,
  name,
  sub,
  right,
  tone,
  onClick,
  title,
  label,
}: {
  kind: string;
  name: string;
  sub: ReactNode;
  right?: ReactNode;
  tone?: "dead" | "ghost";
  onClick?: () => void;
  title?: string;
  label?: string;
}) {
  const body = (
    <>
      <Icon name={tone === "ghost" ? "ghost" : kind} size={18} />
      <b>
        <Wrap text={name} />
      </b>
      <span className="ld-mini-r dz-num">{right}</span>
      <span className="ld-mini-s">{sub}</span>
    </>
  );
  const props = {
    className: "dz-blade ld-mini",
    "data-cut": "sm",
    "data-tone": tone,
    style: kindStyle(kind),
    title,
  };
  return onClick ? (
    <button type="button" onClick={onClick} aria-label={label} {...props}>
      {body}
    </button>
  ) : (
    <div {...props}>{body}</div>
  );
}

/** Copies a text and says so for 1.5 s; hidden where there is no clipboard. */
export function CopyButton({ text, what }: { text: string; what: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard) return null;
  return (
    <>
      <Button
        kind="secondary"
        size="sm"
        title={`Copy the ${what}`}
        onClick={() =>
          void clipboard.writeText(text).then(
            () => setCopied(true),
            () => {},
          )
        }
      >
        {copied ? "Copied" : "Copy"}
      </Button>
      <span role="status" className="sr-only">
        {copied ? `Copied the ${what}` : ""}
      </span>
    </>
  );
}

/** A name or path that may wrap after each `/` (and nowhere inside a word). */
export function Wrap({ text }: { text: string }) {
  const parts = text.split(/(?<=\/)/);
  return (
    <>
      {parts.map((p, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed text, never reordered
        <span key={i}>
          {p}
          {i < parts.length - 1 && <wbr />}
        </span>
      ))}
    </>
  );
}
