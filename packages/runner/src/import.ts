import { parse as parseYaml } from "yaml";
import type { Diagnostic } from "./dataset.ts";
import { slugOf, uniqueName } from "./files.ts";
import { normalizeScenario, Scenario } from "./scenario.ts";

/**
 * `daedalyze dataset import`: scenarios from a JSONL or CSV file.
 *
 * JSONL: one scenario per line, in the fields of a scenario file.
 *
 * CSV: a header row, then one scenario per row. Columns `name`, `prompt`,
 * `description`, `fixture`, `model` are text; `vendors`, `tags`,
 * `allowed_tools`, `disallowed_tools` are lists separated by `;`; `runs`,
 * `max_turns`, `timeout_seconds`, `max_cost_usd` are numbers. A column named
 * after a grader (`skill_invoked`, `agent_spawned`, `hook_fired`,
 * `instruction_loaded`, `tool_used`, `rule`, `regex`, `file_exists`, `judge`)
 * adds one grader per `;`-separated value; `not_<grader>` adds its negation.
 * An `expect` column holds a YAML or JSON list of graders as in a file.
 */

export interface ImportRecord {
  /** 1-based line in the source file where the record starts. */
  line: number;
  /** Fields of a scenario file, as written to disk. */
  data: Record<string, unknown>;
}

export interface ScenarioImport {
  records: ImportRecord[];
  diagnostics: Diagnostic[];
}

const LIST_COLUMNS = new Set(["vendors", "tags", "allowed_tools", "disallowed_tools"]);
const NUMBER_COLUMNS = new Set(["runs", "max_turns", "timeout_seconds", "max_cost_usd"]);
const TEXT_COLUMNS = new Set(["name", "prompt", "description", "fixture", "model"]);
const GRADER_COLUMNS = new Set([
  "skill_invoked",
  "agent_spawned",
  "hook_fired",
  "instruction_loaded",
  "tool_used",
  "rule",
  "regex",
  "file_exists",
  "judge",
  "llm",
]);

const splitList = (cell: string) =>
  cell
    .split(";")
    .map((v) => v.trim())
    .filter(Boolean);

/** RFC 4180 rows with the line each starts on; quoted cells may span lines. */
export function parseCsv(text: string): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  const src = text.replace(/^\uFEFF/, "");
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  let touched = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i] as string;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === "\n") line++;
        cell += c;
      }
      continue;
    }
    if (c === '"' && cell === "") {
      quoted = true;
      touched = true;
    } else if (c === ",") {
      cells.push(cell);
      cell = "";
      touched = true;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      cells.push(cell);
      if (touched || cells.some((v) => v !== "")) rows.push({ line: start, cells });
      cells = [];
      cell = "";
      touched = false;
      line++;
      start = line;
    } else {
      cell += c;
      touched = true;
    }
  }
  if (touched || cell !== "") {
    cells.push(cell);
    rows.push({ line: start, cells });
  }
  return rows;
}

function csvRecords(file: string, text: string): ScenarioImport {
  const rows = parseCsv(text);
  const diagnostics: Diagnostic[] = [];
  const header = rows.shift();
  if (!header) return { records: [], diagnostics };
  const columns = header.cells.map((c) => c.trim().toLowerCase());
  const known = (c: string) =>
    LIST_COLUMNS.has(c) ||
    NUMBER_COLUMNS.has(c) ||
    TEXT_COLUMNS.has(c) ||
    GRADER_COLUMNS.has(c) ||
    GRADER_COLUMNS.has(c.replace(/^not_/, "")) ||
    c === "expect";
  const unknown = columns.filter((c) => c !== "" && !known(c));
  if (unknown.length > 0) {
    diagnostics.push({
      level: "error",
      file,
      line: header.line,
      message: `unknown column${unknown.length > 1 ? "s" : ""} ${unknown.join(", ")}`,
    });
    return { records: [], diagnostics };
  }
  if (!columns.includes("prompt")) {
    diagnostics.push({ level: "error", file, line: header.line, message: "no prompt column" });
    return { records: [], diagnostics };
  }
  const records: ImportRecord[] = [];
  for (const row of rows) {
    const data: Record<string, unknown> = {};
    const expect: unknown[] = [];
    let bad = false;
    columns.forEach((column, i) => {
      const cell = (row.cells[i] ?? "").trim();
      if (column === "" || cell === "") return;
      if (TEXT_COLUMNS.has(column)) data[column] = column === "prompt" ? row.cells[i] : cell;
      else if (LIST_COLUMNS.has(column)) data[column] = splitList(cell);
      else if (NUMBER_COLUMNS.has(column)) {
        const n = Number(cell);
        data[column] = Number.isFinite(n) ? n : cell;
      } else if (column === "expect") {
        try {
          const list = parseYaml(cell);
          if (Array.isArray(list)) expect.push(...list);
          else expect.push(list);
        } catch (error) {
          diagnostics.push({
            level: "error",
            file,
            line: row.line,
            path: "expect",
            message: `invalid YAML: ${(error as Error).message.split("\n")[0]}`,
          });
          bad = true;
        }
      } else {
        const negated = column.startsWith("not_");
        const type = negated ? column.slice(4) : column;
        // A judge rubric may contain `;`: one grader per cell.
        const values = type === "judge" || type === "llm" ? [cell] : splitList(cell);
        for (const value of values) {
          const entry = { [type]: value };
          expect.push(negated ? { not: entry } : entry);
        }
      }
    });
    if (bad) continue;
    if (expect.length > 0) data.expect = expect;
    records.push({ line: row.line, data });
  }
  return { records, diagnostics };
}

function jsonlRecords(file: string, text: string): ScenarioImport {
  const records: ImportRecord[] = [];
  const diagnostics: Diagnostic[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    if (raw.trim() === "") return;
    try {
      const data = JSON.parse(raw);
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        diagnostics.push({ level: "error", file, line: i + 1, message: "not a JSON object" });
      } else {
        records.push({ line: i + 1, data });
      }
    } catch (error) {
      diagnostics.push({
        level: "error",
        file,
        line: i + 1,
        message: `invalid JSON: ${(error as Error).message}`,
      });
    }
  });
  return { records, diagnostics };
}

/**
 * Reads the records of an import file and validates each as a scenario.
 * Records without a name are named after their prompt; names are made unique
 * against `taken` (names already in the target dataset).
 */
export function importScenarios(
  file: string,
  text: string,
  taken: ReadonlySet<string> = new Set(),
): ScenarioImport {
  const format = /\.csv$/i.test(file) ? "csv" : "jsonl";
  const read = format === "csv" ? csvRecords(file, text) : jsonlRecords(file, text);
  const names = new Set(taken);
  const records: ImportRecord[] = [];
  for (const record of read.records) {
    const prompt = typeof record.data.prompt === "string" ? record.data.prompt : "";
    const given = typeof record.data.name === "string" ? record.data.name : undefined;
    if (given !== undefined && names.has(given)) {
      read.diagnostics.push({
        level: "error",
        file,
        line: record.line,
        path: "name",
        message: `scenario ${given} already exists in the dataset`,
      });
      continue;
    }
    const name = given ?? uniqueName(slugOf(prompt), names);
    if (given !== undefined) names.add(given);
    const data = { name, ...record.data };
    const result = Scenario.safeParse(normalizeScenario(data, name));
    if (!result.success) {
      for (const issue of result.error.issues) {
        read.diagnostics.push({
          level: "error",
          file,
          line: record.line,
          ...(issue.path.length > 0 ? { path: issue.path.map(String).join(".") } : {}),
          message: issue.message,
        });
      }
      continue;
    }
    records.push({ line: record.line, data });
  }
  return { records, diagnostics: read.diagnostics };
}
