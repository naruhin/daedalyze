/**
 * Text of a repository as it is, for a person who has to judge a change:
 * control characters a terminal would obey, and invisible or direction
 * characters that show text in another order than it is, are written out.
 * Pure and without Node imports: the UI uses it too.
 */
export const visible = (text: string): string =>
  text.replace(
    /(?![\n\t])[\p{Cc}\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu,
    (c) => `\\u${(c.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
  );
