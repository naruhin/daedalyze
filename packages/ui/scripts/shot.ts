/**
 * Screenshots of the demo build in headless Chrome or Edge, one per route:
 *   pnpm --filter @daedalyze/ui shot [route ...] [--dark] [--size 1400,900] [--scale 0.8] [--query k=v] [--port 4719]
 * Routes: context, item, sessions, session, vendors, map, firstrun, notfound
 * (old tab names still open). Queries add place and demo flags (demo.tsx):
 * `--query node=<id>`, `--query vendor=codex --query session=<id>`,
 * `--query theme=ide`, `--query palette=1`, `--query queue=open`, `--query rail=open`,
 * `--query commands=on` (Live with the commands of its calls),
 * `--query empty=sessions` (nothing imported), `--query sample=dead` (a sample
 * with dead weight, a crossed budget and findings with impact).
 * `--overflow` also prints what sticks out past the right edge of the viewport
 * (content a narrow panel would cut off), outside boxes meant to scroll sideways.
 * `--motion` leaves animations on (else reduced motion is asked for, so that a
 * shot is a still frame); `--after 1500,3000` takes a shot at each of these
 * times after the load, with the time in the name.
 * `--scale 0.8` draws the same page with fewer pixels.
 * Writes to packages/ui/shots/<route>[-<queries>][-<w>x<h>][-dark].png. Builds dist-demo first.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const args = process.argv.slice(2);
const motion = args.includes("--motion");
const dark = args.includes("--dark");
const overflow = args.includes("--overflow");
const sizeAt = args.indexOf("--size");
const size = (sizeAt >= 0 ? args[sizeAt + 1] : undefined) ?? "1400,900";
const extra = args.flatMap((a, i) => (args[i - 1] === "--query" ? [a] : []));
const afterAt = args.indexOf("--after");
const portAt = args.indexOf("--port");
const scaleAt = args.indexOf("--scale");
const scale = scaleAt >= 0 ? Number(args[scaleAt + 1]) : 1;
const port = portAt >= 0 ? Number(args[portAt + 1]) : 4719;
const tabs = args.filter(
  (a, i) =>
    !a.startsWith("--") &&
    !["--size", "--query", "--port", "--after", "--scale"].includes(args[i - 1] ?? ""),
);
// Each port builds into its own directory, so parallel runs do not clash.
const env = { ...process.env, DZ_DEMO_OUT: `dist-demo/${port}` };
const browsers = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];
const browser = browsers.find((b) => existsSync(b));
/** Time after the load for queries, fonts and layout to settle. */
const SETTLE_MS = 1500;
const times = afterAt >= 0 ? (args[afterAt + 1] ?? "").split(",").map(Number) : [SETTLE_MS];
if (!browser) throw new Error("no Chrome or Edge found");

execFileSync(
  process.execPath,
  [join(here, "node_modules/vite/bin/vite.js"), "build", "--config", "vite.demo.config.ts"],
  {
    cwd: here,
    stdio: "inherit",
    env,
  },
);
const preview = spawn(
  process.execPath,
  [
    join(here, "node_modules/vite/bin/vite.js"),
    "preview",
    "--config",
    "vite.demo.config.ts",
    "--port",
    String(port),
    "--strictPort",
    // Several previews of the same package may run at once (one per port).
    "--bypass-lock",
  ],
  { cwd: here, stdio: "ignore", env },
);
// Wait until the preview answers, not a fixed time.
const ready = async () => {
  for (let i = 0; i < 100; i++) {
    if (preview.exitCode !== null) throw new Error(`vite preview exited with ${preview.exitCode}`);
    const ok = await fetch(`http://localhost:${port}/demo.html`).then(
      (r) => r.ok,
      () => false,
    );
    if (ok) return;
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`vite preview did not answer on port ${port}`);
};
mkdirSync(join(here, "shots"), { recursive: true });
// A profile of its own: a running Chrome would otherwise take the call and exit at once.
const profile = mkdtempSync(join(tmpdir(), "dz-shot-"));
const [width, height] = size.split(",").map(Number) as [number, number];

/**
 * The browser is driven over the DevTools protocol, not with --window-size:
 * a window has a minimum width (about 500 px), so a narrower --window-size
 * lays the page out wider and crops it. Device metrics emulation gives the
 * page the exact viewport, as a narrow editor panel does.
 */
const chrome = spawn(
  browser,
  [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    // Explicit both ways: otherwise the shot follows the colour scheme of the OS.
    ...(dark
      ? ["--force-dark-mode", "--blink-settings=preferredColorScheme=0"]
      : ["--blink-settings=preferredColorScheme=1"]),
    "about:blank",
  ],
  { stdio: "ignore" },
);
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The DevTools port the browser picked (it writes it into the profile). */
async function devtoolsPort(): Promise<number> {
  const file = join(profile, "DevToolsActivePort");
  for (let i = 0; i < 100; i++) {
    if (existsSync(file)) {
      const found = Number(readFileSync(file, "utf8").split("\n")[0]);
      if (found > 0) return found;
    }
    await sleep(100);
  }
  throw new Error("the browser did not open its DevTools port");
}

/** A minimal DevTools client of one page: `send` a command, `once` an event. */
async function connect(debugPort: number) {
  let pages: { type: string; webSocketDebuggerUrl: string }[] = [];
  for (let i = 0; i < 50 && !pages.some((p) => p.type === "page"); i++) {
    pages = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then(
      (r) => r.json() as Promise<typeof pages>,
      () => [],
    );
    if (!pages.some((p) => p.type === "page")) await sleep(100);
  }
  const page = pages.find((p) => p.type === "page");
  if (!page) throw new Error("no page in the browser");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.addEventListener("open", done);
    socket.addEventListener("error", fail);
  });
  let id = 0;
  const replies = new Map<number, (result: Record<string, unknown>) => void>();
  const events = new Map<string, () => void>();
  socket.addEventListener("message", (m) => {
    const msg = JSON.parse(String(m.data)) as {
      id?: number;
      method?: string;
      result?: Record<string, unknown>;
    };
    if (msg.id !== undefined) replies.get(msg.id)?.(msg.result ?? {});
    else if (msg.method) events.get(msg.method)?.();
  });
  return {
    send: (method: string, params: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((done) => {
        const n = ++id;
        replies.set(n, done);
        socket.send(JSON.stringify({ id: n, method, params }));
      }),
    once: (method: string) => new Promise<void>((done) => events.set(method, done)),
    close: () => socket.close(),
  };
}

/**
 * Runs in the page: elements whose right edge passes the viewport, outside
 * any box that scrolls sideways on purpose (overflow-x auto or scroll, other
 * than the page columns). Outermost offenders only, at most 12.
 */
function findOverflow(): string[] {
  const limit = window.innerWidth + 1;
  const page = new Set([
    ...document.querySelectorAll(".dz-page, .dz-center, .dz-main, .dz-rail, .dz-queue-rail"),
  ]);
  const scrolls = (el: Element) => {
    if (page.has(el) || el === document.body || el === document.documentElement) return false;
    const x = getComputedStyle(el).overflowX;
    return x === "auto" || x === "scroll" || x === "hidden" || x === "clip";
  };
  const name = (el: Element) =>
    `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${[...el.classList]
      .slice(0, 3)
      .map((c) => `.${c}`)
      .join("")}`;
  const out: string[] = [];
  const walk = (el: Element) => {
    if (out.length >= 12) return;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || style.position === "fixed") {
      return;
    }
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.right > limit) {
      out.push(`${name(el)} right=${Math.round(r.right)} width=${Math.round(r.width)}`);
      return;
    }
    if (scrolls(el)) return;
    for (const child of el.children) walk(child);
  };
  for (const child of document.body.children) walk(child);
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) out.unshift(`page scrollWidth=${doc.scrollWidth}`);
  return out;
}

try {
  await ready();
  const page = await connect(await devtoolsPort());
  await page.send("Page.enable");
  await page.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: scale,
    mobile: false,
  });
  await page.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
      // Entry animations end in a still frame.
      { name: "prefers-reduced-motion", value: motion ? "no-preference" : "reduce" },
    ],
  });
  for (const tab of tabs.length > 0 ? tabs : ["context", "sessions", "vendors", "map"]) {
    const query = new URLSearchParams({ route: tab });
    for (const kv of extra) {
      const at = kv.indexOf("=");
      const [k, v] = [kv.slice(0, at), kv.slice(at + 1)];
      if (at > 0 && v) query.set(k, v);
    }
    const queries = extra.map((e) => `-${e.replace(/[^a-z0-9]+/gi, "_")}`).join("");
    const sized = size === "1400,900" ? "" : `-${size.replace(",", "x")}`;
    const fileAt = (ms: number) => {
      const time = afterAt >= 0 ? `-${ms}ms` : "";
      return join(here, "shots", `${tab}${queries}${sized}${dark ? "-dark" : ""}${time}.png`);
    };
    for (const ms of times) rmSync(fileAt(ms), { force: true });
    const loaded = page.once("Page.loadEventFired");
    await page.send("Page.navigate", { url: `http://localhost:${port}/demo.html?${query}` });
    await loaded;
    // The demo answers at once; the time lets queries, fonts and layout settle.
    await page.send("Runtime.evaluate", { expression: "document.fonts.ready", awaitPromise: true });
    const from = Date.now();
    for (const ms of times) {
      await sleep(Math.max(0, from + ms - Date.now()));
      const shot = await page.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(fileAt(ms), Buffer.from(String(shot.data), "base64"));
      console.log(fileAt(ms));
    }
    if (overflow) {
      const found = await page.send("Runtime.evaluate", {
        expression: `(${findOverflow.toString()})()`,
        returnByValue: true,
      });
      const lines = (found.result as { value?: string[] } | undefined)?.value ?? [];
      console.log(lines.length ? `  overflow:\n    ${lines.join("\n    ")}` : "  overflow: none");
    }
  }
  page.close();
} finally {
  chrome.kill();
  preview.kill();
  await sleep(300);
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
