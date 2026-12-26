/** Token shapes of common providers; values that reference a variable are fine. */
const SECRET_PATTERNS: [string, RegExp][] = [
  ["Anthropic API key", /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ["OpenAI API key", /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/],
  ["GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{40,}/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["Slack token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["bearer token", /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/],
];
const SECRET_NAME =
  /(?:^|[._[\]-])(?:api[_-]?key|token|secret|password|passwd|auth)(?:$|[._[\]-])/i;
/** What kind of key a text holds, when it has the shape of one. */
export const secretShape = (text: string): string | undefined =>
  SECRET_PATTERNS.find(([, re]) => re.test(text))?.[0];
/** Whether a key or an option is called like something secret: `GITHUB_TOKEN`, `api-key`. */
export const isSecretName = (name: string): boolean => SECRET_NAME.test(name);
