import { type Json, parseFrontmatter } from "@daedalyze/adapter-kit";

export {
  isRecord,
  type Json,
  type JsonAt,
  join,
  jsonOf,
  launchPathOf,
  makeUnique,
  opened,
  rangeOfJson,
  type Source,
} from "@daedalyze/adapter-kit";

export const VENDOR = "copilot-cli";

export interface Header {
  data: Json;
  body: string;
  bodyStartLine: number;
  /** The file starts with a header, whether or not it can be read. */
  present: boolean;
  /** There is a header, but YAML does not accept it. */
  broken: boolean;
}

export function headerOf(text: string): Header {
  const { data, yaml, body, bodyStartLine } = parseFrontmatter(text);
  const broken = Object.keys(data).length === 0 && /^\s*[^#\s]/m.test(yaml);
  return { data, body, bodyStartLine, present: bodyStartLine > 1, broken };
}
