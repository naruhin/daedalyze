import ranks from "js-tiktoken/ranks/o200k_base";
import { WASM } from "./tokens-blood-wasm.ts";

/**
 * Experimental: counts like js-tiktoken, with byte pair merging in a WebAssembly
 * module written in Blood (`blood/tokens.blood`). The regular expression of the
 * encoding still cuts the text here, so both agree on what a letter is. The
 * module has no imports: it sees the bytes it is given and nothing else.
 */

/** What is used of the global; the types of Node.js have it without its constructors. */
declare const WebAssembly: {
  Module: new (bytes: Uint8Array) => object;
  Instance: new (module: object) => { exports: unknown };
};

interface Exports {
  memory: { buffer: ArrayBuffer };
  __wasm_call_ctors?: () => void;
  /** 0 when there is no memory. */
  blood_alloc(size: number, align: number): number;
  blood_free(pointer: number, size: number): void;
  /** Each buffer as a pointer and its number of entries. */
  dz_index(...buffers: number[]): void;
  dz_count(...buffers: number[]): number;
}

/** Slots of the hash table: a power of two, more than twice the number of tokens. */
const SLOTS = 2 ** 19;

/** The bytes of all tokens in the order of their rank, and where each one ends. */
function vocabulary(): { bytes: Uint8Array; ends: Uint32Array } {
  const tokens: string[] = [];
  for (const line of ranks.bpe_ranks.split("\n")) {
    // "! <rank of the first token> <token in base64> <token> ..."
    const [, first, ...rest] = line.split(" ");
    for (const [i, token] of rest.entries()) tokens[Number(first) + i] = token;
  }
  const bytes = Buffer.alloc(tokens.reduce((sum, token) => sum + token.length, 0));
  const ends = new Uint32Array(tokens.length);
  let end = 0;
  for (let rank = 0; rank < tokens.length; rank++) {
    const token = tokens[rank];
    if (token === undefined) throw new Error(`no token has the rank ${rank}`);
    end += bytes.write(token, end, "base64");
    ends[rank] = end;
  }
  return { bytes: bytes.subarray(0, end), ends };
}

/** Loads the module; the function it returns gives the number of tokens of a text. */
export function bloodTokens(): (text: string) => number {
  const module = new WebAssembly.Module(Buffer.from(WASM, "base64"));
  const wasm = new WebAssembly.Instance(module).exports as Exports;
  wasm.__wasm_call_ctors?.();

  const alloc = (size: number): number => {
    const pointer = wasm.blood_alloc(size, 16) >>> 0;
    if (pointer === 0) throw new Error("out of memory");
    return pointer;
  };
  // Views are made anew each time: they are void once the memory has grown.
  const put = (data: Uint8Array | Uint32Array): number => {
    const pointer = alloc(data.byteLength);
    const from = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    new Uint8Array(wasm.memory.buffer, pointer, data.byteLength).set(from);
    return pointer;
  };

  const { bytes, ends } = vocabulary();
  const table = put(new Uint32Array(SLOTS));
  const tables = [put(bytes), bytes.length, put(ends), ends.length, table, SLOTS];
  wasm.dz_index(...tables);
  const pattern = new RegExp(ranks.pat_str, "ug");

  return (text) => {
    if (text === "") return 0;
    const data = Buffer.from(text, "utf8");
    const cuts: number[] = [];
    let end = 0;
    let longest = 0;
    for (const [piece] of text.matchAll(pattern)) {
      const size = Buffer.byteLength(piece);
      end += size;
      longest = Math.max(longest, size);
      cuts.push(end);
    }
    if (end !== data.length) throw new Error("the pieces do not add up to the text");

    const room = 3 * longest;
    const textAt = put(data);
    const cutsAt = put(Uint32Array.from(cuts));
    const workAt = alloc(room * 4);
    const heapAt = alloc(room * 8);
    const count = wasm.dz_count(
      ...tables,
      ...[textAt, data.length, cutsAt, cuts.length, workAt, room, heapAt, room],
    );
    wasm.blood_free(textAt, data.length);
    wasm.blood_free(cutsAt, cuts.length * 4);
    wasm.blood_free(workAt, room * 4);
    wasm.blood_free(heapAt, room * 8);
    return count >>> 0;
  };
}
