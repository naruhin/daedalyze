import type { Problem } from "@daedalyze/server/protocol";
import { useState } from "react";
import { plural } from "../../format.ts";
import { LevelTag, Panel, SectionHeader, SourceLink } from "../../ui/index.ts";

/** A command to run in a terminal, with a copy button. */
export function CommandLine({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="tx-cmd">
      <code>{command}</code>
      <button
        type="button"
        className="dz-textbtn dz-link"
        onClick={() => {
          void navigator.clipboard?.writeText(command).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
        aria-label={`Copy: ${command}`}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

/** Problems of the files under `.daedalyze/`, with their file and line. */
export function Problems({ problems, command }: { problems: Problem[]; command: string }) {
  if (problems.length === 0) return null;
  const errors = problems.filter((p) => p.level === "error").length;
  return (
    <Panel className="tx-problems" tone={errors > 0 ? "bad" : undefined}>
      <SectionHeader
        title={plural(problems.length, "problem")}
        level={3}
        aside={errors > 0 ? "files with errors are left out" : "warnings"}
      />
      <ul>
        {problems.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: one file and line can carry several problems
          <li key={i}>
            <LevelTag level={p.level} />
            <SourceLink location={{ file: p.file, ...(p.line ? { line: p.line } : {}) }} />
            <span>{p.message}</span>
          </li>
        ))}
      </ul>
      <CommandLine command={command} />
    </Panel>
  );
}
