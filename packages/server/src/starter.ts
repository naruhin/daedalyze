import type { NewComponent } from "./protocol.ts";

/** `security-checklist` as a heading: `Security checklist`. */
function titleOf(name: string): string {
  const words = (name.split("/").at(-1) ?? name)
    .replace(/(?:\.instructions)?\.md$/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What a file starts with when no text is given. */
export function starterText({ kind, name }: Pick<NewComponent, "kind" | "name">): string {
  switch (kind) {
    case "skill":
      return `# ${titleOf(name)}\n\n1. TODO: the first step.\n2. TODO: the next step.\n\n## Done when\n\n- TODO: how to tell that it worked.\n`;
    case "agent":
      return "TODO: the role, in one sentence.\n\n## Steps\n\n1. TODO: what to do first.\n\n## Answer\n\n- TODO: what to report back, and in which form.\n";
    case "command":
      return "TODO: what to do when this command is called.\n";
    case "instruction":
      return /(?:^|\/)(?:CLAUDE|AGENTS|copilot-instructions)[^/]*\.md$/.test(name)
        ? "# About this project\n\nTODO: what it is, in one sentence.\n\n## Rules\n\n- Run the tests before you finish a change.\n"
        : `# ${titleOf(name)}\n\n- TODO: a rule.\n`;
  }
}
