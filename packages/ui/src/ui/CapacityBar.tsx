import type { CSSProperties, ReactNode } from "react";
import { formatNumber, shortTokens } from "../format.ts";
import { kindLabel } from "../labels.ts";
import { KindChip, kindStyle } from "./primitives.tsx";

/** One item on the capacity bar. */
export interface CapacitySegment {
  /** Node id (or any key): passed to `onSelect`. */
  id: string;
  /** Name shown inside a wide segment and on its callout. */
  label: string;
  /** Node kind: the segment colour. */
  kind: string;
  /** Tokens at start; `null` when the size is not known (drawn as a `?` slot at the end). */
  tokens: number | null;
  /** Dead weight: loaded at every start, never used. Red hatching. */
  dead?: boolean;
  /** Switched off in a what-if. Grey hatching. */
  off?: boolean;
  /** Not an item of the config: the vendor's base prompt (grey, vertical hatching). */
  base?: boolean;
  /** Second line inside a wide segment (`tool schemas`); the tokens are added before it. */
  detail?: string;
  /** Tooltip; defaults to `label: N tok`. */
  title?: string;
}

/** Segments narrower than this share of the bar get a callout under it instead of an inner label. */
/** Limits closer than this share of the scale get their labels on opposite sides. */
const CLOSE_LIMITS = 0.2;
const LABEL_SHARE = 0.2;
/** Width of one `?` slot, gap included. */
const UNKNOWN_SLOT = 49;

/**
 * The capacity bar of the Loadout: an agent's context at session start as
 * slanted segments, widest first, coloured by kind. Props:
 * - `segments`: the items (see `CapacitySegment`); order is kept, so sort them.
 * - `warn` / `fail`: limits drawn as vertical ticks (`WARN 10k`); the scale
 *   then reaches 5 % past the higher one. `limitNote` is added to their labels.
 * - `max`: a scale of your own (tokens at 100 %).
 * - `onSelect(id)`: segments and callouts are buttons (open the item page).
 * - `highlight`: id of a segment to light up (hover elsewhere).
 * - `callouts` (default true): chips for segments too narrow for a label.
 * - `size`: `md` (64 px) or `sm` (40 px, no inner labels).
 * - `label`: accessible name of the group.
 */
export function CapacityBar({
  segments,
  warn,
  fail,
  max,
  limitNote,
  onSelect,
  highlight,
  callouts = true,
  size = "md",
  label = "Context at session start, by item",
}: {
  segments: CapacitySegment[];
  warn?: number;
  fail?: number;
  max?: number;
  limitNote?: string;
  onSelect?: (id: string) => void;
  highlight?: string;
  callouts?: boolean;
  size?: "md" | "sm";
  label?: string;
}) {
  const known = segments.filter((s) => s.tokens !== null);
  const unknown = segments.filter((s) => s.tokens === null);
  const used = known.reduce((sum, s) => sum + (s.tokens ?? 0), 0);
  const scale = Math.max(
    max ?? 0,
    warn || fail ? Math.max(used, warn ?? 0, fail ?? 0) * 1.05 : used,
    1,
  );
  const fill = Math.min((used / scale) * 100, 100);
  const unknownWidth = unknown.length * UNKNOWN_SLOT;
  const describe = (s: CapacitySegment) =>
    `${s.label}, ${s.tokens === null ? "size unknown" : `${formatNumber(s.tokens)} tokens`}, ${kindLabel(s.kind)}${s.dead ? ", dead weight" : ""}${s.off ? ", switched off" : ""}`;
  const title = (s: CapacitySegment) =>
    s.title ??
    `${s.label}: ${s.tokens === null ? "size unknown" : `${formatNumber(s.tokens)} tok`}${s.dead ? " · dead weight: never used" : ""}${s.off ? " · off (what-if)" : ""}`;
  const segment = (s: CapacitySegment, i: number, style: CSSProperties, inner: ReactNode) => {
    const props = {
      className: "dz-seg-k",
      style: kindStyle(s.kind, { ...style, animationDelay: `${i * 45}ms` }),
      "data-dead": s.dead ? "" : undefined,
      "data-off": s.off ? "" : undefined,
      "data-base": s.base ? "" : undefined,
      "data-unknown": s.tokens === null ? "" : undefined,
      "data-hl": highlight === s.id ? "" : undefined,
      title: title(s),
    };
    return onSelect && !s.base ? (
      <button
        key={s.id}
        type="button"
        aria-label={describe(s)}
        onClick={() => onSelect(s.id)}
        {...props}
      >
        {inner}
      </button>
    ) : (
      <span key={s.id} role="img" aria-label={describe(s)} {...props}>
        {inner}
      </span>
    );
  };
  // Two close limits label outwards (the lower to its left, the higher to its right),
  // else each label goes left only near the end of the bar.
  const close = !!warn && !!fail && Math.abs(fail - warn) / scale < CLOSE_LIMITS;
  const other = (name: "warn" | "fail") => (name === "warn" ? fail : warn) ?? 0;
  const flip = (name: "warn" | "fail", value: number) =>
    close ? value < other(name) || (value === other(name) && name === "warn") : value / scale > 0.8;
  const ticks = (
    [
      ["warn", warn, "var(--dz-warn)"],
      ["fail", fail, "var(--dz-error)"],
    ] as const
  ).flatMap(([name, value, color]) =>
    value
      ? [
          <div
            key={name}
            className="dz-tick"
            data-flip={flip(name, value) ? "" : undefined}
            style={
              {
                left: `calc(8px + (100% - ${16 + unknownWidth}px) * ${(value / scale).toFixed(4)})`,
                "--c": color,
              } as CSSProperties
            }
          >
            <span>
              {name} {shortTokens(value)}
              {limitNote ? ` ${limitNote}` : ""}
            </span>
          </div>,
        ]
      : [],
  );
  const narrow = [...known.filter((s) => (s.tokens ?? 0) / scale < LABEL_SHARE), ...unknown];
  return (
    <div>
      <div className="dz-capwrap">
        {/* biome-ignore lint/a11y/useSemanticElements: a drawn bar of positioned segments, not a form group; a fieldset would change its layout. */}
        <div
          className="dz-capbar"
          data-size={size === "sm" ? "sm" : undefined}
          role="group"
          aria-label={label}
        >
          <div className="dz-segs" style={{ right: 8 + unknownWidth }}>
            <div className="flex h-full gap-[3px]" style={{ width: `${fill.toFixed(2)}%` }}>
              {known.map((s, i) =>
                segment(
                  s,
                  i,
                  { flex: `${s.tokens} 1 0` },
                  size === "md" && (s.tokens ?? 0) / scale >= LABEL_SHARE ? (
                    <span className="dz-seg-lab">
                      <b>{s.label}</b>
                      <span className="dz-num">
                        {s.off
                          ? "OFF · what-if"
                          : `${formatNumber(s.tokens ?? 0)} tok${s.detail ? ` · ${s.detail}` : ""}`}
                      </span>
                    </span>
                  ) : null,
                ),
              )}
            </div>
          </div>
          {unknown.length > 0 && (
            <div className="dz-segs" style={{ left: "auto", width: unknownWidth }}>
              {unknown.map((s, i) =>
                segment(
                  s,
                  known.length + i,
                  { flex: "0 0 46px" },
                  <span className="dz-seg-lab items-center" style={{ padding: 0 }}>
                    <b>?</b>
                  </span>,
                ),
              )}
            </div>
          )}
        </div>
        {ticks}
      </div>
      {callouts && narrow.length > 0 && (
        <div className="dz-callouts">
          {narrow.map((s) => (
            <KindChip
              key={s.id}
              kind={s.kind}
              name={s.label}
              detail={
                s.off ? "off" : s.tokens === null ? "size ?" : `${formatNumber(s.tokens)} tok`
              }
              dead={s.dead}
              off={s.off}
              title={title(s)}
              onClick={onSelect && !s.base ? () => onSelect(s.id) : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The legend of a capacity bar: one swatch per kind present, then dead
 * weight, off and the unknown-size count when they occur. Props: `kinds`,
 * `dead`, `off`, `base`, `unknown` (count of items without a size).
 */
export function CapacityLegend({
  kinds,
  dead,
  off,
  base,
  unknown = 0,
}: {
  kinds: string[];
  dead?: boolean;
  off?: boolean;
  base?: boolean;
  unknown?: number;
}) {
  return (
    <div className="dz-caplegend">
      {kinds.map((k) => (
        <span key={k}>
          <i style={kindStyle(k)} aria-hidden="true" />
          {kindLabel(k)}
        </span>
      ))}
      {dead && (
        <span>
          <i className="dz-hatch-dead" aria-hidden="true" />
          Dead weight (never used)
        </span>
      )}
      {off && (
        <span>
          <i className="dz-hatch-off" aria-hidden="true" />
          Off (what-if)
        </span>
      )}
      {base && (
        <span>
          <i className="dz-hatch-base" aria-hidden="true" />
          Vendor base + first prompt
        </span>
      )}
      {unknown > 0 && (
        <span>
          <b>?</b> size unknown ({unknown})
        </span>
      )}
    </div>
  );
}
