/**
 * The packages that go to npm, in dependency order. `@daedalyze/ui` is not
 * among them: the CLI carries its build.
 */
export const PUBLISHED = [
  "ir",
  "adapter-kit",
  "adapter-claude-code",
  "adapter-codex",
  "adapter-copilot-cli",
  "adapter-cursor",
  "adapter-custom",
  "engine",
  "store",
  "runner",
  "server",
  "cli",
] as const;
