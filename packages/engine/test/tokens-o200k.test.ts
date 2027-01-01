import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Tiktoken } from "js-tiktoken/lite";
import o200kBase from "js-tiktoken/ranks/o200k_base";
import { afterEach, describe, expect, it, vi } from "vitest";
import { localCounter } from "../src/index.ts";
import { bloodTokens } from "../src/tokens-blood.ts";
import { SOURCES } from "../src/tokens-blood-wasm.ts";
import { o200kTokens } from "../src/tokens-o200k.ts";

const engine = join(import.meta.dirname, "..");
const reference = new Tiktoken(o200kBase);
const expected = (text: string) => reference.encode(text, [], []).length;

describe("the module in Blood", () => {
  it("is compiled from the sources in blood/", () => {
    const hash = createHash("sha256");
    for (const name of ["Dockerfile", "package.blood", "tokens.blood"]) {
      hash.update(readFileSync(join(engine, "blood", name)));
    }
    expect(SOURCES, "run `pnpm --filter @daedalyze/engine build:blood`").toBe(hash.digest("hex"));
  });
});

describe.each([
  ["TypeScript", o200kTokens()],
  ["Blood", bloodTokens()],
])("the token counter in %s", (_, count) => {
  it("counts the files of the fixtures like js-tiktoken", () => {
    const fixtures = join(engine, "..", "..", "fixtures");
    const files = readdirSync(fixtures, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(md|mdc|toml|ya?ml)$/.test(file))
      .map((file) => join(fixtures, file));
    expect(files.length).toBeGreaterThan(50);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(count(text), file).toBe(expected(text));
    }
  });

  it("counts awkward texts like js-tiktoken", () => {
    const parts = ["the", "'LL", "  ", "\r\n", "\t", "é", "e\u0301", "привіт", "你好", "👩‍👩‍👧"];
    parts.push("\ud800", "\udc00", "\0", "\ufeff", "<|endoftext|>", "1234567", "٣٤", "ǅ", "////");
    let seed = 1;
    const next = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let i = 0; i < 3000; i++) {
      let text = "";
      for (let n = next(30); n > 0; n--) {
        text += next(2) ? parts[next(parts.length)] : String.fromCharCode(next(65536));
      }
      expect(count(text), JSON.stringify(text)).toBe(expected(text));
    }
    for (const text of [...parts, "", "a".repeat(500), "ab".repeat(300)]) {
      expect(count(text), JSON.stringify(text)).toBe(expected(text));
    }
  });

  it("does not slow down on one very long word", () => {
    // js-tiktoken needs two seconds for the line of 2,000 and many minutes for the letters.
    expect(count("─".repeat(2000))).toBe(125);
    expect(count("a".repeat(200_000))).toBe(25_000);
  });
});

describe("localCounter", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.doUnmock("../src/tokens-blood.ts");
    vi.resetModules();
  });

  it.each(["", "blood"])(
    "takes special tokens in a file as text (DAEDALYZE_TOKENS=%j)",
    async (v) => {
      vi.stubEnv("DAEDALYZE_TOKENS", v);
      const text = "The marker is <|endoftext|> here.";
      expect(await localCounter().count([text, ""])).toEqual([expected(text), 0]);
    },
  );

  it("says so and counts the usual way when the module fails", async () => {
    vi.resetModules();
    vi.doMock("../src/tokens-blood.ts", () => ({
      bloodTokens: () => () => {
        throw new Error("unreachable");
      },
    }));
    vi.stubEnv("DAEDALYZE_TOKENS", "blood");
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const counter = (await import("../src/tokens.ts")).localCounter();
    expect(await counter.count(["hello world"])).toEqual([2]);
    expect(await counter.count(["hello world"])).toEqual([2]);
    expect(stderr).toHaveBeenCalledTimes(1);
    expect(stderr.mock.calls[0]?.[0]).toContain("unreachable");
  });
});
