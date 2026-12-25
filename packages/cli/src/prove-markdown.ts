/** The result of `dz prove` as GitHub-flavoured Markdown, for a pull request or a README. */
import { chanceText } from "./dataset-run.ts";
import { plural, vendorName } from "./page.ts";
import {
  casesText,
  costText,
  deltaText,
  meaning,
  type ProofResult,
  scoreText,
  spanText,
  tellingText,
  thresholdText,
  tooHardText,
  useText,
  VERDICT_WORD,
} from "./prove-result.ts";
import { code, folded, table, text } from "./report-markdown.ts";

export function resultMarkdown(r: ProofResult): string {
  const { arm } = r;
  const v = arm.verdict;
  const delta = deltaText(arm);
  // A name with a backtick must not end the block.
  const fence = "`".repeat(Math.max(3, ...(r.command.match(/`+/g) ?? []).map((t) => t.length + 1)));
  const out = [
    `### ${text(r.label)}: ${VERDICT_WORD[v.kind]}`,
    "",
    [...meaning(r), tellingText(r), tooHardText(r)].filter((line) => line !== undefined).join(" "),
    "",
    ...table(
      ["", "with it", "without it"],
      ["---", "---:", "---:"],
      [
        ["mean score", `**${scoreText(arm.with)}**`, `**${scoreText(arm.without)}**`],
        ["single runs", spanText(r.range.with), spanText(r.range.without)],
      ],
    ),
    "",
    ...(delta
      ? [`- Difference: ${delta}${v.p === null ? "" : `, ${chanceText(v)} (${thresholdText})`}`]
      : []),
    `- Used: ${useText(r)}`,
    `- Runs: ${r.runs} (${casesText(r)})${r.stopped ? "; cut short before all were done" : ""}`,
    ...(r.broken ? [`- ${plural(r.broken.runs, "run")} ended in an error and did not count`] : []),
    `- Agent: ${text(vendorName(arm.vendor))}${r.cli ? ` (${code(r.cli)})` : ""}, model ${
      r.models.map(code).join(", ") || "not reported"
    }`,
    `- Cost: ${costText(r)}`,
    `- Date: ${r.date}`,
    "",
    ...folded("Scores by case", [
      ...table(
        ["case", "with it", "without it"],
        ["---", "---:", "---:"],
        arm.scenarios.map((s) => [
          code(`${s.dataset}/${s.scenario}`),
          scoreText(s.with),
          scoreText(s.without),
        ]),
      ),
    ]),
    "Run it again:",
    "",
    `${fence}sh`,
    r.command,
    fence,
  ];
  return `${out.join("\n")}\n`;
}
