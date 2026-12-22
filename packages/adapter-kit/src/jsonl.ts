import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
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
