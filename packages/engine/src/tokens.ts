import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import type { TokenCount } from "@daedalyze/ir";
import { Tiktoken } from "js-tiktoken/lite";
import o200kBase from "js-tiktoken/ranks/o200k_base";
import { bloodTokens } from "./tokens-blood.ts";

/** Counts tokens of texts. `method` goes into every reported number. */
export interface TokenCounter {
  method: TokenCount["method"];
  /** What the count is valid for: a model id or a local encoding. Part of the cache key. */
  id: string;
  count(texts: readonly string[]): Promise<number[]>;
}

/** Loading the tables takes most of a second and blocks the process; they never change, so once is enough. */
let o200k: Tiktoken | undefined;
let blood: ((text: string) => number) | undefined;
let bloodFailed = false;

/**
 * Local estimate with the `o200k_base` encoding of js-tiktoken. It is the
 * tokenizer of current OpenAI models, so it is close for Codex; for Claude it
 * undercounts (roughly 15-20% on prose, more on code and non-English text).
 * Reports carry `method: "local"` and must present it as approximate.
 *
 * `DAEDALYZE_TOKENS=blood` in the environment counts with the experimental module
 * in `tokens-blood.ts`. The numbers are the same, so both share an id and a cache.
 */
export function localCounter(): TokenCounter {
  return {
    method: "local",
    id: "local:o200k_base",
    async count(texts) {
      if (process.env.DAEDALYZE_TOKENS === "blood" && !bloodFailed) {
        try {
          blood ??= bloodTokens();
          return texts.map(blood);
        } catch (error) {
          // A module that failed once is not used again: its memory may be in any state.
          bloodFailed = true;
          const reason = error instanceof Error ? error.message : String(error);
          process.stderr.write(
            `the experimental token counter failed (${reason}); counting with js-tiktoken\n`,
          );
        }
      }
      o200k ??= new Tiktoken(o200kBase);
      const enc = o200k;
      // Nothing allowed, nothing forbidden: `<|endoftext|>` in a file is text like any other.
      return texts.map((text) => (text === "" ? 0 : enc.encode(text, [], []).length));
    },
  };
}

export interface AnthropicCounterOptions {
  /** Model whose tokenizer is used. Default `claude-opus-5-5`. */
  model?: string;
  /** Injected client, for tests. Default: `new Anthropic()`, credentials from the environment. */
  client?: Pick<Anthropic, "messages">;
  /** Requests in flight at once. Default 4. */
  concurrency?: number;
}

/**
 * Exact counts from the Messages `count_tokens` endpoint. Every text is sent
 * as one user message; the fixed overhead of the message wrapper is measured
 * once and subtracted, so a number is the text alone. Sends file contents to
 * the API: use only when the user asked for it.
 */
export function anthropicCounter(options: AnthropicCounterOptions = {}): TokenCounter {
  const model = options.model ?? "claude-opus-5-5";
  const concurrency = Math.max(1, options.concurrency ?? 4);
  let client = options.client;
  let overhead: Promise<number> | undefined;

  const raw = async (text: string): Promise<number> => {
    client ??= new Anthropic();
    const result = await client.messages.countTokens({
      model,
      messages: [{ role: "user", content: text }],
    });
    return result.input_tokens;
  };

  return {
    method: "api",
    id: `anthropic:${model}`,
    async count(texts) {
      // A one-character message costs the wrapper plus about one token.
      overhead ??= raw(".").then((n) => Math.max(0, n - 1));
      const base = await overhead;
      const results = new Array<number>(texts.length);
      let next = 0;
      const worker = async (): Promise<void> => {
        while (next < texts.length) {
          const index = next++;
          const text = texts[index] ?? "";
          results[index] = text.trim() === "" ? 0 : Math.max(0, (await raw(text)) - base);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, texts.length) }, worker));
      return results;
    },
  };
}

/**
 * Caches counts by counter id and SHA-256 of the text. With `file`, the cache
 * is loaded from and saved to a JSON file. The spec keeps this cache in the
 * user's cache directory, outside the repository (the CLI passes
 * `<cache dir>/daedalyze/tokens.json`).
 */
export class CachedCounter implements TokenCounter {
  readonly method: TokenCount["method"];
  readonly id: string;
  private entries = new Map<string, number>();
  private loaded = false;
  private dirty = false;

  constructor(
    private readonly inner: TokenCounter,
    private readonly file?: string,
  ) {
    this.method = inner.method;
    this.id = inner.id;
  }

  private key(text: string): string {
    return `${this.id}:${createHash("sha256").update(text).digest("hex")}`;
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    if (!this.file) return;
    try {
      const data = JSON.parse(await readFile(this.file, "utf8")) as Record<string, unknown>;
      for (const [key, value] of Object.entries(data)) {
        if (typeof value === "number") this.entries.set(key, value);
      }
    } catch {
      // A missing or broken cache is rebuilt.
    }
  }

  async count(texts: readonly string[]): Promise<number[]> {
    await this.load();
    const keys = texts.map((text) => this.key(text));
    const missing = [...new Set(keys.filter((key) => !this.entries.has(key)))];
    if (missing.length > 0) {
      const byKey = new Map(keys.map((key, i) => [key, texts[i] ?? ""]));
      const counts = await this.inner.count(missing.map((key) => byKey.get(key) ?? ""));
      missing.forEach((key, i) => {
        this.entries.set(key, counts[i] ?? 0);
      });
      this.dirty = true;
    }
    return keys.map((key) => this.entries.get(key) ?? 0);
  }

  /** Writes the cache file when something was added. */
  async save(): Promise<void> {
    if (!this.file || !this.dirty) return;
    await mkdir(dirname(this.file), { recursive: true });
    const sorted = Object.fromEntries([...this.entries].sort(([a], [b]) => (a < b ? -1 : 1)));
    await writeFile(this.file, `${JSON.stringify(sorted, null, 1)}\n`);
    this.dirty = false;
  }
}
