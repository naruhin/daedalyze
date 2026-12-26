/**
 * Vendors (`route: "vendors"`): the loadouts of two vendors side by side, as
 * in the Loadout concept. Each row is a pair of `drift/get`: the same
 * component in both (same / out of sync), or an empty slot where one vendor
 * lacks it (missing, meant for one vendor, a kind the other cannot express).
 * Both sides lead to their file and line and to their component page.
 */
import { type ContextSummary, type ResultOf, TRANSFER_KINDS } from "@daedalyze/server/protocol";
import { type CSSProperties, useMemo, useState } from "react";
import { useReload, useRpc } from "../../api.ts";
import { formatNumber, plural } from "../../format.ts";
import { kindLabel, type NamedNode, nodeDisplayName, vendorLabel } from "../../labels.ts";
import { useTransfer } from "../../shell/transferState.ts";
import { useUi } from "../../store.ts";
import {
  Button,
  Chip,
  Emblem,
  EmptyState,
  ErrorView,
  KindIcon,
  kindStyle,
  Loading,
  OriginTag,
  Panel,
  SectionHeader,
  Segmented,
  SourceLink,
  Term,
} from "../../ui/index.ts";
import {
  countStatuses,
  type DriftSide,
  type FamilyGroup,
  groupRows,
  type PairRow,
  type PairStatus,
  pairRows,
  type RowOrder,
  vendorPairs,
} from "./model.ts";
import "./vendors.css";

type HarnessIR = ResultOf<"workspace/ir">;

const CONFIG_FILE = ".daedalyze/config.yaml";

const ORDERS: { value: RowOrder; label: string; title: string }[] = [
  { value: "first", label: "Differences first", title: "Out of sync and missing pairs on top" },
  { value: "diff", label: "Only differences", title: "Hide the pairs that match" },
  { value: "all", label: "All in order", title: "In the order of the files" },
];

export function VendorsScreen() {
  const drift = useRpc("drift/get");
  const ir = useRpc("workspace/ir", { rules: true });
  const contexts = useRpc("context/list");
  const [pairAt, setPairAt] = useState(0);
  const [order, setOrder] = useState<RowOrder>("first");

  const vendors = drift.data?.vendors ?? [];
  const pairs = useMemo(() => vendorPairs(vendors), [vendors]);
  const pair = pairs[Math.min(pairAt, Math.max(pairs.length - 1, 0))];
  const rows = useMemo(
    () => (drift.data && pair ? pairRows(drift.data, pair[0], pair[1]) : []),
    [drift.data, pair],
  );

  if (drift.error)
    return (
      <Page>
        <ErrorView error={drift.error} retry={() => void drift.refetch()} />
      </Page>
    );
  if (drift.isPending)
    return (
      <Page>
        <Loading what="the vendors" />
      </Page>
    );
  if (!pair) return <Alone vendors={vendors} />;

  const [a, b] = pair;
  const counts = countStatuses(rows);
  const groups = groupRows(rows, order);
  const mains = contexts.data?.contexts.filter((c) => c.agent === null) ?? [];
  return (
    <Page wide>
      <h1 className="sr-only" tabIndex={-1}>
        Vendors: {vendorLabel(a)} and {vendorLabel(b)} side by side
      </h1>
      {pairs.length > 1 && (
        <div className="mb-4 flex justify-center">
          <Segmented
            label="Vendors to compare"
            value={String(pairs.indexOf(pair))}
            options={pairs.map(([x, y], i) => ({
              value: String(i),
              label: `${vendorLabel(x)} vs ${vendorLabel(y)}`,
            }))}
            onChange={(v) => setPairAt(Number(v))}
          />
        </div>
      )}
      <div className="dz-vs">
        <VendorSide vendor={a} ir={ir.data} main={mains.find((c) => c.vendor === a)} />
        <div className="dz-vs-mid" aria-hidden="true">
          VS
        </div>
        <VendorSide vendor={b} ir={ir.data} main={mains.find((c) => c.vendor === b)} right />
      </div>
      <div className="dz-vfilters">
        <Chip title="Pairs whose texts match after normalizing">
          <span className="text-ok">= {counts.same} identical</span>
        </Chip>
        <Chip title="Pairs found by name or text whose texts differ">
          <span className="text-warn">≠ {counts.diverged} out of sync</span>
        </Chip>
        <Chip title="Components the other vendor lacks, not marked as meant for one vendor">
          <span className="text-info">○ {counts.only} in one vendor only</span>
        </Chip>
        {counts.intended > 0 && (
          <Chip title={`Listed under drift.single in ${CONFIG_FILE}`}>
            {counts.intended} meant for one vendor
          </Chip>
        )}
        {counts.noCounterpart > 0 && (
          <Chip title="The other vendor has no component of that kind">
            {counts.noCounterpart} without a counterpart kind
          </Chip>
        )}
        <Term id="drift">What is drift?</Term>
        <OriginTag origin="config" title="Pairs found in the config files (drift report)" />
        <Segmented<RowOrder>
          label="Rows"
          value={order}
          options={ORDERS}
          onChange={setOrder}
          size="sm"
        />
      </div>
      {groups.length === 0 ? (
        <EmptyState
          icon="vendors"
          title={rows.length === 0 ? "Nothing to compare yet" : "No differences"}
          hint={
            rows.length === 0
              ? "Neither vendor has components that the comparison covers."
              : `${vendorLabel(a)} and ${vendorLabel(b)} carry the same components with the same texts.`
          }
          actions={
            rows.length > 0 && (
              <Button kind="secondary" onClick={() => setOrder("all")}>
                Show all pairs
              </Button>
            )
          }
        />
      ) : (
        groups.map((g) => <Family key={g.family} group={g} a={a} b={b} ir={ir.data} />)
      )}
      <p className="dz-vnote" id="dz-vnote">
        <b>tok body</b> = size of the whole file <OriginTag origin="est" />. Pairs are matched by
        name, then by text; correct a wrong guess under <code>drift.match</code>,{" "}
        <code>drift.unmatch</code> or <code>drift.single</code> in{" "}
        <SourceLink location={{ file: CONFIG_FILE }} />.
      </p>
    </Page>
  );
}

function Page({ children, wide }: { children: React.ReactNode; wide?: boolean }) {
  return (
    <div className="dz-page">
      <div className={`dz-stage ${wide ? "dz-vendors" : ""}`}>{children}</div>
    </div>
  );
}

/** Body tokens of each node of the IR (rules included). */
function useBodyTokens(ir: HarnessIR | undefined) {
  return useMemo(() => {
    const out = new Map<string, number | null>();
    for (const n of ir?.nodes ?? []) out.set(n.id, n.tokens?.count ?? null);
    return out;
  }, [ir]);
}

function VendorSide({
  vendor,
  ir,
  main,
  right,
}: {
  vendor: string;
  ir: HarnessIR | undefined;
  main: ContextSummary | undefined;
  right?: boolean;
}) {
  const showContext = useUi((s) => s.showContext);
  const items = ir?.nodes.filter((n) => n.vendor === vendor && n.kind !== "rule").length;
  const rules = ir?.nodes.filter((n) => n.vendor === vendor && n.kind === "rule").length;
  return (
    <div className="dz-vs-side" data-right={right ? "" : undefined}>
      <Emblem vendor={vendor} size={52} />
      <div className="min-w-0">
        <button
          type="button"
          className="dz-vs-name"
          title={`Context of the ${vendorLabel(vendor)} main agent`}
          onClick={() => showContext({ vendor, agent: null })}
        >
          {vendorLabel(vendor)}
        </button>
        <span className="dz-vs-sub">
          {main ? (
            <>
              <b className="dz-num">{formatNumber(main.total)}</b> tok at main agent start
              {main.unknown > 0 && (
                <span className="dz-vs-unk"> (+{main.unknown} of unknown size)</span>
              )}{" "}
              <OriginTag origin="est" />
            </>
          ) : (
            "no main agent context"
          )}
          {items !== undefined && (
            <>
              {" · "}
              {plural(items, "item")}
              {rules ? `, ${plural(rules, "rule")}` : ""} <OriginTag origin="config" />
            </>
          )}
        </span>
      </div>
    </div>
  );
}

function Family({
  group,
  a,
  b,
  ir,
}: {
  group: FamilyGroup;
  a: string;
  b: string;
  ir: HarnessIR | undefined;
}) {
  const tokens = useBodyTokens(ir);
  const nodes = useMemo(() => new Map((ir?.nodes ?? []).map((n) => [n.id, n])), [ir]);
  const id = `dz-fam-${group.family}`;
  return (
    <section aria-labelledby={id} className="mb-5">
      <SectionHeader id={id} title={group.title} aside={group.rows.length} />
      <ul className="m-0 list-none p-0">
        {group.rows.map((row) => (
          <Row
            key={row.key}
            row={row}
            a={a}
            b={b}
            tokens={tokens}
            name={(s) => {
              const n = nodes.get(s.nodeId);
              return n ? nodeDisplayName(n as NamedNode) : s.name;
            }}
          />
        ))}
      </ul>
    </section>
  );
}

const STATUS_COLOR: Record<PairStatus, string> = {
  same: "var(--dz-ok)",
  diverged: "var(--dz-warn)",
  only: "var(--dz-info)",
  intended: "var(--dz-muted)",
  noCounterpart: "var(--dz-muted)",
};

function statusText(row: PairRow): { label: string; title: string; spoken: string } {
  const how = row.by ? `, matched by ${row.by}` : "";
  switch (row.status) {
    case "same":
      return { label: "= same", title: `Same text${how}`, spoken: "same" };
    case "diverged": {
      const pct = Math.round((row.similarity ?? 0) * 100);
      return {
        label: `≠ ${pct}%`,
        title: `Out of sync: ${pct}% of the words match${how}`,
        spoken: `out of sync, ${pct}% alike`,
      };
    }
    case "only":
      return { label: "missing", title: "No counterpart in the other vendor", spoken: "missing" };
    case "intended":
      return {
        label: "single",
        title: `Meant for one vendor: listed under drift.single in ${CONFIG_FILE}`,
        spoken: "meant for one vendor",
      };
    default:
      return {
        label: "n/a",
        title: "The other vendor has no component of this kind",
        spoken: "no counterpart kind",
      };
  }
}

/** Opens the copy of a component to another vendor; undefined when it cannot be carried over. */
function useCopy() {
  const creates = useRpc("initialize").data?.creates ?? [];
  const open = useTransfer((s) => s.open);
  return (side: DriftSide, to: string, name: string) =>
    (TRANSFER_KINDS as readonly string[]).includes(side.kind) &&
    creates.some((c) => c.vendor === to)
      ? () => open({ id: side.nodeId, name, from: side.vendor, to })
      : undefined;
}

/** For a pair out of sync: which of the two the other one follows. */
function CopyArrow({
  from,
  to,
  name,
  arrow,
}: {
  from: DriftSide;
  to: string;
  name: string;
  arrow: string;
}) {
  const copy = useCopy()(from, to, name);
  if (!copy) return null;
  const label = `Copy ${name} to ${vendorLabel(to)}`;
  return (
    <button type="button" className="dz-vcopy" title={label} aria-label={label} onClick={copy}>
      {arrow}
    </button>
  );
}

function Row({
  row,
  a,
  b,
  tokens,
  name,
}: {
  row: PairRow;
  a: string;
  b: string;
  tokens: Map<string, number | null>;
  name: (side: DriftSide) => string;
}) {
  const s = statusText(row);
  const one = row.a ?? row.b;
  const label = `${one ? name(one) : ""}: ${s.spoken}`;
  return (
    <li
      className="dz-vrow"
      data-status={row.status}
      aria-label={label}
      style={{ "--c": STATUS_COLOR[row.status] } as CSSProperties}
    >
      {row.a ? (
        <SideCard side={row.a} tokens={tokens.get(row.a.nodeId)} name={name(row.a)} />
      ) : (
        <EmptySlot row={row} vendor={a} name={name} />
      )}
      <div className="dz-vconn" data-miss={row.a && row.b ? undefined : ""} title={s.title}>
        <span>{s.label}</span>
        {row.status === "diverged" && row.a && row.b && (
          <div className="dz-vcopies">
            <CopyArrow from={row.b} to={a} name={name(row.b)} arrow="←" />
            <CopyArrow from={row.a} to={b} name={name(row.a)} arrow="→" />
          </div>
        )}
      </div>
      {row.b ? (
        <SideCard side={row.b} tokens={tokens.get(row.b.nodeId)} name={name(row.b)} />
      ) : (
        <EmptySlot row={row} vendor={b} name={name} />
      )}
    </li>
  );
}

function SideCard({
  side,
  tokens,
  name,
}: {
  side: DriftSide;
  tokens: number | null | undefined;
  name: string;
}) {
  const showNode = useUi((s) => s.showNode);
  return (
    <Panel className="dz-vcard" style={kindStyle(side.kind)}>
      <KindIcon kind={side.kind} size={18} title={kindLabel(side.kind)} />
      <button
        type="button"
        className="dz-vcard-name"
        title={`${kindLabel(side.kind)} ${name}: open its page`}
        onClick={() => showNode(side.nodeId)}
      >
        {name}
      </button>
      <span className="dz-vcard-tok">
        {typeof tokens === "number" && (
          <>
            <b className="dz-num">{formatNumber(tokens)}</b>
            <small> tok body</small>
          </>
        )}
      </span>
      <span className="dz-vcard-file">
        <SourceLink location={{ file: side.source.file, line: side.source.range[0] }} />
      </span>
      {/* Shown when the pair stacks (narrow): the two cards are no longer left and right. */}
      <span className="dz-vcard-vendor">{vendorLabel(side.vendor)}</span>
    </Panel>
  );
}

function EmptySlot({
  row,
  vendor,
  name: nameOf,
}: {
  row: PairRow;
  vendor: string;
  name: (side: DriftSide) => string;
}) {
  const name = vendorLabel(vendor);
  const other = row.a ?? row.b;
  const copyOf = useCopy();
  const copy = row.status === "only" && other && copyOf(other, vendor, nameOf(other));
  const open = row.status !== "intended" && row.status !== "noCounterpart";
  return (
    <div
      className="dz-vempty"
      title={
        open
          ? `Port it, pair it under drift.match or mark it single under drift.single in ${CONFIG_FILE}`
          : undefined
      }
      aria-describedby={open ? "dz-vnote" : undefined}
    >
      {row.status === "intended" ? (
        <span>
          Meant for {other ? vendorLabel(other.vendor) : "one vendor"} only (
          <code>drift.single</code>).
        </span>
      ) : row.status === "noCounterpart" ? (
        <span>
          {name} has no{" "}
          {other ? kindLabel(other.kind, { plural: true }).toLowerCase() : "such kind"}: nothing to
          port.
        </span>
      ) : (
        <span>
          No counterpart in {name}.{" "}
          {copy && other && (
            <Button
              kind="secondary"
              size="sm"
              aria-label={`Copy ${nameOf(other)} to ${name}`}
              onClick={copy}
            >
              Copy to {name}
            </Button>
          )}
        </span>
      )}
    </div>
  );
}

/** One vendor or none: nothing to compare; say why and what to do. */
function Alone({ vendors }: { vendors: string[] }) {
  const reload = useReload();
  const showContext = useUi((s) => s.showContext);
  const only = vendors[0];
  return (
    <Page>
      <header className="dz-hero">
        <div className="min-w-0">
          <div className="dz-eyebrow">vendors · side by side</div>
          <h1 tabIndex={-1}>{only ? `Only ${vendorLabel(only)} here` : "No vendor found"}</h1>
        </div>
      </header>
      <EmptyState
        icon="vendors"
        title="Nothing to compare yet"
        hint={
          only ? (
            <>
              Vendors puts the loadouts of two coding agents side by side and shows what is out of
              sync. This repository configures only {vendorLabel(only)}. If your team also uses{" "}
              {only === "codex" ? "Claude Code, add CLAUDE.md" : "Codex, add AGENTS.md"} or the
              other agent's config, then reload.
            </>
          ) : (
            "No agent config was found in this repository: no CLAUDE.md, AGENTS.md or agent folders."
          )
        }
        actions={
          <>
            <Button disabled={reload.isPending} onClick={() => reload.mutate()}>
              {reload.isPending ? "Reloading…" : "Reload config"}
            </Button>
            {only && (
              <Button kind="secondary" onClick={() => showContext({ vendor: only, agent: null })}>
                Open the {vendorLabel(only)} context
              </Button>
            )}
          </>
        }
      />
    </Page>
  );
}
