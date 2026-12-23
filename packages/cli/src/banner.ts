/** The logo for the terminal: the mark in two reds, the name beside it. */
import type { Paint, Tone } from "./style.ts";

type Row = [tone: Tone, text: string][];

const LARGE: Row[] = [
  [
    ["mark", "    /|      |\\    "],
    ["plain", "  "],
    ["bold", "    ____                 __      __"],
  ],
  [
    ["mark", "   / /  "],
    ["core", "/\\"],
    ["mark", "  \\ \\   "],
    ["plain", "  "],
    ["bold", "   / __ \\____ ____  ____/ /___ _/ /_  ______  ___"],
  ],
  [
    ["mark", "  / /  "],
    ["core", "/  \\"],
    ["mark", "  \\ \\  "],
    ["plain", "  "],
    ["bold", "  / / / / __ `/ _ \\/ __  / __ `/ / / / /_  / / _ \\"],
  ],
  [
    ["mark", " < <  "],
    ["core", "<    >"],
    ["mark", "  > > "],
    ["plain", "  "],
    ["bold", " / /_/ / /_/ /  __/ /_/ / /_/ / / /_/ / / /_/  __/"],
  ],
  [
    ["mark", "  \\ \\  "],
    ["core", "\\  /"],
    ["mark", "  / /  "],
    ["plain", "  "],
    ["bold", "/_____/\\__,_/\\___/\\__,_/\\__,_/_/\\__, / /___/\\___/"],
  ],
  [
    ["mark", "   \\ \\  "],
    ["core", "\\/"],
    ["mark", "  / /   "],
    ["plain", "  "],
    ["bold", "                               /____/"],
  ],
  [
    ["mark", "    \\|      |/    "],
    ["plain", "  "],
    ["dim", " Harness DevTools"],
  ],
];

const COMPACT: Row[] = [
  [
    ["mark", " //  "],
    ["core", "/\\"],
    ["mark", "  \\\\ "],
  ],
  [
    ["mark", "<<  "],
    ["core", "<  >"],
    ["mark", "  >>"],
    ["plain", "  "],
    ["bold", "Daedalyze"],
  ],
  [
    ["mark", " \\\\  "],
    ["core", "\\/"],
    ["mark", "  // "],
    ["plain", "  "],
    ["dim", "Harness DevTools"],
  ],
];

const widthOf = (rows: readonly Row[]): number =>
  Math.max(...rows.map((row) => row.reduce((sum, [, text]) => sum + text.length, 0)));

/** The largest logo that fits; none in a very narrow terminal. */
export function banner(columns: number, paint: Paint): string[] {
  const rows = [LARGE, COMPACT].find((logo) => widthOf(logo) < columns);
  if (!rows) return [];
  return rows.map((row) =>
    row
      .map(([tone, text]) => paint(tone, text))
      .join("")
      .trimEnd(),
  );
}
