/** A point of a sparkline: `x` in any unit (time, call number), `y` a value or `null` (a gap). */
export interface SparkPoint {
  x: number;
  y: number | null;
}

/**
 * A small SVG line, as in the session history rows. Props:
 * - `points`: `SparkPoint[]`, or plain numbers (x = index); `null` breaks the line.
 * - `width` / `height` in px (default 90 × 28).
 * - `marks`: x positions of red dashed verticals (compactions).
 * - `dots`: points drawn as small dots in `dotColor` (subagent calls).
 * - `max`: the top of the scale (default: the highest value).
 * - `color`: the line (default the accent red); the area under it is a 13 % tint.
 * - `label`: an accessible name; without it the sparkline is decorative.
 */
export function Sparkline({
  points,
  width = 90,
  height = 28,
  marks = [],
  dots = [],
  dotColor = "var(--dz-kind-agent)",
  max,
  color = "var(--dz-accent)",
  label,
  className = "",
}: {
  points: readonly (SparkPoint | number | null)[];
  width?: number;
  height?: number;
  marks?: readonly number[];
  dots?: readonly SparkPoint[];
  dotColor?: string;
  max?: number;
  color?: string;
  label?: string;
  className?: string;
}) {
  const pts: SparkPoint[] = points.map((p, i) =>
    typeof p === "number" || p === null ? { x: i, y: p } : p,
  );
  const xs = [...pts.map((p) => p.x), ...marks, ...dots.map((d) => d.x)];
  const x0 = xs.length ? Math.min(...xs) : 0;
  const x1 = xs.length ? Math.max(...xs) : 1;
  const top = Math.max(max ?? 0, ...pts.map((p) => p.y ?? 0), ...dots.map((d) => d.y ?? 0), 1);
  const xAt = (x: number) => 2 + ((x - x0) / Math.max(x1 - x0, 1)) * (width - 4);
  const yAt = (y: number) => height - 2 - (y / top) * (height - 6);
  // Runs of points without a gap: one path each.
  const runs: SparkPoint[][] = [];
  let run: SparkPoint[] = [];
  for (const p of pts) {
    if (p.y === null) {
      if (run.length) runs.push(run);
      run = [];
    } else run.push(p);
  }
  if (run.length) runs.push(run);
  const line = (r: SparkPoint[]) =>
    r.map((p, i) => `${i ? "L" : "M"}${xAt(p.x).toFixed(1)},${yAt(p.y ?? 0).toFixed(1)}`).join("");
  const area = (r: SparkPoint[]) => {
    const first = r[0];
    const last = r.at(-1);
    if (!first || !last) return "";
    return `${line(r)}L${xAt(last.x).toFixed(1)},${height}L${xAt(first.x).toFixed(1)},${height}Z`;
  };
  return (
    <svg
      className={`dz-spark ${className}`}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {runs.map((r) => (
        <path
          key={`a${r[0]?.x}`}
          d={area(r)}
          fill={`color-mix(in srgb, ${color} 13%, transparent)`}
        />
      ))}
      {runs.map((r) => (
        <path
          key={`l${r[0]?.x}`}
          className="dz-spark-line"
          d={line(r)}
          fill="none"
          stroke={color}
          strokeWidth={1.6}
        />
      ))}
      {marks.map((m) => (
        <line
          key={`m${m}`}
          x1={xAt(m)}
          x2={xAt(m)}
          y1={0}
          y2={height}
          stroke="var(--dz-accent)"
          strokeWidth={1.5}
          strokeDasharray="2 2"
        />
      ))}
      {dots.map((d) =>
        d.y === null ? null : (
          <circle key={`d${d.x}-${d.y}`} cx={xAt(d.x)} cy={yAt(d.y)} r={1.8} fill={dotColor} />
        ),
      )}
    </svg>
  );
}
