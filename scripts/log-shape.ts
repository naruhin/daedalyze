/**
 * Structure of a vendor session log, without its content: for a bug report
 * when an importer misreads a new log format.
 *
 *   pnpm tsx scripts/log-shape.ts <file.jsonl | session id> [--home <dir>]
 *
 * A session id (or its prefix) is looked up among Codex rollouts
 * (`~/.codex/sessions`) and Claude Code logs (`~/.claude/projects`).
 *
 * Prints, per kind of line (`type`, `payload.type`, `payload.role`,
 * `payload.item.type`, `message.role`): how many lines and the names of their fields. Values are
 * never printed, except the vendor version, originator and source of the
 * session header. Safe to paste into an issue.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const homeAt = args.indexOf("--home");
const home = homeAt >= 0 ? (args[homeAt + 1] ?? homedir()) : homedir();
const target = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--home");
if (!target) {
  console.error("usage: pnpm tsx scripts/log-shape.ts <file.jsonl | session id> [--home <dir>]");
  process.exit(2);
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const word = (v: unknown) =>
  typeof v === "string" && /^[A-Za-z0-9_.:-]{1,48}$/.test(v) ? v : undefined;

function find(dir: string, id: string, depth = 0): string | undefined {
  if (depth > 5) return undefined;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return undefined;
  }
  for (const name of names) {
    const path = join(dir, name);
    if (name.endsWith(".jsonl") && name.includes(id)) return path;
    if (!name.includes(".") && statSync(path).isDirectory()) {
      const hit = find(path, id, depth + 1);
      if (hit) return hit;
    }
  }
  return undefined;
}

const file = target.endsWith(".jsonl")
  ? target
  : (find(join(home, ".codex", "sessions"), target) ??
    find(join(home, ".claude", "projects"), target));
if (!file) {
  console.error(`no session log found for ${target}`);
  process.exit(1);
}

const kinds = new Map<string, { lines: number; fields: Set<string> }>();
let header: Json | undefined;
let bad = 0;
for (const line of readFileSync(file, "utf8").split("\n")) {
  if (!line.trim()) continue;
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    bad += 1;
    continue;
  }
  if (!isObj(entry)) continue;
  const payload = isObj(entry.payload) ? entry.payload : undefined;
  const message = isObj(entry.message) ? entry.message : undefined;
  const item = isObj(payload?.item) ? payload.item : undefined;
  if (entry.type === "session_meta" && payload) header ??= payload;
  const kind = [
    word(entry.type) ?? "?",
    word(payload?.type),
    payload?.role !== undefined ? `role=${word(payload.role) ?? "?"}` : undefined,
    item?.type !== undefined ? `item=${word(item.type) ?? "?"}` : undefined,
    item?.role !== undefined ? `item.role=${word(item.role) ?? "?"}` : undefined,
    message?.role !== undefined ? `message.role=${word(message.role) ?? "?"}` : undefined,
  ]
    .filter(Boolean)
    .join(" / ");
  const k = kinds.get(kind) ?? { lines: 0, fields: new Set<string>() };
  k.lines += 1;
  for (const key of Object.keys(entry)) k.fields.add(key);
  for (const key of Object.keys(payload ?? {})) k.fields.add(`payload.${key}`);
  for (const key of Object.keys(item ?? {})) k.fields.add(`payload.item.${key}`);
  kinds.set(kind, k);
}

const source = header?.source;
console.log(`version: ${word(header?.cli_version) ?? "-"}`);
console.log(`originator: ${word(header?.originator) ?? "-"}`);
console.log(
  `source: ${isObj(source) ? `{${Object.keys(source).join(", ")}}` : (word(source) ?? "-")}`,
);
if (bad > 0) console.log(`unparsed lines: ${bad}`);
for (const [kind, k] of [...kinds].sort((a, b) => b[1].lines - a[1].lines)) {
  console.log(`${String(k.lines).padStart(5)}  ${kind}`);
  console.log(`       ${[...k.fields].sort().join(", ")}`);
}
