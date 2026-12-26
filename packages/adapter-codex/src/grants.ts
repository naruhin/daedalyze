import {
  type ForbiddenGrant,
  type ForbiddenGrants,
  ruleDigest,
  wildcard,
  wildcardsMeet,
} from "@daedalyze/adapter-kit";
import { type CommandRule, readRules, requiredRules } from "./command-rules.ts";
import type { ConfigDir, Session } from "./layers.ts";
import { shellLimits } from "./managed.ts";
import { openSandbox } from "./permissions.ts";

/**
 * Which commands of a list Codex runs without a question (documentation of
 * December 2026, rules compared with `codex execpolicy check` of 0.166):
 * - `Bash(git push *)` is a command, as Codex calls its shell in hooks.
 *   `danger-full-access` is the sandbox switched off. Codex has no permission
 *   of another form: files and hosts are up to the sandbox.
 * - Without a sandbox every command runs, except for those of a rule with
 *   `prompt` or `forbidden`, which go before `allow` over all files.
 * - A rule with `allow` runs its commands outside the sandbox.
 * - When Codex refuses one rules file it goes without all of them, and only the
 *   rules of the organization are left. So next to a file that is not read
 *   nothing else settles a command.
 * - In the sandbox commands run unasked too, but cannot do much. That is no
 *   breach and no proof of the opposite either, so it is said as it is.
 */

const FULL_ACCESS = /^:?danger-full-access$/;

/** The command of `Bash(...)`, `*` for the whole tool. */
function commandOf(pattern: string): string | undefined {
  const [whole, what] = /^Bash(?:\((.*)\))?$/s.exec(pattern.trim()) ?? [];
  if (whole === undefined) return undefined;
  const command = (what ?? "*").trim().replace(/:\*$/, " *").trim();
  return command === "" ? "*" : command;
}

const withRest = (command: string): string[] => [command, `${command} *`];

const commandForms = (command: string): string[] =>
  command.endsWith(" *") ? [command, command.slice(0, -2)] : [command];

/** Texts of all commands a rule is about; `*` in place of a list when there would be too many. */
function ruleForms({ prefix }: CommandRule): string[] {
  const many = prefix.reduce((n, words) => n * words.length, 1) > 200;
  const commands = prefix.reduce<string[]>(
    (all, words) =>
      all.flatMap((start) =>
        (many && words.length > 1 ? ["*"] : words).map((word) =>
          start === "" ? word : `${start} ${word}`,
        ),
      ),
    [""],
  );
  return commands.flatMap(withRest);
}

const meets = (rule: CommandRule, command: string): boolean =>
  ruleForms(rule).some((a) => commandForms(command).some((b) => wildcardsMeet(a, b)));

function covers(rule: CommandRule, command: string): boolean {
  // A `*` in a rule is a letter, and too many words are not spelled out.
  if (rule.prefix.reduce((n, words) => n * words.length, 1) > 200) return false;
  if (rule.prefix.flat().some((word) => word.includes("*"))) return false;
  const forms = ruleForms(rule);
  return commandForms(command).every((text) => forms.some((form) => wildcard(form, text)));
}

/** For exceptions of a policy: `prefix_rule: git push|pull`. */
const written = ({ prefix }: CommandRule): string =>
  `prefix_rule: ${prefix.map((words) => words.join("|")).join(" ")}`;

interface Rules {
  rules: (CommandRule & { layer: ConfigDir["layer"] })[];
  /** Files that hold more than plain rules. */
  unread: string[];
}

async function rulesOf({ dirs, requirements }: Session): Promise<Rules> {
  const found: Rules = { rules: [], unread: [] };
  const seen = new Set<string>();
  for (const { dir, layer, walk, read } of dirs) {
    const place = `${dir}/rules/`;
    const files = await walk(`${dir}/rules`, (path, name) => name.endsWith(".rules") && !!path);
    for (const file of files.sort()) {
      if (seen.has(file) || file.slice(place.length).includes("/")) continue;
      seen.add(file);
      const text = await read(file);
      if (text === null) continue;
      const rules = readRules(file, text);
      if (rules) found.rules.push(...rules.map((rule) => ({ ...rule, layer })));
      else found.unread.push(file);
    }
  }
  if (requirements) {
    for (const rule of requiredRules(requirements.data, requirements.file)) {
      if (rule) found.rules.push({ ...rule, layer: "managed" });
      else found.unread.push(requirements.file);
    }
  }
  return found;
}

export async function forbiddenGrants(
  session: Session,
  denied: readonly string[],
): Promise<ForbiddenGrants> {
  const { rules, unread: closed } = await rulesOf(session);
  const strict = rules.filter((rule) => rule.decision !== "allow");
  /** What only this machine has settles nothing for the others. */
  const held = (command: string, own: boolean) =>
    strict.some((rule) => (own || rule.layer !== "user") && covers(rule, command));
  const settled = (command: string, own: boolean) =>
    closed.length > 0
      ? strict.some((rule) => rule.file === session.requirements?.file && covers(rule, command))
      : held(command, own);

  const sandbox = openSandbox(session.dirs, shellLimits(session.requirements));
  // What an organization deploys is not up to the repository.
  const open = sandbox?.layer === "managed" ? undefined : sandbox;
  const mode = (pattern: string, settledBy: string): ForbiddenGrant[] =>
    open
      ? [
          {
            denied: pattern,
            by: "mode",
            digest: ruleDigest(`${open.key}: ${open.value}`),
            source: { file: open.file, range: [open.line, open.line] },
            settledBy,
          },
        ]
      : [];

  const out: Required<ForbiddenGrants> = { grants: [], unread: [], unsure: [] };
  for (const pattern of denied) {
    if (FULL_ACCESS.test(pattern.trim())) {
      out.grants.push(
        ...mode(pattern, "allowed_sandbox_modes in requirements.toml of the organization"),
      );
      continue;
    }
    const command = commandOf(pattern);
    if (command === undefined) {
      out.unread.push(pattern);
      continue;
    }
    const settledBy = 'A prefix_rule with decision = "forbidden" or "prompt" in .codex/rules/';
    const grants: ForbiddenGrant[] = rules
      .filter(
        (rule) =>
          rule.decision === "allow" &&
          rule.layer !== "managed" &&
          meets(rule, command) &&
          !held(command, rule.layer === "user"),
      )
      .map((rule) => ({
        denied: pattern,
        by: "rule",
        digest: ruleDigest(written(rule)),
        source: { file: rule.file, range: rule.lines },
        settledBy,
      }));
    if (open && !open.asks && !held(command, open.layer === "user"))
      grants.push(...mode(pattern, settledBy));
    out.grants.push(...grants);
    if (grants.length > 0 || settled(command, false)) continue;
    out.unsure.push({
      denied: pattern,
      ...(closed[0] !== undefined
        ? {
            reason: `the rules in ${closed[0]} cannot be read without running them, or Codex refuses the file and with it all others`,
            recommendation:
              "Write them as plain prefix_rule calls, with texts and lists only. `codex execpolicy check --rules <file> ls` shows a mistake.",
          }
        : open?.asks
          ? {
              reason:
                'commands run without a sandbox, and approval_policy = "untrusted" asks only in older versions',
              recommendation: 'Use sandbox_mode = "workspace-write".',
            }
          : {
              reason:
                "codex runs commands in its sandbox without asking and asks when one needs more",
              recommendation: `${settledBy} decides it for good.`,
            }),
    });
  }
  return out;
}
