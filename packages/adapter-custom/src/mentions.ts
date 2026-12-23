/** Fields of an entry such as `{ name: x }` that say which component it means. */
export const MENTION_FIELDS = ["name", "id", "key", "path", "file"] as const;

/** `coding_standards`, `Coding-Standards` and `coding-standards.md` compare equal. */
export const normalizeKey = (value: string): string =>
  value.trim().toLowerCase().replace(/^\.\//, "").replace(/\.md$/, "").replace(/_/g, "-");
