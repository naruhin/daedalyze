import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { conformanceSuite } from "@daedalyze/adapter-kit/conformance";
import { adapter } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");

conformanceSuite(adapter, { fixture: join(fixtures, "cursor") });
// Files of Claude Code and Codex, which Cursor reads as well.
conformanceSuite(adapter, { fixture: join(fixtures, "basic") });
// `~/.cursor` with plugins, what it takes from `~/.claude`, and hooks of an organization.
conformanceSuite(adapter, {
  fixture: join(fixtures, "cursor-user"),
  layers: ["managed", "user", "project", "local"],
});
