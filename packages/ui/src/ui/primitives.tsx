/**
 * Primitives of the Loadout look (the Loadout prototype), used by
 * every screen. Colours come from theme.css only; each primitive also works
 * in the IDE theme (square corners, no glow).
 */
import type { ComponentPropsWithoutRef, CSSProperties, ElementType, ReactNode } from "react";
import { kindColor } from "../components.tsx";
import { kindCode, kindLabel, vendorMono } from "../labels.ts";
import { Icon } from "./icons.tsx";

/** `style` that sets the kind colour `--k` for the dz-* classes that read it. */
export const kindStyle = (kind: string, style: CSSProperties = {}): CSSProperties =>
  ({ ...style, "--k": kindColor(kind) }) as CSSProperties;

// ---------- panel ----------

export type PanelTone = "default" | "bad" | "accent" | "quiet";

/**
 * A chamfered panel ("blade"): cut corners top-right and bottom-left, a 1 px
 * edge. Props: `as` (element, default `div`; a `button`/`a` gets hover and
 * focus edges), `cut` (`sm` 8 px, `md` 12 px, `lg` 22 px, `none`), `tone`
 * (`bad`: red edge and dark-red fill for dead weight and limits; `accent`:
 * red edge; `quiet`: hairline), `current` (red edge: the selected one), plus
 * any props of the element. Put padding on it with `className`.
 */
export function Panel<E extends ElementType = "div">({
  as,
  cut = "md",
  tone = "default",
  current,
  className = "",
  children,
  ...rest
}: {
  as?: E;
  cut?: "sm" | "md" | "lg" | "none";
  tone?: PanelTone;
  current?: boolean;
  className?: string;
  children?: ReactNode;
} & Omit<ComponentPropsWithoutRef<E>, "as" | "className" | "children">) {
  const Tag = (as ?? "div") as ElementType;
  return (
    <Tag
      className={`dz-blade ${className}`}
      data-cut={cut === "md" ? undefined : cut}
      data-tone={tone === "default" ? undefined : tone}
      aria-current={current ? "true" : undefined}
      {...(Tag === "button" ? { type: "button" } : {})}
      {...rest}
    >
      {children}
    </Tag>
  );
}

// ---------- headings ----------

/**
 * Section header: red triangle, upper-case tracked title (an `h2`, or `h3`
 * with `level={3}`), an optional `flavor` tag in red outline (`EQUIPPED`,
 * `BENCH`), an `aside` text at the right (muted, sentence case) and
 * `actions` after it (segmented controls, buttons). `id` goes on the heading
 * for `aria-labelledby`.
 */
export function SectionHeader({
  title,
  level = 2,
  flavor,
  aside,
  actions,
  id,
  className = "",
}: {
  title: ReactNode;
  level?: 2 | 3;
  flavor?: ReactNode;
  aside?: ReactNode;
  actions?: ReactNode;
  id?: string;
  className?: string;
}) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div className={`dz-h ${className}`}>
      <H id={id}>{title}</H>
      {flavor && <span className="dz-flavor">{flavor}</span>}
      {aside && <span className="dz-aside">{aside}</span>}
      {actions && <span className={aside ? "" : "ml-auto"}>{actions}</span>}
    </div>
  );
}

/**
 * Page header of a screen: a red `eyebrow` line (`CLAUDE CODE · MAIN AGENT ·
 * LOADOUT`), the `title` as the page's `h1` (big display caps), a `meta`
 * line under it, and an `aside` at the right (usually a `BigNumber`).
 */
export function PageHeader({
  eyebrow,
  title,
  meta,
  aside,
  className = "",
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  aside?: ReactNode;
  className?: string;
}) {
  return (
    <header className={`dz-hero ${className}`}>
      <div className="min-w-0">
        {eyebrow && <div className="dz-eyebrow">{eyebrow}</div>}
        <h1 tabIndex={-1}>{title}</h1>
        {meta && <div className="dz-meta">{meta}</div>}
      </div>
      {aside}
    </header>
  );
}

// ---------- numbers ----------

/**
 * A big number: `value` in display figures with a `unit` (`TOK`), an
 * `origin` tag and a `caption` under it. `tone="bad"`: red with a glow (over
 * a limit, dead weight). `size`: `lg` (54 px, page headers) or `md` (36 px).
 * `align`: right (default, page headers) or left.
 */
export function BigNumber({
  value,
  unit,
  origin,
  caption,
  tone,
  size = "lg",
  align = "right",
  className = "",
}: {
  value: ReactNode;
  unit?: ReactNode;
  origin?: OriginTagKind;
  caption?: ReactNode;
  tone?: "bad";
  size?: "lg" | "md";
  align?: "left" | "right";
  className?: string;
}) {
  return (
    <div
      className={`dz-big ${className}`}
      data-tone={tone}
      data-size={size === "lg" ? undefined : size}
      data-align={align === "right" ? undefined : align}
    >
      <div className="dz-val">
        {value}
        {unit && <small>{unit}</small>}
      </div>
      {(origin || caption) && (
        <div className="dz-cap">
          {origin && <OriginTag origin={origin} />} {caption}
        </div>
      )}
    </div>
  );
}

/**
 * A stat tile (chamfered): `label` (tracked caps), `value` with a `unit`,
 * a `detail` line, an `origin` tag next to the label (every number shows its
 * origin). `tone`: `bad` (red value and edge), or a level hue for the value.
 * With `onClick` it is a button that says `action` (default `Open ›`) at the
 * top right; `title` for its tooltip.
 */
export function StatTile({
  label,
  value,
  unit,
  detail,
  origin,
  tone,
  onClick,
  action = "Open ›",
  title,
  className = "",
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  detail?: ReactNode;
  origin?: OriginTagKind;
  tone?: "bad" | "error" | "warn" | "ok";
  onClick?: () => void;
  action?: ReactNode;
  title?: string;
  className?: string;
}) {
  const body = (
    <>
      <span className="dz-tile-l">
        {label}
        {origin && <OriginTag origin={origin} />}
        {onClick && <span className="dz-tile-go">{action}</span>}
      </span>
      <span className="dz-tile-v block">
        {value}
        {unit && <small>{unit}</small>}
      </span>
      {detail && <span className="dz-tile-d block">{detail}</span>}
    </>
  );
  const props = {
    className: `dz-tile ${className}`,
    tone: tone === "bad" ? ("bad" as const) : undefined,
    "data-tone": tone,
    title,
  };
  return onClick ? (
    <Panel as="button" onClick={onClick} {...props}>
      {body}
    </Panel>
  ) : (
    <Panel {...props}>{body}</Panel>
  );
}

// ---------- tags ----------

/**
 * Origin of a number: `logs` (seen in imported session logs), `config` (read
 * from the config files), `runs` (from stored scenario runs), `est` (counted locally, an estimate), `derived`
 * (computed from other numbers), `check` (a warning about the number),
 * `unknown` (assumed).
 */
export type OriginTagKind = "logs" | "config" | "runs" | "est" | "derived" | "check" | "unknown";

const ORIGIN: Record<OriginTagKind, [label: string, title: string]> = {
  logs: ["● logs", "Observed in imported session logs"],
  config: ["◆ config", "Read from the config files"],
  runs: ["▶ runs", "From stored scenario runs (daedalyze run)"],
  est: ["≈ est", "Estimate: counted locally (o200k_base), not by the provider"],
  derived: ["Δ derived", "Derived from other numbers"],
  check: ["▲ check", "Check this number"],
  unknown: ["? assumed", "Not known: an assumption"],
};

/** The origin of an IR or protocol number (`observed`, `computed`, …) as a tag kind. */
export function originTagOf(origin: string | undefined, approximate = false): OriginTagKind {
  if (origin === "observed") return "logs";
  if (origin === "unknown") return "unknown";
  if (approximate || origin === "approximate") return "est";
  return "config";
}

/**
 * An origin tag (`● LOGS`, `◆ CONFIG`, `≈ EST`, …). Props: `origin`, an
 * optional `label` to replace the word (keep the mark), `title` to explain
 * this particular number.
 */
export function OriginTag({
  origin,
  label,
  title,
}: {
  origin: OriginTagKind;
  label?: ReactNode;
  title?: string;
}) {
  const [text, why] = ORIGIN[origin];
  return (
    <span className="dz-o" data-origin={origin} title={title ?? why}>
      {label ?? text}
    </span>
  );
}

export type LevelName = "error" | "warn" | "info" | "ok";

const LEVEL: Record<LevelName, [glyph: string, word: string]> = {
  error: ["✕", "error"],
  warn: ["▲", "warn"],
  info: ["i", "info"],
  ok: ["✓", "ok"],
};

/**
 * Level tag: glyph and word in the level hue (`✕ ERROR`, `▲ WARN`, `i INFO`,
 * `✓ OK`). Props: `level`, `word` to replace the word (`▲ 3`), `count` to
 * put a number before the word.
 */
export function LevelTag({
  level,
  word,
  count,
}: {
  level: LevelName;
  word?: ReactNode;
  count?: number;
}) {
  const [glyph, text] = LEVEL[level];
  return (
    <span className="dz-lvl" data-level={level}>
      <span aria-hidden="true">{glyph}</span>
      {count !== undefined && <span className="dz-num">{count}</span>}
      <span>{word ?? text}</span>
    </span>
  );
}

/** A kind's icon and fixed three-letter code (`SKL`, `MCP`, `SUB`) in its colour; titled with the kind name. */
export function KindTag({ kind, size = 13 }: { kind: string; size?: number }) {
  return (
    <span className="dz-ktag" style={kindStyle(kind)} title={kindLabel(kind)}>
      <Icon name={kind} size={size} />
      {kindCode(kind)}
      <span className="sr-only"> ({kindLabel(kind)})</span>
    </span>
  );
}

/** A kind's line icon in its colour. Decorative unless `title`. */
export function KindIcon({
  kind,
  size = 16,
  title,
}: {
  kind: string;
  size?: number;
  title?: string;
}) {
  return (
    <span className="inline-flex" style={{ color: kindColor(kind) }}>
      <Icon name={kind} size={size} title={title} />
    </span>
  );
}

/** A small diamond in a kind's colour, for legends and table cells. */
export function KindDot({ kind }: { kind: string }) {
  return <span className="dz-kdot" style={kindStyle(kind)} aria-hidden="true" />;
}

/**
 * Kind chip (the "callout" of the capacity bar): a slanted swatch in the
 * kind colour, a `name` and a `detail` (`410 tok`). `dead`: red hatched
 * swatch and edge. `off`: grey hatch, name struck through. With `onClick` it
 * is a button (a link to the item page); `title` for its tooltip.
 */
export function KindChip({
  kind,
  name,
  detail,
  dead,
  off,
  onClick,
  title,
}: {
  kind: string;
  name: ReactNode;
  detail?: ReactNode;
  dead?: boolean;
  off?: boolean;
  onClick?: () => void;
  title?: string;
}) {
  const body = (
    <>
      <i aria-hidden="true" />
      <b>{name}</b>
      {detail && <span>{detail}</span>}
      {dead && <span className="sr-only">(dead weight)</span>}
      {off && <span className="sr-only">(switched off)</span>}
    </>
  );
  const props = {
    className: "dz-kchip",
    style: kindStyle(kind),
    "data-dead": dead ? "" : undefined,
    "data-off": off ? "" : undefined,
    title,
  };
  return onClick ? (
    <button type="button" onClick={onClick} {...props}>
      {body}
    </button>
  ) : (
    <span {...props}>{body}</span>
  );
}

/**
 * A neutral chip: a filter or a fact. With `onClick` it is a button; with
 * `pressed` a toggle (`aria-pressed`, red edge when on).
 */
export function Chip({
  children,
  onClick,
  pressed,
  title,
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  pressed?: boolean;
  title?: string;
  className?: string;
}) {
  return onClick ? (
    <button
      type="button"
      className={`dz-chip ${className}`}
      aria-pressed={pressed}
      onClick={onClick}
      title={title}
    >
      {children}
    </button>
  ) : (
    <span className={`dz-chip ${className}`} title={title}>
      {children}
    </span>
  );
}

// ---------- keyboard ----------

/** A key cap: `<Kbd>/</Kbd>`, `<Kbd>Ctrl</Kbd>`. */
export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="dz-kbd">{children}</kbd>;
}

/**
 * A line of keyboard hints: `keys` is a list of `[keys, what]`, e.g.
 * `[["J", "K"], "move"]`, shown as key caps and a word.
 */
export function KeyHint({
  keys,
  className = "",
}: {
  keys: [keys: string[], what: string][];
  className?: string;
}) {
  return (
    <span className={`dz-keyhint ${className}`}>
      {keys.map(([caps, what]) => (
        <span key={what}>
          {caps.map((k) => (
            <Kbd key={k}>{k}</Kbd>
          ))}
          {what}
        </span>
      ))}
    </span>
  );
}

// ---------- states ----------

/**
 * An empty state that says what to do next: `title`, a `hint`, and
 * `actions` (usually one primary button). `icon`: an icon name drawn at the
 * left. For "nothing here yet" and "nothing matches" alike.
 */
export function EmptyState({
  title,
  hint,
  actions,
  icon,
  className = "",
}: {
  title: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
  icon?: string;
  className?: string;
}) {
  return (
    <Panel className={`dz-empty ${className}`}>
      <div className="flex items-start gap-3">
        {icon && (
          <span className="mt-1 text-accent-text">
            <Icon name={icon} size={22} />
          </span>
        )}
        <div className="min-w-0">
          <div className="dz-empty-t">{title}</div>
          {hint && <div className="dz-empty-h">{hint}</div>}
          {actions && <div className="dz-empty-a">{actions}</div>}
        </div>
      </div>
    </Panel>
  );
}

// ---------- agents ----------

/**
 * The emblem of an agent: an octagon with the vendor monogram (`CC`, `CX`)
 * and `SUB` for a subagent. Decorative; name the agent in text next to it.
 */
export function Emblem({
  vendor,
  subagent = false,
  size = 40,
}: {
  vendor: string;
  subagent?: boolean;
  size?: number;
}) {
  return (
    <svg className="dz-emblem" viewBox="0 0 40 40" width={size} height={size} aria-hidden="true">
      <path
        d="M9 1h22l8 8v22l-8 8H9l-8-8V9z"
        fill="var(--dz-input)"
        stroke={subagent ? "var(--dz-kind-agent)" : "var(--dz-fg-2)"}
        strokeWidth="1.4"
      />
      <path
        d="M9 5h22l4 4"
        fill="none"
        stroke="var(--dz-accent)"
        strokeWidth="1.4"
        opacity={subagent ? 0.4 : 0.9}
      />
      <text
        x="20"
        y={subagent ? 22 : 25}
        textAnchor="middle"
        fontFamily="var(--dz-font-display)"
        fontWeight="700"
        fontSize={subagent ? 12 : 15}
        fill="var(--dz-fg)"
        letterSpacing="1"
      >
        {vendorMono(vendor)}
      </text>
      {subagent && (
        <text
          x="20"
          y="32"
          textAnchor="middle"
          fontFamily="var(--dz-font-display)"
          fontSize="7"
          fill="var(--dz-kind-agent)"
          letterSpacing="1"
        >
          SUB
        </text>
      )}
    </svg>
  );
}

/**
 * A screen still being built: names the screen and what it will show. The
 * route skeletons render it until their screen is filled in.
 */
export function Placeholder({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="dz-stage">
      <PageHeader eyebrow="screen" title={title} />
      <Panel className="dz-placeholder">{children ?? "This screen is being rebuilt."}</Panel>
    </div>
  );
}
