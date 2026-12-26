/**
 * The three views of the items an agent loads at start: Cards (the loadout),
 * List · what-if (a ranking with the Loaded / Off switch) and Treemap (area =
 * tokens). Every item leads to its page.
 */
import type { ContextLine, Finding } from "@daedalyze/server/protocol";
import { SHARE_OF, shareText } from "@daedalyze/server/share-text";
import type { CSSProperties } from "react";
import { formatNumber, shortTokens } from "../../format.ts";
import { kindLabel } from "../../labels.ts";
import { useUi } from "../../store.ts";
import {
  Button,
  KindIcon,
  KindTag,
  kindStyle,
  OriginTag,
  type OriginTagKind,
  Term,
} from "../../ui/index.ts";
import { isDead, minus, partLabel, squarify, type TreeRect, usageText, worstOf } from "./model.ts";
import { type IRNode, KeepSwitch, Wrap } from "./parts.tsx";
import { useLoadout } from "./state.ts";

/** What every view needs to know about the agent's items. */
export interface ItemsModel {
  /** Lines largest first, unknown sizes last. */
  lines: ContextLine[];
  nodes: ReadonlyMap<string, IRNode>;
  findings: ReadonlyMap<string, Finding[]>;
  /** Imported sessions of the vendor. */
  sessions: number;
  /** Whether importing sessions can tell the use. */
  logsRead: boolean;
  /** Sum of known sizes (without the what-if). */
  total: number;
  /** Origin of the token counts. */
  origin: OriginTagKind;
}

const LEVEL_GLYPH = { error: "✕", warn: "▲", info: "i" } as const;

/** Share of the total from which a card takes two columns. */
const BIG_SHARE = 0.28;

/** The loadout cards: kind, findings flag, tokens at start, why it loads, body, use. */
export function ItemCards({ model }: { model: ItemsModel }) {
  const showNode = useUi((s) => s.showNode);
  const off = useLoadout((s) => s.off);
  return (
    <ul className="ld-slots" aria-label="Items loaded at session start">
      {model.lines.map((line) => {
        const node = model.nodes.get(line.nodeId);
        const dead = isDead(line);
        const isOff = off.has(line.nodeId);
        const big =
          line.tokens !== null &&
          model.lines.length > 2 &&
          line.tokens / Math.max(model.total, 1) >= BIG_SHARE;
        const flag = worstOf(model.findings.get(line.nodeId) ?? []);
        const use = usageText(line, model.sessions, line.kind, model.logsRead);
        const body = node?.tokens?.count;
        const name = node?.name ?? line.name;
        return (
          <li
            key={`${line.nodeId} ${line.reason}`}
            className="ld-slot"
            data-big={big ? "" : undefined}
            data-dead={dead ? "" : undefined}
            data-off={isOff ? "" : undefined}
            style={kindStyle(line.kind)}
          >
            <button
              type="button"
              className="dz-blade ld-card"
              onClick={() => showNode(line.nodeId)}
              aria-label={`${kindLabel(line.kind)} ${name}, ${line.tokens === null ? "size unknown" : `${formatNumber(line.tokens)} tokens at start`}${line.share === undefined ? "" : `, ${shareText(line.share)} of all, place ${line.rank}`}${dead ? ", dead weight" : ""}${isOff ? ", switched off in the what-if" : ""}${flag ? `, ${flag.count} ${flag.count === 1 ? "finding" : "findings"}` : ""}`}
            >
              <span className="ld-rar" aria-hidden="true" />
              <span className="ld-ctop">
                <KindTag kind={line.kind} />
                {flag && (
                  <span className="ld-flag" data-level={flag.level} title={flag.title}>
                    {LEVEL_GLYPH[flag.level]} {flag.count}
                  </span>
                )}
                <span className="ld-price dz-num">
                  {line.tokens === null ? "?" : shortTokens(line.tokens)}
                  <small>{line.tokens === null ? "size ?" : "tok at start"}</small>
                  {line.share !== undefined && (
                    <small title={`${shareText(line.share)} ${SHARE_OF}`}>
                      {shareText(line.share)} · #{line.rank}
                    </small>
                  )}
                </span>
              </span>
              <span className="ld-nm">
                <Wrap text={name} />
              </span>
              <span className="ld-why">
                <b>{partLabel(line.part)}</b> · {line.reason}
              </span>
              {body !== undefined && line.tokens !== null && body !== line.tokens && (
                <span className="ld-body">
                  body {formatNumber(body)} tok · loads on invoke <OriginTag origin="est" />
                </span>
              )}
              <span className="ld-use" data-tone={use.tone}>
                {use.text}
                {line.usage?.observable && <OriginTag origin="logs" />}
              </span>
              {isOff && <span className="ld-offstamp">Off · what-if</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The what-if box over the list: what the switched-off items save per start
 * and over the vendor's sessions, and a button to switch off all dead weight.
 */
export function WhatIfBox({ model, saved }: { model: ItemsModel; saved: number }) {
  const off = useLoadout((s) => s.off);
  const setOff = useLoadout((s) => s.setOff);
  const resetOff = useLoadout((s) => s.resetOff);
  const dead = model.lines.filter((l) => isDead(l) && !off.has(l.nodeId) && l.tokens !== null);
  const deadTokens = dead.reduce((s, l) => s + (l.tokens ?? 0), 0);
  return (
    <div className="dz-blade ld-whatif" data-on={saved ? "" : undefined}>
      <div>
        <b>
          <Term id="what-if" />
        </b>{" "}
        · switch items off to see what each session start would save. Nothing changes on disk.{" "}
        {saved > 0 && (
          <>
            <span className="ld-sav dz-num">
              {minus(saved)} tok per start
              {model.sessions > 0 &&
                ` · ≈${formatNumber(saved * model.sessions)} over the last ${model.sessions} ${model.sessions === 1 ? "session" : "sessions"}`}
            </span>{" "}
            <OriginTag origin="derived" title="Tokens saved × imported sessions of the vendor" />
          </>
        )}
      </div>
      <div className="ld-acts">
        {dead.length > 0 && (
          <Button
            kind="secondary"
            size="sm"
            onClick={() =>
              setOff(
                dead.map((l) => l.nodeId),
                true,
              )
            }
          >
            Switch off all dead weight ({minus(deadTokens)} tok)
          </Button>
        )}
        {off.size > 0 && (
          <Button kind="secondary" size="sm" onClick={resetOff}>
            Reset
          </Button>
        )}
      </div>
    </div>
  );
}

/** The ranking: place, name, kind and use, a bar, tokens, and the Loaded / Off switch. */
export function RankList({ model }: { model: ItemsModel }) {
  const showNode = useUi((s) => s.showNode);
  const off = useLoadout((s) => s.off);
  const max = Math.max(1, ...model.lines.map((l) => l.tokens ?? 0));
  return (
    <ol className="ld-ranklist" aria-label="Items by tokens at start">
      {model.lines.map((line) => {
        const node = model.nodes.get(line.nodeId);
        const name = node?.name ?? line.name;
        const dead = isDead(line);
        const u = line.usage;
        const use = !u
          ? "unknown"
          : !u.observable || u.uses === null
            ? "not visible in logs"
            : u.uses === 0
              ? "never"
              : `${u.partial ? "≥" : ""}${formatNumber(u.uses)}×`;
        return (
          <li
            key={`${line.nodeId} ${line.reason}`}
            className="ld-rank"
            data-dead={dead ? "" : undefined}
            data-off={off.has(line.nodeId) ? "" : undefined}
            style={kindStyle(line.kind)}
          >
            <span className="ld-rank-i dz-num" aria-hidden="true">
              {line.rank ?? "–"}
            </span>
            <span className="min-w-0">
              <button
                type="button"
                className="ld-rank-nm dz-textbtn"
                onClick={() => showNode(line.nodeId)}
              >
                {name}
              </button>
              <span className="ld-rank-sub">
                <KindTag kind={line.kind} />
                <span>
                  used <span data-dead={dead ? "" : undefined}>{use}</span>
                </span>
              </span>
            </span>
            <span className="ld-rank-bar" aria-hidden="true">
              <i style={{ width: `${(((line.tokens ?? 0) / max) * 100).toFixed(1)}%` }} />
            </span>
            <span className="ld-rank-tok dz-num">
              {line.tokens === null ? "?" : formatNumber(line.tokens)}
              <span className="sr-only"> tokens</span>
              {line.share !== undefined && (
                <small title={`${shareText(line.share)} ${SHARE_OF}`}>
                  {shareText(line.share)}
                </small>
              )}
            </span>
            <KeepSwitch nodeId={line.nodeId} name={name} disabled={line.tokens === null} />
          </li>
        );
      })}
    </ol>
  );
}

/** Tiles below this share are folded into one "+N more" tile. */
const FOLD_SHARE = 0.03;
const TREE_W = 1000;
const TREE_H = 360;

type Tile = { type: "line"; line: ContextLine } | { type: "more"; lines: ContextLine[] };

/** The treemap: area = tokens at start; small items fold into one tile that opens the list. */
export function Treemap({ model }: { model: ItemsModel }) {
  const showNode = useUi((s) => s.showNode);
  const setView = useLoadout((s) => s.setView);
  const off = useLoadout((s) => s.off);
  const known = model.lines.filter((l) => (l.tokens ?? 0) > 0);
  const total = Math.max(
    1,
    known.reduce((s, l) => s + (l.tokens ?? 0), 0),
  );
  const big = known.filter((l) => (l.tokens ?? 0) / total >= FOLD_SHARE);
  const small = known.filter((l) => (l.tokens ?? 0) / total < FOLD_SHARE);
  const values: { value: number; item: Tile }[] = big.map((line) => ({
    value: line.tokens ?? 0,
    item: { type: "line", line },
  }));
  if (small.length) {
    const sum = small.reduce((s, l) => s + (l.tokens ?? 0), 0);
    values.push({ value: Math.max(sum, total * 0.07), item: { type: "more", lines: small } });
  }
  const rects = squarify(values, TREE_W, TREE_H);
  const box = (r: TreeRect<Tile>): CSSProperties => ({
    left: `${(r.x / TREE_W) * 100}%`,
    top: `${(r.y / TREE_H) * 100}%`,
    width: `${(r.w / TREE_W) * 100}%`,
    height: `${(r.h / TREE_H) * 100}%`,
  });
  return (
    // biome-ignore lint/a11y/useSemanticElements: positioned tiles drawn as a map, not a form group; a fieldset would change its layout.
    <div className="ld-treemap" role="group" aria-label="Items by tokens at start, as areas">
      {rects.map((r) => {
        if (r.item.type === "more") {
          const lines = r.item.lines;
          const sum = lines.reduce((s, l) => s + (l.tokens ?? 0), 0);
          return (
            <button
              key="more"
              type="button"
              className="ld-tm"
              data-more=""
              style={box(r)}
              onClick={() => setView("list")}
              title="Open the full list"
            >
              <b>+{lines.length}</b>
              <span className="dz-num">{shortTokens(sum)}</span>
              <em>more, each under 3% · list</em>
            </button>
          );
        }
        const line = r.item.line;
        const node = model.nodes.get(line.nodeId);
        const name = node?.name ?? line.name;
        const pct = shareText(line.share ?? 0);
        const dead = isDead(line);
        const isOff = off.has(line.nodeId);
        const small = r.w < 90 || r.h < 52;
        const tiny = small && !(r.w >= 48 && r.h >= 40);
        return (
          <button
            key={`${line.nodeId} ${line.reason}`}
            type="button"
            className="ld-tm"
            data-dead={dead ? "" : undefined}
            data-off={isOff ? "" : undefined}
            style={kindStyle(line.kind, box(r))}
            onClick={() => showNode(line.nodeId)}
            title={`${name}: ${formatNumber(line.tokens ?? 0)} tok, ${pct} ${SHARE_OF}`}
            aria-label={`${name}, ${formatNumber(line.tokens ?? 0)} tokens, ${pct}${dead ? ", dead weight" : ""}${isOff ? ", switched off" : ""}`}
          >
            {tiny ? (
              <span className="ld-tm-tiny">
                <KindIcon kind={line.kind} size={13} />
              </span>
            ) : (
              <>
                <b data-sm={small ? "" : undefined}>{name}</b>
                <span className="dz-num" data-sm={small ? "" : undefined}>
                  {shortTokens(line.tokens)}
                </span>
                {!small && (
                  <em>
                    {pct} · {partLabel(line.part)}
                    {dead ? " · dead" : ""}
                    {isOff ? " · off" : ""}
                  </em>
                )}
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
