import { ToggleGroup } from "radix-ui";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { useOpener, useReload } from "./api.ts";
import { formatLocation, formatTokens } from "./format.ts";
import { useUi } from "./store.ts";
import { type FileLocation, RpcError } from "./transport.ts";

/**
 * Shared building blocks of the screens. Colours only through theme classes
 * (`bg-panel`, `text-fg-2`, `border-control-border`, ...) and `--dz-*`
 * variables; the look of both themes is in theme.css.
 */

/** Levels of findings and states; each has a hue, a glyph and a word. */
export type LevelName = "error" | "warn" | "info" | "ok";

/** Class of text inputs, search fields and selects: control border, accent edge on focus. */
export const FIELD =
  "dz-field dz-motion min-w-0 rounded-sm bg-input px-2 py-0.5 text-fg placeholder:text-muted disabled:opacity-45";

export function Loading({ what }: { what?: string }) {
  return (
    <div role="status" className="p-4 text-muted">
      Loading{what ? ` ${what}` : ""}…
    </div>
  );
}

/** Errors whose hint carries its own recovery action (Reload): no separate Retry then. */
const hintHasAction = (error: Error): boolean => error instanceof RpcError && error.code === -32002;

/** What to do about an error, by its JSON-RPC code (`ErrorCodes` of the protocol). */
function ErrorHint({ error, retry }: { error: Error; retry?: () => void }) {
  const reload = useReload();
  if (!(error instanceof RpcError)) return null;
  if (error.code === -32001) {
    return (
      <div className="mt-1 text-fg-2">
        The config could not be read. Check{" "}
        <SourceLink location={{ file: ".daedalyze/config.yaml" }} />.
      </div>
    );
  }
  if (error.code === -32002) {
    return (
      <div className="mt-1 flex flex-wrap items-center gap-2 text-fg-2">
        It may have been removed. Reload to refresh.
        <Button
          kind="secondary"
          size="sm"
          disabled={reload.isPending}
          // A reload refetches everything on `workspace/changed`; ask again too, in case none comes.
          onClick={() => reload.mutate(undefined, { onSuccess: () => retry?.() })}
        >
          Reload
        </Button>
      </div>
    );
  }
  if (error.code === -32099) {
    return (
      <div className="mt-1 text-fg-2">
        The analysis server is not reachable. It reconnects by itself; Retry asks again.
      </div>
    );
  }
  return null;
}

/** A failed request: the message, what to do about it, and one recovery action (Retry or the hint's). */
export function ErrorView({ error, retry }: { error: Error; retry?: () => void }) {
  return (
    <div role="alert" className="m-4 rounded-sm border border-error bg-panel p-3">
      <div className="flex items-baseline gap-2 text-error">
        <span className="dz-glyph" data-level="error" aria-hidden="true" />
        <span>{error.message}</span>
      </div>
      <ErrorHint error={error} retry={retry} />
      {retry && !hintHasAction(error) && (
        <Button kind="secondary" className="mt-2" onClick={retry}>
          Retry
        </Button>
      )}
    </div>
  );
}

/**
 * An empty state says what to do next: a title, a hint and usually one
 * primary action. (The same look as `EmptyState` of ui/, for older screens.)
 */
export function Empty({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="dz-blade dz-empty m-4">
      <div className="dz-empty-t">{title}</div>
      {hint && <div className="dz-empty-h">{hint}</div>}
      {action && <div className="dz-empty-a">{action}</div>}
    </div>
  );
}

/**
 * A button in the Loadout style: display caps, a cut top-right corner. Kinds:
 * `primary` (the one main action of a screen: crimson fill), `secondary`
 * (everything else; with `pressed` it is a toggle, `aria-pressed`), `text`
 * (an action that reads as a link). `size="sm"` (26 px) for toolbars and rows.
 */
export function Button({
  children,
  onClick,
  disabled,
  kind = "primary",
  size = "md",
  pressed,
  className = "",
  title,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
  "aria-keyshortcuts": keyShortcuts,
}: {
  children: ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  kind?: "primary" | "secondary" | "text";
  size?: "md" | "sm";
  pressed?: boolean;
  className?: string;
  title?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  "aria-keyshortcuts"?: string;
}) {
  const look =
    kind === "text"
      ? "dz-link dz-textbtn"
      : `dz-btn dz-motion ${kind === "primary" ? "dz-primary" : "dz-secondary"}`;
  return (
    <button
      type="button"
      title={title}
      aria-label={ariaLabel}
      aria-describedby={describedBy}
      aria-keyshortcuts={keyShortcuts}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      data-kind={kind}
      data-size={size === "sm" ? "sm" : undefined}
      className={`${look} ${className}`}
    >
      {children}
    </button>
  );
}

/**
 * A titled block of a screen. The title is an `h2`. `flush` drops the body padding
 * for a table or list that should touch the edges.
 */
export function Card({
  title,
  actions,
  children,
  className = "",
  flush = false,
  id,
}: {
  title: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
  id?: string;
}) {
  return (
    <section id={id} className={`dz-card rounded-sm border border-border bg-panel ${className}`}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <h2 className="dz-title m-0 text-sm font-semibold">{title}</h2>
        {actions}
      </header>
      <div className={flush ? "" : "p-3"}>{children}</div>
    </section>
  );
}

/**
 * The heading of a part inside a card or panel: an `h3` micro label, an
 * optional count and origin, a hairline to the right edge, then `actions`.
 */
export function SectionHeader({
  title,
  count,
  origin,
  actions,
  className = "",
}: {
  title: ReactNode;
  count?: number;
  origin?: OriginKind;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex min-w-0 items-center gap-2 ${className}`}>
      <h3 className="dz-micro m-0 text-xs font-semibold text-muted">{title}</h3>
      {count !== undefined && <Badge>{count}</Badge>}
      {origin && <Origin origin={origin} />}
      <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-border" />
      {actions}
    </div>
  );
}

/**
 * A number with its label, for summary rows (Overview health, session totals).
 * `tone` colours the left edge: `accent` for the one tile that matters most,
 * a level when the number is a problem (put the level glyph in `label` or
 * `sub` too, never colour alone). `onClick` makes the whole tile a button.
 * `origin` is required: every number shows where it comes from.
 */
export function StatTile({
  label,
  value,
  sub,
  origin,
  tone,
  onClick,
  title,
  className = "",
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  origin: OriginKind;
  tone?: LevelName | "accent";
  onClick?: () => void;
  title?: string;
  className?: string;
}) {
  const body = (
    <>
      <span className="flex items-center gap-2">
        <span className="dz-micro truncate text-xs text-muted">{label}</span>
        <Origin origin={origin} />
      </span>
      <span className="dz-stat-value">{value}</span>
      {sub && <span className="truncate text-xs text-fg-2">{sub}</span>}
    </>
  );
  const props = { "data-tone": tone, title, className: `dz-stat dz-motion ${className}` };
  return onClick ? (
    <button type="button" onClick={onClick} {...props}>
      {body}
    </button>
  ) : (
    <div {...props}>{body}</div>
  );
}

/** A hairline between blocks. */
export function NeonDivider({ className = "" }: { className?: string }) {
  return <div role="presentation" className={`dz-divider ${className}`} />;
}

/** A small count or tag: `2 uses`, `3`. Neutral; use `Level` for problems. */
export function Badge({
  children,
  title,
  className = "",
}: {
  children: ReactNode;
  title?: string;
  className?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex items-center rounded-sm bg-badge px-1.5 text-xs leading-4 text-badge-fg tabular-nums ${className}`}
    >
      {children}
    </span>
  );
}

/**
 * A segmented switch of one value (Graph / Table, Time / Call #): Radix
 * ToggleGroup, so arrows move between items and the choice is a radio.
 */
export function Segmented<T extends string>({
  label,
  describedBy,
  value,
  options,
  onChange,
  size = "md",
  className = "",
}: {
  /** Accessible name of the group. */
  label: string;
  /** Id of an element that explains the choice (for keyboard and touch users, who see no title). */
  describedBy?: string;
  value: T;
  options: readonly { value: T; label: ReactNode; title?: string }[];
  onChange(value: T): void;
  size?: "md" | "sm";
  className?: string;
}) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(v) => v && onChange(v as T)}
      aria-label={label}
      aria-describedby={describedBy}
      data-size={size === "sm" ? "sm" : undefined}
      className={`dz-seg ${className}`}
    >
      {options.map((o) => (
        <ToggleGroup.Item key={o.value} value={o.value} title={o.title} className="dz-motion">
          {o.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}

/** Copies a path where no editor can open it (the browser): the path stays usable. */
function CopyPath({ text, path }: { text: string; path: string }) {
  const [copied, setCopied] = useState(false);
  const editor = useUi((s) => s.editor);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard) return <span className="font-mono text-muted">{text}</span>;
  return (
    <>
      <button
        type="button"
        className="dz-motion inline-flex cursor-pointer items-baseline gap-1.5 border-0 bg-transparent p-0 text-left font-mono text-fg-2 hover:text-fg"
        title={`Copy ${path} (${editor === "none" ? "to open files, choose an editor in Settings" : "it is outside the repository"})`}
        onClick={() =>
          void clipboard.writeText(path).then(
            () => setCopied(true),
            () => {},
          )
        }
      >
        <span>{text}</span>
        <span className="dz-micro font-sans text-xs text-muted">{copied ? "Copied" : "Copy"}</span>
      </button>
      <span role="status" className="sr-only">
        {copied ? `Copied ${path}` : ""}
      </span>
    </>
  );
}

/**
 * A file and line. Opens it in the editor: the IDE around the panel, or in the
 * browser the one chosen in the settings (underlined, link colour). Without one
 * it copies the path instead.
 */
export function SourceLink({ location, label }: { location: FileLocation; label?: string }) {
  const opener = useOpener();
  const path = formatLocation(location.file, location.line);
  const text = label ?? path;
  if (!location.file) return <span className="font-mono text-muted">{text}</span>;
  const open = opener(location);
  if (!open) return <CopyPath text={text} path={path} />;
  return (
    <button
      type="button"
      className="dz-link dz-file dz-textbtn dz-motion"
      title={`Open ${path}`}
      onClick={open}
    >
      {text}
    </button>
  );
}

const LEVEL_TEXT = {
  error: "text-error",
  warn: "text-warn",
  info: "text-info",
  ok: "text-ok",
} as const;

/** The level of a finding: glyph, word and hue, so it never rests on colour alone. */
export function Level({ level }: { level: LevelName }) {
  return (
    <span className="dz-lvl dz-glyph" data-level={level}>
      {level}
    </span>
  );
}

/**
 * A count of one level, `▲ 6 warn`, for card heads and tab badges. With
 * `onClick` it is a toggle (`pressed`) that filters by the level.
 */
export function LevelCount({
  level,
  count,
  onClick,
  pressed,
  word = true,
}: {
  level: LevelName;
  count: number;
  onClick?: () => void;
  pressed?: boolean;
  /** Show the level word after the number (`6 warn`); the glyph alone otherwise. */
  word?: boolean;
}) {
  const body = (
    <>
      <span className="dz-glyph" data-level={level} aria-hidden="true" />
      <span className="tabular-nums">{count}</span>
      {word ? <span>{level}</span> : <span className="sr-only">{level}</span>}
    </>
  );
  const tone = count > 0 ? LEVEL_TEXT[level] : "text-muted";
  if (!onClick) return <span className={`inline-flex items-baseline gap-1 ${tone}`}>{body}</span>;
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={`dz-secondary dz-motion inline-flex cursor-pointer items-baseline gap-1 rounded-sm border border-transparent bg-transparent px-1.5 hover:bg-hover aria-pressed:border-control-border ${tone}`}
    >
      {body}
    </button>
  );
}

export type OriginKind = "observed" | "computed" | "approximate" | "unknown";

/**
 * Where a number comes from: the spec asks every number to show it. The
 * Loadout tag (`● LOGS`, `◆ CONFIG`, `≈ EST`, `? ASSUMED`); `OriginTag` of
 * ui/ takes the newer names.
 */
export function Origin({ origin }: { origin: OriginKind }) {
  const [tag, text, title] = {
    observed: ["logs", "● logs", "Observed in imported session logs"],
    computed: ["config", "◆ config", "Read from the config files"],
    approximate: ["est", "≈ est", "Estimate: counted locally, not by the provider"],
    unknown: ["unknown", "? assumed", "Not known: an assumption"],
  }[origin];
  return (
    <span className="dz-o" data-origin={tag} title={title}>
      {text}
    </span>
  );
}

export function Tokens({
  count,
  approximate,
}: {
  count: number | null | undefined;
  approximate?: boolean;
}) {
  return (
    <span className="tabular-nums" title={approximate ? "local estimate (o200k_base)" : undefined}>
      {formatTokens(count, approximate)}
    </span>
  );
}

/** A small square in the colour of a node kind, for legends and table cells. */
export function KindSwatch({ kind, className = "" }: { kind: string; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block size-2 shrink-0 rounded-[1px] ${className}`}
      style={{ background: kindColor(kind) }}
    />
  );
}

/** Value of a theme variable, resolved; for canvas charts that cannot use CSS. */
export function cssVar(name: string, fallback = "#888888"): string {
  if (typeof document === "undefined") return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/** The user asked for less motion: charts draw without animation, the graph fits without a pan. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/**
 * Changes when the colours change: the theme switch (`data-theme`), a
 * VS Code theme change (body class, the variables on `<html>`), the OS scheme
 * or contrast. Canvas charts list it as a dependency and redraw.
 */
export function useThemeKey(): number {
  const [key, setKey] = useState(0);
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const bump = () => setKey((k) => k + 1);
    const observer = new MutationObserver(bump);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "class", "style"],
    });
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ["class", "data-vscode-theme-kind"],
    });
    const media = ["(prefers-color-scheme: dark)", "(prefers-contrast: more)"].map((q) =>
      window.matchMedia?.(q),
    );
    for (const m of media) m?.addEventListener("change", bump);
    return () => {
      observer.disconnect();
      for (const m of media) m?.removeEventListener("change", bump);
    };
  }, []);
  return key;
}

export const CHART_COLORS = [
  "--dz-chart-1",
  "--dz-chart-2",
  "--dz-chart-3",
  "--dz-chart-4",
  "--dz-chart-5",
  "--dz-chart-6",
] as const;

/**
 * Colours and switches of a canvas chart, resolved now; call it in the effect
 * that depends on `useThemeKey()`. `animation` is off for reduced motion.
 */
export function chartTheme() {
  return {
    bg: cssVar("--dz-bg"),
    fg: cssVar("--dz-fg"),
    fg2: cssVar("--dz-fg-2"),
    muted: cssVar("--dz-muted"),
    border: cssVar("--dz-border"),
    borderStrong: cssVar("--dz-border-strong"),
    panel: cssVar("--dz-panel"),
    raised: cssVar("--dz-raised"),
    accent: cssVar("--dz-accent"),
    error: cssVar("--dz-error"),
    warn: cssVar("--dz-warn"),
    font: cssVar("--dz-font", "sans-serif"),
    series: CHART_COLORS.map((c) => cssVar(c)),
    animation: !prefersReducedMotion(),
  };
}
export type ChartTheme = ReturnType<typeof chartTheme>;

/**
 * Stable colour variable of a node kind across screens. No kind is the accent
 * red in the Daedalyze theme; in the others they map to the chart colours.
 */
export const KIND_COLOR: Record<string, string> = {
  instruction: "--dz-kind-instruction",
  rule: "--dz-kind-rule",
  skill: "--dz-kind-skill",
  command: "--dz-kind-command",
  agent: "--dz-kind-agent",
  hook: "--dz-kind-hook",
  mcpServer: "--dz-kind-mcpServer",
  document: "--dz-kind-document",
  plugin: "--dz-kind-plugin",
};

/** `var(--dz-kind-…)` for a kind, muted for kinds without a colour (tool, permission). */
export const kindColor = (kind: string): string => `var(${KIND_COLOR[kind] ?? "--dz-muted"})`;
