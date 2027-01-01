import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { createZstdDecompress } from "node:zlib";

/** Helpers for adapters that import JSONL session logs. Nothing here is vendor-specific. */

export type JsonObject = Record<string, unknown>;

export interface JsonLine {
  /** 1-based line number in the (decompressed) file. */
  no: number;
  entry: JsonObject;
}

export const asObject = (value: unknown): JsonObject | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;

function lines(file: string): { iterable: AsyncIterable<string>; close(): void } {
  const raw: Readable = createReadStream(file);
  const input = file.endsWith(".zst") ? raw.pipe(createZstdDecompress()) : raw;
  input.setEncoding("utf8");
  const reader = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
  return {
    iterable: reader,
    close() {
      reader.close();
      raw.destroy();
    },
  };
}

/**
 * Reads the objects of a JSONL file (`.zst` is decompressed). Lines that are
 * not JSON objects, e.g. one cut off by a crash, are skipped.
 */
export async function readJsonLines(file: string): Promise<JsonLine[]> {
  const out: JsonLine[] = [];
  let no = 0;
  for await (const raw of lines(file).iterable) {
    no += 1;
    if (raw.trim() === "") continue;
    try {
      const entry = asObject(JSON.parse(raw));
      if (entry) out.push({ no, entry });
    } catch {
      // skipped
    }
  }
  return out;
}

const TAIL_CHUNK = 1 << 20;
const NEWLINE = 0x0a;

/**
 * Follows a JSONL file that is being appended to. Each `read` returns the
 * objects of the lines completed since the last one, numbered as
 * `readJsonLines` numbers them; a line still being written waits. Not for
 * `.zst` files, which are never appended to.
 */
export class JsonlTail {
  private offset = 0;
  private no = 0;
  private rest: Buffer[] = [];

  constructor(readonly file: string) {}

  /**
   * `rewritten`: the file got shorter than what was read, so it is another
   * text now; nothing is returned and the caller starts over with a new tail.
   * A file that does not exist (yet) has no lines.
   * `more`: stopped after `limit` bytes, so that a large file is not held as a whole.
   */
  async read(
    limit = Number.POSITIVE_INFINITY,
  ): Promise<{ lines: JsonLine[]; rewritten: boolean; more: boolean }> {
    const lines: JsonLine[] = [];
    const end = this.offset + limit;
    const handle = await open(this.file, "r").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!handle) return { lines, rewritten: this.offset > 0, more: false };
    try {
      if ((await handle.stat()).size < this.offset) return { lines, rewritten: true, more: false };
      for (;;) {
        if (this.offset >= end) return { lines, rewritten: false, more: true };
        const chunk = Buffer.allocUnsafe(TAIL_CHUNK);
        const { bytesRead } = await handle.read(chunk, 0, TAIL_CHUNK, this.offset);
        if (bytesRead === 0) break;
        this.offset += bytesRead;
        this.split(chunk.subarray(0, bytesRead), lines);
      }
    } finally {
      await handle.close();
    }
    return { lines, rewritten: false, more: false };
  }

  private split(chunk: Buffer, out: JsonLine[]): void {
    let from = 0;
    for (;;) {
      const end = chunk.indexOf(NEWLINE, from);
      if (end < 0) break;
      const raw = Buffer.concat([...this.rest, chunk.subarray(from, end)]).toString("utf8");
      this.rest = [];
      from = end + 1;
      this.no += 1;
      if (raw.trim() === "") continue;
      try {
        const entry = asObject(JSON.parse(raw));
        if (entry) out.push({ no: this.no, entry });
      } catch {
        // skipped, as in readJsonLines
      }
    }
    // A copy: the rest of a small read must not keep the whole chunk alive.
    if (from < chunk.length) this.rest.push(Buffer.from(chunk.subarray(from)));
  }
}

/** The first object of a JSONL file that satisfies `accept`, reading no further than needed. */
export async function firstJsonLine(
  file: string,
  accept: (entry: JsonObject) => boolean = () => true,
  maxLines = 50,
): Promise<JsonObject | undefined> {
  const reader = lines(file);
  let seen = 0;
  try {
    for await (const raw of reader.iterable) {
      if (++seen > maxLines) break;
      if (raw.trim() === "") continue;
      try {
        const entry = asObject(JSON.parse(raw));
        if (entry && accept(entry)) return entry;
      } catch {
        // skipped
      }
    }
  } catch {
    return undefined;
  } finally {
    reader.close();
  }
  return undefined;
}

/** `sha256:<hex>` of a value's JSON (or of a string as is). */
export const digestOf = (value: unknown): string =>
  `sha256:${createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value ?? null))
    .digest("hex")}`;

export const utf8Size = (text: string): number => Buffer.byteLength(text, "utf8");

/** `path` is `dir` or inside it; slashes are normalised, and case is ignored on Windows. */
export function isPathUnder(path: string, dir: string): boolean {
  const norm = (p: string) => {
    const s = p.replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? s.toLowerCase() : s;
  };
  return norm(path) === norm(dir) || norm(path).startsWith(`${norm(dir)}/`);
}
