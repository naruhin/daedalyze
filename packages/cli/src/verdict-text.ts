import { type ArmVerdict, VERDICT } from "@daedalyze/runner";

/** The chance to see such a difference when the component does nothing. */
export const chanceText = ({ p }: ArmVerdict): string =>
  p === null ? "" : p < 0.001 ? "p < 0.001" : `p = ${p.toFixed(p < 0.1 ? 3 : 2)}`;

/** What is missing for a verdict: "1 of 3 scenarios, 3 of 5 runs of each". */
export function missingText({ cases, runs, failed = 0 }: ArmVerdict): string {
  const telling = cases - failed;
  const parts = [
    ...(cases < VERDICT.cases
      ? [`${cases} of ${VERDICT.cases} scenarios`]
      : telling < VERDICT.cases
        ? [`${telling} of ${VERDICT.cases} scenarios that do not always fail`]
        : []),
    ...(runs < VERDICT.runs ? [`${runs} of ${VERDICT.runs} runs of each`] : []),
  ];
  return parts.join(", ");
}
