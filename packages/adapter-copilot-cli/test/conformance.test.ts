import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { conformanceSuite } from "@daedalyze/adapter-kit/conformance";
import { adapter } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");

conformanceSuite(adapter, { fixture: join(fixtures, "copilot") });
// Files of Claude Code and Codex, which Copilot CLI reads as well.
conformanceSuite(adapter, { fixture: join(fixtures, "basic") });
// `~/.copilot` with plugins, and what an organization deploys.
conformanceSuite(adapter, {
  fixture: join(fixtures, "copilot-user"),
  layers: ["managed", "user", "project", "local"],
});
