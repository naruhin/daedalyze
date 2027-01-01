import ranks from "js-tiktoken/ranks/o200k_base";

/**
 * Counts tokens like js-tiktoken with the encoding `o200k_base`, whose table and
 * regular expression it takes from there. js-tiktoken looks through all pairs of
 * a word again after each merge, so a line of 2,000 box characters took two
 * seconds. Here a heap has the next pair ready.
 */

/** The bytes of all tokens in the order of their rank, and where each one ends. */
export interface Vocabulary {
  bytes: Uint8Array;
  ends: Uint32Array;
}

/** A text in bytes, and where each of its pieces ends. No token reaches over the end of a piece. */
export interface Pieces {
  data: Uint8Array;
  ends: Uint32Array;
  /** Bytes of the longest piece. */
  longest: number;
}

/** Slots of the hash table: a power of two, more than twice the number of tokens. */
export const SLOTS = 2 ** 19;

export function vocabulary(): Vocabulary {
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

const PATTERN = new RegExp(ranks.pat_str, "ug");

export function cut(text: string): Pieces {
  const data = Buffer.from(text, "utf8");
  const ends: number[] = [];
  let end = 0;
  let longest = 0;
  for (const [piece] of text.matchAll(PATTERN)) {
    const size = Buffer.byteLength(piece);
    end += size;
    longest = Math.max(longest, size);
    ends.push(end);
  }
  if (end !== data.length) throw new Error("the pieces do not add up to the text");
  return { data, ends: Uint32Array.from(ends), longest };
}

/** No such token, or no such part. */
const NONE = 0xffffffff;
/** An entry of the heap is `rank * SHIFT + start`: the lowest rank first, then the leftmost. */
const SHIFT = 2 ** 32;

/** Loads the tables; the function it returns gives the number of tokens of a text. */
export function o200kTokens(): (text: string) => number {
  const { bytes, ends } = vocabulary();
  /** Open addressing: `rank + 1` of a token, 0 in a free slot. */
  const table = new Uint32Array(SLOTS);
  const mask = SLOTS - 1;
  const startOf = (rank: number): number => (rank === 0 ? 0 : (ends[rank - 1] as number));

  // FNV-1a.
  const slotOf = (data: Uint8Array, from: number, to: number): number => {
    let hash = 2166136261;
    for (let i = from; i < to; i++) hash = Math.imul(hash ^ (data[i] as number), 16777619);
    return (hash ^ (hash >>> 15)) & mask;
  };
  for (let rank = 0; rank < ends.length; rank++) {
    let slot = slotOf(bytes, startOf(rank), ends[rank] as number);
    while (table[slot] !== 0) slot = (slot + 1) & mask;
    table[slot] = rank + 1;
  }

  /** The rank of a range of bytes, or NONE when it is no token. */
  const rankOf = (data: Uint8Array, from: number, to: number): number => {
    for (let slot = slotOf(data, from, to); table[slot] !== 0; slot = (slot + 1) & mask) {
      const rank = (table[slot] as number) - 1;
      const start = startOf(rank);
      if ((ends[rank] as number) - start !== to - from) continue;
      let i = 0;
      while (from + i < to && bytes[start + i] === data[from + i]) i++;
      if (from + i === to) return rank;
    }
    return NONE;
  };

  // By the start of a part: where the next part starts, where the one before starts, and the rank
  // of the part joined with the next one. They grow with the longest piece seen.
  let next = new Uint32Array(0);
  let before = new Uint32Array(0);
  let joined = new Uint32Array(0);
  let heap = new Float64Array(0);
  let size = 0;

  const push = (rank: number, start: number): void => {
    const entry = rank * SHIFT + start;
    let i = size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if ((heap[parent] as number) <= entry) break;
      heap[i] = heap[parent] as number;
      i = parent;
    }
    heap[i] = entry;
  };
  const pop = (): number => {
    const top = heap[0] as number;
    const last = heap[--size] as number;
    let i = 0;
    for (let child = 1; child < size; child = 2 * i + 1) {
      if (child + 1 < size && (heap[child + 1] as number) < (heap[child] as number)) child++;
      if ((heap[child] as number) >= last) break;
      heap[i] = heap[child] as number;
      i = child;
    }
    heap[i] = last;
    return top;
  };

  /** Tokens of a piece that is not one token itself. */
  const merge = (data: Uint8Array, from: number, to: number): number => {
    const length = to - from;
    const join = (start: number, end: number): void => {
      const rank = end > length ? NONE : rankOf(data, from + start, from + end);
      joined[start] = rank;
      if (rank !== NONE) push(rank, start);
    };
    size = 0;
    for (let i = 0; i < length; i++) {
      next[i] = i + 1;
      before[i] = i === 0 ? NONE : i - 1;
      join(i, i + 2);
    }
    let parts = length;
    while (size > 0) {
      const top = pop();
      const start = top % SHIFT;
      // An entry of a pair that is gone.
      if (joined[start] !== (top - start) / SHIFT) continue;
      const gone = next[start] as number;
      const after = next[gone] as number;
      next[start] = after;
      joined[gone] = NONE;
      parts--;
      if (after < length) {
        before[after] = start;
        join(start, next[after] as number);
      } else {
        joined[start] = NONE;
      }
      const previous = before[start] as number;
      if (previous !== NONE) join(previous, after);
    }
    return parts;
  };

  return (text) => {
    const pieces = cut(text);
    if (pieces.longest > next.length) {
      next = new Uint32Array(pieces.longest);
      before = new Uint32Array(pieces.longest);
      joined = new Uint32Array(pieces.longest);
      // A pair per byte to begin with, and at most two more for each merge.
      heap = new Float64Array(3 * pieces.longest);
    }
    let tokens = 0;
    let from = 0;
    for (const to of pieces.ends) {
      tokens += rankOf(pieces.data, from, to) === NONE ? merge(pieces.data, from, to) : 1;
      from = to;
    }
    return tokens;
  };
}
