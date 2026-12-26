/**
 * `dz policy update`: takes over the config that `extends` names. The one
 * command that loads something of another repository, and only its config, at
 * the commit that is written there. Everything else reads the committed copy.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CONFIG_FILE,
  parseConfig,
  parseExtends,
  parseWithShared,
  readText,
  SHARED_FILE,
  type SharedConfig,
  sharedText,
} from "@daedalyze/adapter-kit";
import { lintConfig } from "@daedalyze/engine";
import { unifiedDiff } from "@daedalyze/runner";
import { GIT_ENV, readGit, visible } from "@daedalyze/server";
import type { Command } from "commander";
import { EXIT, type IO } from "./common.ts";
import { UsageError } from "./harness.ts";
import { confirm } from "./model.ts";

/** Of the repository the command runs in, and of a git hook that started it, nothing counts here. */
function fetchEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...GIT_ENV,
    GIT_ALLOW_PROTOCOL: "https:ssh:file",
    // Nobody could answer a question of ssh.
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? "ssh -oBatchMode=yes",
  };
  for (const name of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
  ])
    delete env[name];
  return env;
}

/** The text of `CONFIG_FILE` in another repository, as of a commit. */
async function configOf(url: string, commit: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "dz-policy-"));
  const env = fetchEnv();
  try {
    await readGit(dir, ["init", "--quiet", "--bare", "."], env);
    await readGit(dir, ["fetch", "--quiet", "--no-tags", "--depth=1", "--", url, commit], env);
    return await readGit(dir, ["cat-file", "blob", `${commit}:${CONFIG_FILE}`], env);
  } catch (error) {
    throw new UsageError(
      `cannot read ${CONFIG_FILE} of ${url} at ${commit.slice(0, 10)}: ${visible((error as Error).message)}`,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function registerPolicyCommands(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
): void {
  root
    .command("policy")
    .description("the policy that several repositories share")
    .command("update")
    .description(
      `load the config that extends in ${CONFIG_FILE} names, show what changes, and write the copy to ${SHARED_FILE} once you confirm`,
    )
    .argument("[path]", "repository to update", ".")
    .option("--yes", "write without asking")
    .action(async (path: string, options: { yes?: boolean }) => {
      const repo = resolve(path);
      const own = await readText(repo, CONFIG_FILE);
      const source = own === null ? undefined : parseConfig(own).extends;
      if (own === null || source === undefined)
        throw new UsageError(
          `there is no extends in ${CONFIG_FILE}. It names a repository and a commit: extends: https://github.com/acme/harness-policy#<commit>`,
        );
      const { url, commit } = parseExtends(source);
      io.stderr(`loading ${CONFIG_FILE} of ${url} at ${commit.slice(0, 10)}\n`);
      const theirs = parseConfig(await configOf(url, commit));
      if (theirs.policy === undefined && theirs.lint === undefined)
        throw new UsageError(`${CONFIG_FILE} of ${url} has neither a policy nor a lint section`);
      const shared: SharedConfig = {
        source,
        ...(theirs.policy === undefined ? {} : { policy: theirs.policy }),
        ...(theirs.lint === undefined ? {} : { lint: theirs.lint }),
      };
      if (theirs.extends !== undefined)
        io.stderr("it extends another config itself, which is not followed\n");

      // A mistake in it is told now, not by every command that reads the copy.
      const next = lintConfig(parseWithShared(own, shared));
      const before = await readText(repo, SHARED_FILE);
      const after = sharedText(shared);
      const lf = (text: string | null) => text?.replace(/\r\n/g, "\n") ?? null;
      if (lf(before) === after) {
        io.stdout(`${SHARED_FILE} is up to date\n`);
        onExit(EXIT.ok);
        return;
      }
      io.stdout(`${visible(unifiedDiff(SHARED_FILE, lf(before), after))}\n`);
      const looser = next.looser ?? [];
      if (looser.length > 0)
        io.stdout(
          `set looser in this repository:\n${looser.map((l) => `  ${l.code}: ${l.what}`).join("\n")}\n`,
        );
      if (!options.yes && !(await confirm(`write ${SHARED_FILE}? [y/N] `)))
        throw new UsageError("nothing was written: answer y, or confirm with --yes");
      mkdirSync(join(repo, ".daedalyze"), { recursive: true });
      writeFileSync(join(repo, SHARED_FILE), after);
      io.stderr(`written: ${SHARED_FILE}. Commit it together with ${CONFIG_FILE}\n`);
      onExit(EXIT.ok);
    });
}
