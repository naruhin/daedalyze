/**
 * The context line of one history row: the main agent's largest context per
 * bucket (`SessionStats.sparkline`) as a thin line, without an area fill,
 * over a faint baseline at 0. Every row shares one log scale whose top is `top` (the largest peak
 * listed), so a session of 4 tokens and one of 5,000 differ at a glance.
 * Dots mark the points when there are 12 or fewer; a red dashed tick at the
 * right end says the session was compacted (the stats give no position).
 */

/** Points drawn as dots up to this many. */
const MAX_DOTS = 12;

const logOf = (v: number) => Math.log10(1 + Math.max(0, v));

export function ContextSpark({
  points,
  top,
  compactions = 0,
  width = 112,
  height = 32,
}: {
  points: readonly (number | null)[];
  /** The top of the scale shared by the rows (tokens). */
  top: number;
  compactions?: number;
  width?: number;
  height?: number;
}) {
  const left = 2;
  const right = compactions > 0 ? 9 : 2;
  const base = height - 2;
  const scale = logOf(Math.max(top, ...points.map((p) => p ?? 0), 1));
  const span = width - left - right;
  const n = points.length;
  const xAt = (k: number) => left + (n <= 1 ? span / 2 : (k / (n - 1)) * span);
  const yAt = (v: number) => base - (logOf(v) / scale) * (base - 3);

  const runs: { k: number; v: number }[][] = [];
  let run: { k: number; v: number }[] = [];
  points.forEach((v, k) => {
    if (v === null) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push({ k, v });
  });
  if (run.length) runs.push(run);
  const shown = runs.flat();
  const line = (r: { k: number; v: number }[]) =>
    r.map((p, i) => `${i ? "L" : "M"}${xAt(p.k).toFixed(1)},${yAt(p.v).toFixed(1)}`).join("");

  return (
    <svg
      className="dz-spark sx-spark"
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      aria-hidden="true"
    >
      <line className="sx-spark-base" x1={left} x2={width - right} y1={base} y2={base} />
      {runs.map((r) =>
        r.length > 1 ? (
          <path key={`l${r[0]?.k}`} className="dz-spark-line sx-spark-line" d={line(r)} />
        ) : null,
      )}
      {(shown.length <= MAX_DOTS ? shown : runs.filter((r) => r.length === 1).flat()).map((p) => (
        <circle key={`d${p.k}`} className="sx-spark-dot" cx={xAt(p.k)} cy={yAt(p.v)} r={1.9} />
      ))}
      {compactions > 0 && (
        <line
          className="sx-spark-cut"
          data-testid="spark-compaction"
          x1={width - 3}
          x2={width - 3}
          y1={1}
          y2={height - 1}
        />
      )}
    </svg>
  );
}
