import { posix } from "node:path";

/**
 * What a shell command reads, told from its text. Enough for plain commands,
 * not a shell parser: nothing is run and nothing is expanded.
 */

/** Programs that print the files they are given. */
const READERS = new Set(["cat", "sed", "head", "tail", "nl", "bat", "less", "more"]);
/** Programs whose output is known without running them: none, or their own words. */
const PLAIN = new Set(["echo", "printf", "cd", "true", ":", "exit", "test", "[", "[[", "fi", "}"]);
/** Words before a command that leave it what it is. */
const KEYWORD = /^(?:if|then|else|elif|!|\{)$/;

interface Step {
  words: string[];
  /** Files the standard output goes to, so it is not shown. */
  into: string[];
  /** The output goes to the next command. */
  piped?: true;
}

/** `echo <<'EOF' > f` with the text up to `EOF`: the text is no command. */
const HEREDOC = /<<-?[ \t]*(['"]?)([\w-]+)\1([^\n]*)\n(?:[\s\S]*?\n)??[ \t]*\2[ \t]*(?=\n|$)/g;

/** Splits a command line into simple commands and those into words. */
function stepsOf(command: string): Step[] {
  const line = command.replace(/\r\n/g, "\n").replace(HEREDOC, "$3");
  const steps: Step[] = [];
  let step: Step = { words: [], into: [] };
  let word: string | undefined;
  let quote: string | undefined;
  /** What the next word is: an argument, a file the output goes to, or neither. */
  let next: "word" | "into" | "drop" = "word";
  const endWord = () => {
    if (word === undefined) return;
    if (next === "into") step.into.push(word);
    else if (next === "word") step.words.push(word);
    word = undefined;
    next = "word";
  };
  const endStep = () => {
    endWord();
    next = "word";
    while (KEYWORD.test(step.words[0] ?? "")) step.words.shift();
    if (step.words.length > 0) steps.push(step);
    step = { words: [], into: [] };
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quote !== "'" && c === "$" && line[i + 1] === "(") {
      const end = closing(line, i + 1);
      word = (word ?? "") + line.slice(i, end + 1);
      i = end;
    } else if (c === "\\" && quote !== "'" && /[\s"'$\\;|&]/.test(line[i + 1] ?? "")) {
      // Before other characters it is as likely a Windows path as an escape.
      i++;
      if (line[i] !== "\n") word = (word ?? "") + line[i];
    } else if (quote) {
      if (c === quote) quote = undefined;
      else word += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      word ??= "";
    } else if (c === ">") {
      // `2>` is about errors, `&>` about both.
      const errors = word === "2";
      if (errors || word === "1" || word === "&") word = undefined;
      endWord();
      if (line[i + 1] === ">") i++;
      next = errors ? "drop" : "into";
      if (line[i + 1] === "&") {
        // `>&2`: another stream, not a file.
        i++;
        next = "drop";
      }
    } else if (c === "<") {
      endWord();
    } else if (c === "&" && line[i + 1] === ">") {
      endWord();
      word = "&";
    } else if (/[;|&\n]/.test(c)) {
      endWord();
      if (c === "|" && line[i + 1] !== "|" && line[i - 1] !== "|") step.piped = true;
      endStep();
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word = (word ?? "") + c;
    }
  }
  endStep();
  return steps;
}

/** Index of the bracket that closes the one at `open`; the end of the line when none does. */
function closing(line: string, open: number): number {
  let depth = 0;
  for (let i = open; i < line.length; i++) {
    if (line[i] === "(") depth++;
    else if (line[i] === ")" && --depth === 0) return i;
  }
  return line.length;
}

const programOf = ({ words }: Step): string => posix.basename(words[0] ?? "");

/** The arguments of a reader that are files. */
function filesOf(step: Step): string[] {
  const args = step.words.slice(1);
  const files: string[] = [];
  // The first word of `sed` is its script, unless an option gives one.
  let script =
    programOf(step) === "sed" && !args.some((a) => /^(?:-\w*[ef]$|--(?:expr|file))/.test(a));
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg.startsWith("-")) {
      if (programOf(step) === "sed" && /^-\w*[ef]$/.test(arg)) i++;
      continue;
    }
    if (script) {
      script = false;
      continue;
    }
    // A path has a slash or an extension; a number of lines has neither.
    if (/[/\\]/.test(arg) || /\.[A-Za-z0-9]+$/.test(arg)) files.push(arg);
  }
  return files;
}

/** Absolute, or below the home directory (`~/`). */
const isAbsolute = (path: string): boolean => /^(?:~|[A-Za-z]:)?[/\\]/.test(path);

/** `$HOME/x` and `${HOME}/x` as `~/x`; other paths as they are. */
export const homeAsTilde = (path: string): string =>
  path.replace(/^(?:\$HOME|\$\{HOME\})(?=\/)/, "~");

/**
 * Files a shell command reads with a plain reader (`cat`, `sed -n`, `head`, ...)
 * or writes with one (`cat > file`). A `cd` before it counts; a path with a
 * variable or a wildcard is not a file that can be told, and is left out.
 * One below the home directory starts with `~/`.
 */
export function shellReadPaths(command: string): string[] {
  const paths: string[] = [];
  let dir: string | undefined = "";
  for (const step of stepsOf(command)) {
    if (programOf(step) === "cd") {
      const to: string = homeAsTilde(step.words[1] ?? "~/");
      if (/^(?:~(?!\/)|-)|[$`*?]/.test(to)) dir = undefined;
      else if (isAbsolute(to)) dir = to;
      else if (dir !== undefined) dir = posix.join(dir, to);
      continue;
    }
    if (!READERS.has(programOf(step))) continue;
    for (const written of [...filesOf(step), ...step.into]) {
      const path = homeAsTilde(written);
      if (/^~(?!\/)|[$`*?]/.test(path) || path === "/dev/null") continue;
      if (isAbsolute(path) || dir === "") paths.push(path);
      else if (dir !== undefined) paths.push(`${dir.replace(/[/\\]+$/, "")}/${path}`);
    }
  }
  return paths;
}

/** `$NAME/`, `${NAME:-.}/` or `$(git rev-parse --show-toplevel)/`: a directory the path starts from. */
export const AT_DIR =
  /^(?:\$\w+|\$\{\w+(?::-[^}]*)?\}|\$\(git rev-parse --show-toplevel[^()]*\))\//;

/** What a command prints, as far as its text tells. */
export interface PlainOutput {
  /** Files it prints, as written: with variables and wildcards. */
  files: string[];
  /** Whether that is all of it. A script or another program may print anything. */
  known: boolean;
  /** Whether the files are printed in full, not cut or passed to another program. */
  whole: boolean;
}

export function plainOutput(command: string): PlainOutput {
  const files: string[] = [];
  let known = true;
  let whole = true;
  const add = (output: PlainOutput) => {
    files.push(...output.files);
    known &&= output.known;
    whole &&= output.whole;
  };
  for (const step of stepsOf(command)) {
    const program = programOf(step);
    // What goes to a file is not printed.
    if (step.into.length > 0) continue;
    const inline = step.words.findIndex((word) => /^-\w*c$/.test(word));
    if (READERS.has(program)) {
      files.push(...filesOf(step));
      if (step.piped || !/^(?:cat|bat|nl)$/.test(program)) whole = false;
      if (step.words.some((word) => /[$`]/.test(word.replace(AT_DIR, "")))) known = false;
    } else if (/^(?:ba|z|da|k)?sh$/.test(program) && inline > 0)
      add(plainOutput(step.words[inline + 1] ?? ""));
    else if (!PLAIN.has(program)) known = false;
    else if (program === "echo" || program === "printf") {
      // `echo "$(cat file)"` prints the file.
      for (const word of step.words.slice(1))
        for (let at = word.indexOf("$("); at >= 0; at = word.indexOf("$(", at + 1)) {
          const end = closing(word, at + 1);
          add(plainOutput(word.slice(at + 2, end)));
          at = end;
        }
    }
  }
  return { files, known, whole };
}
