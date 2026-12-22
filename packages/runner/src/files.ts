import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { stringify } from "yaml";
import { SCENARIOS_DIR } from "./dataset.ts";

/** Writing scenario files: names, paths and YAML. */

const CYRILLIC: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
  і: "i",
  ї: "yi",
  є: "ye",
  ґ: "g",
};

/** A scenario name from the first words of a prompt: `fix-the-failing-login-test`. */
export function slugOf(text: string, words = 6): string {
  const latin = [...text.toLowerCase()].map((c) => CYRILLIC[c] ?? c).join("");
  const slug = latin
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .slice(0, words)
    .join("-")
    .slice(0, 48)
    .replace(/-+$/, "");
  return slug || "prompt";
}

/** `name`, or `name-2`, `name-3`, ... if taken; adds the result to `taken`. */
export function uniqueName(name: string, taken: Set<string>): string {
  let candidate = name;
  for (let n = 2; taken.has(candidate); n++) candidate = `${name}-${n}`;
  taken.add(candidate);
  return candidate;
}

/** Repo-relative path of a scenario file. */
export function scenarioPath(dataset: string, name: string): string {
  return dataset === "default"
    ? posix.join(SCENARIOS_DIR, `${name}.yaml`)
    : posix.join(SCENARIOS_DIR, dataset, `${name}.yaml`);
}

/** Dataset names become directories: keep them to one safe path segment each. */
export function validDatasetName(name: string): boolean {
  return /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/i.test(name) && !name.includes("..");
}

/** YAML of one scenario, with an optional comment on top. Long prompts become block scalars. */
export function scenarioYaml(data: Record<string, unknown>, comment?: string): string {
  const body = stringify(data, { lineWidth: 100, blockQuote: "literal" });
  const head = comment
    ? `${comment
        .split("\n")
        .map((l) => `# ${l}`.trimEnd())
        .join("\n")}\n`
    : "";
  return head + body;
}

/** Writes a new file under the repository; refuses to overwrite unless told to. */
export async function writeNew(
  root: string,
  rel: string,
  text: string,
  overwrite = false,
): Promise<"written" | "exists"> {
  const path = join(root, rel);
  if (!overwrite && existsSync(path)) return "exists";
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return "written";
}
