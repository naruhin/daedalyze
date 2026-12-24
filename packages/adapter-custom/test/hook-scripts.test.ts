import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it("reports hooks whose script is neither at the root, in the source nor next to the hook", async () => {
  const root = await mkdtemp(join(tmpdir(), "dz-hooks-"));
  roots.push(root);
  const files = {
    ".daedalyze/config.yaml":
      "sources:\n  - adapter: custom\n    id: team\n    root: .team\n    entities:\n      hook: { files: [hooks/all.json] }\n",
    ".team/hooks/all.json": JSON.stringify({
      hooks: {
        Stop: [
          { command: "./from-root.sh" },
          { command: "bash scripts/from-source.sh" },
          { command: "./beside.sh" },
          { command: "./none.sh" },
        ],
      },
    }),
    "from-root.sh": "",
    ".team/scripts/from-source.sh": "",
    ".team/hooks/beside.sh": "",
  };
  for (const [file, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, file)), { recursive: true });
    await writeFile(join(root, file), text);
  }
  const found = (await adapter.diagnose?.({ root })) ?? [];
  expect(found).toMatchObject([
    { code: "missing-hook-script", vendor: "team", source: { file: ".team/hooks/all.json" } },
  ]);
  expect(found[0]?.message).toContain("runs none.sh,");
});
