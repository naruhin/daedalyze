/**
 * The bar under the canvas: play, pause, step from one moment worth a look to
 * the next, and drag to any other. Long waits are cut short on it, so its
 * length is not that of the session; the time of the log stands next to it.
 */
import { type CSSProperties, useMemo } from "react";
import { FIELD } from "../../components.tsx";
import { Button } from "../../ui/index.ts";
import { type MomentKind, type Player, type Reel, SPEEDS } from "./player.ts";
import { clock } from "./text.ts";

const MOMENT: Record<MomentKind, string> = {
  prompt: "prompt",
  error: "failure",
  denied: "denied call",
  compacted: "compaction",
  hint: "hint",
};
/** Marks along the bar; of several at one place the worst is drawn. */
const MARKS = 160;
const WORST: MomentKind[] = ["hint", "error", "compacted", "denied", "prompt"];

/** Place and kind of the marks, as a part of the bar. */
export function marksOf(reel: Reel): { at: number; kind: MomentKind }[] {
  const marks = new Map<number, MomentKind>();
  if (reel.length === 0) return [];
  for (const { at, kind } of reel.moments) {
    const slot = Math.round((at / reel.length) * MARKS);
    const there = marks.get(slot);
    if (!there || WORST.indexOf(kind) < WORST.indexOf(there)) marks.set(slot, kind);
  }
  return [...marks].map(([slot, kind]) => ({ at: slot / MARKS, kind }));
}

/** Minutes and seconds, with hours only where there are any. */
export function playTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:${two(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${two(s % 60)}`;
}

export function PlayerBar({ player }: { player: Player }) {
  const { reel, edge, playing, speed } = player;
  const running = player.feed.session?.running ?? false;
  const marks = useMemo(() => marksOf(reel), [reel]);
  if (reel.events.length === 0) return null;
  const place = edge ? reel.length : player.place;
  const goes = playing || (edge && running);
  const ended = !running && place >= reel.length;
  const time = clock(new Date(edge && running ? Date.now() : player.clock()).toISOString());
  const at = `${playTime(place)} of ${playTime(reel.length)}`;
  return (
    <section className="lv-player" aria-label="Playback">
      <Button
        kind={goes ? "secondary" : "primary"}
        size="sm"
        className="lv-play"
        onClick={() => (goes ? player.pause() : player.play())}
      >
        {goes ? "Pause" : ended ? "Play again" : "Play"}
      </Button>
      <span className="lv-steps">
        <Button
          kind="secondary"
          size="sm"
          title="To the last prompt, failure, compaction or hint"
          aria-label="Previous moment"
          onClick={() => player.jump(-1)}
        >
          ‹
        </Button>
        <Button
          kind="secondary"
          size="sm"
          title="To the next prompt, failure, compaction or hint"
          aria-label="Next moment"
          disabled={place >= reel.length}
          onClick={() => player.jump(1)}
        >
          ›
        </Button>
      </span>
      <span className="lv-track">
        <span className="lv-marks" aria-hidden="true">
          {marks.map((m) => (
            <i
              key={m.at}
              data-kind={m.kind}
              title={MOMENT[m.kind]}
              style={{ left: `${m.at * 100}%` }}
            />
          ))}
        </span>
        <input
          type="range"
          min={0}
          max={reel.length}
          step={Math.min(1000, Math.max(reel.length, 1))}
          value={place}
          aria-label="Moment of the session"
          aria-valuetext={`${at}, ${time}`}
          style={{ "--at": `${(place / Math.max(reel.length, 1)) * 100}%` } as CSSProperties}
          onChange={(e) => player.seek(Number(e.target.value))}
        />
      </span>
      <span className="lv-time" title="Time of the log; waits longer than 3 seconds are cut short">
        <b>{time}</b> <small>{at.replace(" of ", " / ")}</small>
      </span>
      <select
        className={FIELD}
        aria-label="Speed"
        value={speed}
        onChange={(e) => player.setSpeed(Number(e.target.value))}
      >
        {SPEEDS.map((s) => (
          <option key={s} value={s}>
            {s}×
          </option>
        ))}
      </select>
      {running && (
        <Button
          kind={edge ? "secondary" : "primary"}
          size="sm"
          aria-pressed={edge}
          disabled={edge}
          onClick={() => player.toEdge()}
        >
          Live
        </Button>
      )}
    </section>
  );
}
