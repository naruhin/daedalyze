import type { SourceDiagnostic } from "./adapter.ts";

/** Reports a link that is not followed because of where it leads. */
export function unreadLink(
  vendor: string,
  file: string,
  target: "outside" | "missing",
): SourceDiagnostic {
  return {
    code: "unread-link",
    vendor,
    ...(target === "outside"
      ? {
          message: `link ${file} leads outside the repository and is not read`,
          recommendation: "Keep the files in the repository; what the link brings is not counted.",
        }
      : {
          message: `link ${file} leads to nothing`,
          recommendation: "Restore the target, or remove the link.",
        }),
    source: { file, range: [1, 1] },
  };
}
