/**
 * Hand-drawn line icons of the Loadout concept (inline SVG, no icon set, no
 * network). `currentColor` strokes: colour them with `color` or `--k`.
 */

const PATHS: Record<string, string[]> = {
  instruction: ["M6 3h9l4 4v14H6z", "M15 3v4h4", "M9 11h7M9 14h7M9 17h5"],
  rule: ["M4 6h2M9 6h11M4 12h2M9 12h11M4 18h2M9 18h7"],
  document: ["M6 3h9l4 4v14H6z", "M15 3v4h4"],
  skill: ["M12 2l7 10-7 10-7-10z", "M12 7.5l3 4.5-3 4.5-3-4.5z"],
  command: ["M4 6l6 6-6 6", "M12 18h8"],
  agent: ["M12 2l8 4.6v9.2L12 20.4 4 15.8V6.6z", "M9 10.5h.01M15 10.5h.01", "M9 14.5h6"],
  hook: ["M15 3v10a5 5 0 0 1-10 0v-2", "M3 13l2-2 2 2"],
  mcpServer: ["M9 2v5M15 2v5", "M6 7h12v4a6 6 0 0 1-12 0z", "M12 17v5"],
  plugin: ["M4 8h4a2 2 0 1 1 4 0h4v4a2 2 0 1 1 0 4v4H4z"],
  tool: ["M14 6l4 4-8 8H6v-4z", "M12 8l4 4"],
  permission: ["M6 11h12v10H6z", "M9 11V8a3 3 0 0 1 6 0v3"],
  search: ["M11 5a6 6 0 1 1 0 12 6 6 0 0 1 0-12z", "M20 20l-4.5-4.5"],
  back: ["M15 5l-7 7 7 7"],
  forward: ["M9 5l7 7-7 7"],
  x: ["M6 6l12 12M18 6L6 18"],
  file: ["M6 3h8l4 4v14H6z", "M14 3v4h4"],
  ghost: ["M6 20V10a6 6 0 0 1 12 0v10l-2-2-2 2-2-2-2 2-2-2z", "M10 10h.01M14 10h.01"],
  pin: ["M9 3h6l-1 7 4 4H6l4-4z", "M12 14v7"],
  session: ["M4 18l5-6 4 3 7-9", "M4 4v16h16"],
  screen: ["M3 5h18v12H3z", "M8 21h8"],
  finding: ["M12 3l9 16H3z", "M12 10v4M12 17h.01"],
  action: ["M13 2L4 14h7l-1 8 9-12h-7z"],
  import: ["M12 3v12", "M7 10l5 5 5-5", "M4 21h16"],
  reload: ["M20 11a8 8 0 1 0-2.3 5.7", "M20 4v7h-7"],
  theme: ["M12 3a9 9 0 1 0 0 18z", "M12 3a9 9 0 0 1 0 18"],
  keyboard: ["M3 7h18v10H3z", "M7 11h.01M11 11h.01M15 11h.01M7 14h10"],
  queue: ["M4 6h16M4 12h16M4 18h10"],
  help: [
    "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
    "M9.5 9.5a2.5 2.5 0 1 1 3.6 2.3c-.8.4-1.1.9-1.1 1.7",
    "M12 16.5h.01",
  ],
  menu: ["M4 7h16M4 12h16M4 17h16"],
  settings: ["M4 7h9M17 7h3M4 17h3M11 17h9", "M15 5v4M9 15v4"],
  map: ["M4 6h4v4H4zM16 4h4v4h-4zM16 16h4v4h-4z", "M8 8l8-2M8 8l8 10"],
  structure: ["M3 4h6v5H3z", "M15 3h6v5h-6zM15 16h6v5h-6z", "M9 6.5h6M12 6.5v12h3"],
  live: ["M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z", "M6 6a8.5 8.5 0 0 0 0 12M18 6a8.5 8.5 0 0 1 0 12"],
  vendors: ["M4 5h7v14H4zM13 5h7v14h-7z"],
};

/** The strokes of an icon on its 24×24 grid, for drawing on a canvas. */
export const iconPaths = (name: string): readonly string[] => PATHS[name] ?? PATHS.document ?? [];

export type IconName = keyof typeof PATHS | string;

/**
 * A line icon. Props: `name` (a kind such as `skill`, or `search`, `back`,
 * `x`, `file`, `ghost`, `session`, `screen`, `finding`, `action`, `import`,
 * `reload`, `theme`, `settings`, `keyboard`, `queue`, `map`, `vendors`), `size` in px
 * (default 18), `title` to give it an accessible name (else aria-hidden).
 */
export function Icon({
  name,
  size = 18,
  title,
  className = "",
}: {
  name: IconName;
  size?: number;
  title?: string;
  className?: string;
}) {
  const paths = PATHS[name] ?? PATHS.document ?? [];
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`flex-none ${className}`}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
    >
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

/** The Daedalyze mark: two red blades around a core (docs/assets). Decorative. */
export function Mark({ size = 26 }: { size?: number }) {
  return (
    <svg className="dz-mark" width={size} height={size} viewBox="0 0 256 256" aria-hidden="true">
      <path
        className="dz-mark-blades"
        d="M106 16L14 128L106 240L70 128ZM150 16L242 128L150 240L186 128Z"
      />
      <path className="dz-mark-core" d="M128 58L150 128L128 198L106 128Z" />
    </svg>
  );
}
