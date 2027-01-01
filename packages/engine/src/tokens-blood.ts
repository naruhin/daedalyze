import { WASM } from "./tokens-blood-wasm.ts";
import { cut, SLOTS, vocabulary } from "./tokens-o200k.ts";

/**
 * Experimental: the merging of `tokens-o200k.ts`, step by step the same, in a
 * WebAssembly module written in Blood (`blood/tokens.blood`). The text is still
 * cut in JavaScript. The module has no imports: it sees the bytes it is given
 * and nothing else.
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

  return (text) => {
    if (text === "") return 0;
    const { data, ends: cuts, longest } = cut(text);
    const room = 3 * longest;
    const textAt = put(data);
    const cutsAt = put(cuts);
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
