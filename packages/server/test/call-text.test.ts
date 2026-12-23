import { describe, expect, it } from "vitest";
import { callText } from "../src/call-text.ts";

describe("callText", () => {
  it("cuts out secrets the way commands and URLs carry them", () => {
    const secret = "s3cr3tvalue";
    for (const text of [
      `GITHUB_TOKEN=${secret} gh pr list`,
      `$env:DB_PASSWORD = "${secret} ${secret}"; ./run`,
      `export AWS_SECRET_ACCESS_KEY='${secret}'`,
      `mysql --password=${secret} db`,
      `tool login --api-key ${secret}`,
      `curl -u admin:${secret} https://example.com`,
      `curl -H "Authorization: token ${secret}" https://example.com`,
      `curl -H "X-Api-Key: ${secret}" https://example.com`,
      `https://example.com/a?key=${secret}&page=2`,
      `git clone https://me:${secret}@example.com/a.git`,
      `cat > k <<X\n-----BEGIN PRIVATE KEY-----\n${secret}\n`,
    ]) {
      const out = callText(text);
      expect(out, text).not.toContain(secret);
      expect(out, text).toContain("REDACTED");
    }
  });

  it("leaves ordinary commands as they are", () => {
    for (const text of [
      "git status && pnpm test -- --reporter dot",
      "docker run -u 1000 image",
      "grep -rn 'tokens' src",
      "https://example.com/docs?page=2",
      "cd $(pwd)/src",
    ])
      expect(callText(text)).toBe(text);
  });

  it("makes one line of it, shortens the user's paths and cuts the rest", () => {
    expect(
      callText("cd /home/me/repo\n\nls /home/me/other", {
        root: "/home/me/repo",
        home: "/home/me",
      }),
    ).toBe("cd ./ ls ~/other");
    const windows = { root: "C:\\Users\\me\\repo", home: "C:\\Users\\me" };
    expect(callText("cd /c/Users/me/repo/src && type c:/Users/me/a.txt", windows)).toBe(
      "cd ./src && type ~/a.txt",
    );
    expect(callText("x".repeat(1000))).toHaveLength(300);
    // The cut comes after the secrets: none is left in half.
    expect(callText(`${"a ".repeat(140)}TOKEN=${"z".repeat(100)}`)).not.toContain("z");
  });

  it("takes a hostile text in no time", () => {
    const before = performance.now();
    for (const c of ["-", "a", "token", "a.", "-----BEGIN ", "key:", "a@"])
      callText(c.repeat(100_000));
    // Normally a fraction of a second; the margin is for the slow machines of CI.
    expect(performance.now() - before).toBeLessThan(10_000);
  });
});
