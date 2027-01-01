/** How large something is drawn, by calls: every tenfold is one step of `step`. */
export const sizeBy = (calls: number, least: number, step: number): number =>
  least + Math.min(Math.log10(calls + 1), 3.5) * step;

/** An agent of which nothing is known has the size of one with some calls. */
export const agentSize = (calls: number | undefined): number =>
  calls === undefined ? 0.85 : sizeBy(calls, 0.62, 0.13);

/** Places for the components of a session on the map: each one keeps its own while it is shown. */
export class Slots {
  private readonly taken = new Map<string, Map<string, number>>();
  private readonly count: number;

  constructor(count: number) {
    this.count = count;
  }

  /** Forgets the sessions that are not among these. */
  keep(sessions: ReadonlySet<string>): void {
    for (const key of this.taken.keys()) if (!sessions.has(key)) this.taken.delete(key);
  }

  /** The place of each component; a new one gets the first that is free, or -1 without any. */
  of(session: string, crew: readonly { key: string }[]): number[] {
    const known = this.taken.get(session) ?? new Map<string, number>();
    this.taken.set(session, known);
    const now = new Set(crew.map((m) => m.key));
    for (const key of known.keys()) if (!now.has(key)) known.delete(key);
    return crew.map(({ key }) => {
      const free = known.get(key) ?? this.free(new Set(known.values()));
      if (free >= 0) known.set(key, free);
      return free;
    });
  }

  private free(taken: ReadonlySet<number>): number {
    for (let n = 0; n < this.count; n++) if (!taken.has(n)) return n;
    return -1;
  }
}
