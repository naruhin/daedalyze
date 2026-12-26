/**
 * Nothing to analyse: no adapter recognised the repository. Says what was
 * looked for and gives the smallest file to start with.
 */
import { starterText } from "@daedalyze/server/starter";
import { useState } from "react";
import { useReload, useRpc } from "../api.ts";
import { Button, EmptyState, PageHeader } from "../ui/index.ts";
import { useNew } from "./newState.ts";

const FIRST = { kind: "instruction", name: "CLAUDE.md" } as const;
const STARTER = starterText(FIRST);

/** No adapter found a harness; false until the server has answered. */
export function useNoHarness(): boolean {
  const init = useRpc("initialize");
  return init.data !== undefined && init.data.vendors.length === 0;
}

export function NoHarness() {
  const init = useRpc("initialize");
  const reload = useReload();
  const [copied, setCopied] = useState(false);
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  return (
    <div className="dz-page">
      <div className="dz-stage dz-start">
        <PageHeader
          eyebrow={init.data?.root}
          title="No agent setup here yet"
          meta="Daedalyze shows what coding agents load in a repository. It found nothing to show in this one."
        />
        <EmptyState
          icon="instruction"
          title="Start with one instruction file"
          hint={
            <>
              Create <code>CLAUDE.md</code> for Claude Code or <code>AGENTS.md</code> for Codex
              here, or save this under one of these names at the root of the repository and reload.
              <pre className="dz-start-code">{STARTER}</pre>
            </>
          }
          actions={
            <>
              <Button onClick={() => useNew.getState().open(FIRST)}>Create it here</Button>
              <Button kind="secondary" onClick={() => useNew.getState().open({ kind: "workflow" })}>
                Start with a workflow
              </Button>
              {clipboard && (
                <Button
                  kind="secondary"
                  onClick={() =>
                    void clipboard.writeText(STARTER).then(
                      () => setCopied(true),
                      () => {},
                    )
                  }
                >
                  {copied ? "Copied" : "Copy the example"}
                </Button>
              )}
              <Button
                kind="secondary"
                disabled={reload.isPending}
                onClick={() => reload.mutate(undefined)}
              >
                Reload
              </Button>
            </>
          }
        />
        <h2 className="dz-start-h">Where it looked</h2>
        <ul className="dz-start-list">
          <li>
            Claude Code: <code>CLAUDE.md</code>, <code>.claude/</code>, <code>.mcp.json</code>
          </li>
          <li>
            Codex: <code>AGENTS.md</code>, <code>.codex/</code>, <code>.agents/skills</code>
          </li>
          <li>
            Copilot CLI and Cursor: their files in <code>.github/</code> and <code>.cursor/</code>
          </li>
          <li>
            Any other layout: the sources in <code>.daedalyze/config.yaml</code>
          </li>
        </ul>
        <p className="dz-start-note">
          Is the setup in another directory? Open that one. To look around first, see the{" "}
          <a
            className="dz-link"
            href="https://naruhin.github.io/daedalyze/demo/"
            target="_blank"
            rel="noreferrer"
          >
            demo in the browser
          </a>
          .
        </p>
      </div>
    </div>
  );
}
