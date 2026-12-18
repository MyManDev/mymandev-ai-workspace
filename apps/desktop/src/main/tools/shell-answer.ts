// The answer of the shell tool, made ready to leave the device (#36, third
// slice; security review of 2026-12-18, defects 1 and 2). Two rules, both of
// the tool's own and neither of the dispatcher's, applied in this order to
// the texts that a command wrote:
//
// 1. **The repository's folder is replaced by a placeholder**
//    (`SHELL_FOLDER_PLACEHOLDER`, Project Manager decision of 2026-12-18).
//    A build log commonly holds the folder a build ran in, so refusing such
//    an answer would refuse the ordinary answer of the capability; carrying
//    the folder would hand the provider the directory layout of the person's
//    device. The folder is therefore replaced here, before the texts are put
//    into JSON, and what the provider sees is `<repository>/src/a.ts` where
//    the command wrote the whole path.
// 2. **The answer is cut to the bound that the tool promises**
//    (`fitShellAnswer`). The bound is a bound of the answer's own JSON text,
//    measured, not of the bytes of output that were read: JSON escaping
//    makes 256 KiB of a real log into more than 256 KiB of JSON, and an
//    answer larger than the caller's budget is dropped whole, so the agent
//    would get nothing of a command that ran.
//
// Why here and not in the dispatcher's `answer_has_path` rule. The
// replacement needs three things that the dispatcher does not have: both
// spellings of the folder (the one the resolution named **and** its real
// path, which is the command's working folder and the path that `pwd`
// prints), the raw texts before JSON escaping (a command can escape a path
// itself, and the escaped text is not what the dispatcher's rule searches),
// and the tool's own knowledge that these two fields are a command's output
// and not a path that a tool chose to answer. The dispatcher's rule is
// unchanged and still holds for this tool as it holds for every other: it is
// the backstop that catches a spelling that the replacement below does not
// cover, and no other tool's answer changes.
import type { ShellCommandEnd } from "../shell-process.ts";

/**
 * What a shell answer carries in place of the repository's folder. It is not
 * a path and cannot be taken for one, and a reader of the output still sees
 * where in the repository a line is about.
 */
export const SHELL_FOLDER_PLACEHOLDER = "<repository>";

/** The answer of a command that ran, as `run_command` gives it. */
export interface ShellAnswer {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly result: ShellCommandEnd;
}

/**
 * A character that continues a name after the folder, so that a match which
 * ends inside a longer name is not the folder: a placeholder that
 * over-replaces is a defect of its own, which the plain substring test of
 * the dispatcher's rule shows. A boundary is the end of the text, a
 * separator, whitespace, a control character, or the punctuation that a line
 * commonly puts around a path (a quote, a colon, a comma, a semicolon, a
 * bracket). Everything else continues the name, so `/real/repo-old`,
 * `/real/repo.bak`, `/real/repository` and a sibling `app+1` hold no match
 * of the folder.
 */
const NAME_CHARACTER = "[^\\u0000-\\u0020\\u007f\"'<>:;,|?*()\\[\\]{}\\\\/]";

/**
 * A character that continues a name **before** the folder. The two classes
 * are deliberately not the same (security review of 2026-12-18, second
 * round). What comes before the folder has only one thing to stop: a match
 * that is the tail of a longer path, `/real/repo` where the folder is
 * `/repo`. That needs the characters which genuinely end a segment's name -
 * a letter, a digit, a dot, a hyphen, an underscore - and nothing else.
 *
 * The punctuation below cannot end a path segment but is very often what a
 * line puts in front of one: `PWD=/mnt/projects/app`, `--prefix=C:\...`,
 * `set TEMP=C:\...`. Counting it as part of a name blocked the match there,
 * which cost an `answer_has_path` refusal for a plain spelling - the very
 * refusal that the placeholder exists to remove - and leaked the folder
 * outright for a short (8.3) spelling, which the dispatcher's rule cannot
 * see either. It is therefore a boundary here and stays part of a name in
 * `NAME_CHARACTER`, where making it a boundary would replace a sibling
 * folder such as `app+1`.
 */
const SEGMENT_END =
  "[^\\u0000-\\u0020\\u007f\"'<>:;,|?*()\\[\\]{}\\\\/=@#$%&+!^`~]";

/** Escapes the characters that a regular expression reads as syntax. */
function escaped(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

/** The characters that a short (8.3) name can hold, as it holds them. */
const SHORT_NAME_CHARACTERS = /[^A-Za-z0-9$%'\-_@~`!(){}^#&]/g;

/** A name without what a short name drops, with the rest kept. */
function shortened(name: string): string {
  return name.replace(/[. ]/g, "").replace(SHORT_NAME_CHARACTERS, "_");
}

/**
 * The patterns of the Windows short (8.3) name of one path segment, or none
 * where the name needs no short form at all. Windows generates such a name
 * for every long name on a volume where 8.3 names are on (they are on by
 * default, and this machine's are): the first six characters of the name
 * with a tilde and a number, or, after four collisions, the first two
 * characters with four hexadecimal digits. `realpath` answers the long name,
 * so neither folder spelling that the tool holds is the short one, and a
 * command that asks for it (`for %I in (".") do @echo %~sfI`, and whatever a
 * tool of the person's project does) prints a path that nothing else here
 * would recognise.
 */
function shortNamePatterns(segment: string): readonly string[] {
  const dot = segment.lastIndexOf(".");
  const base = dot > 0 ? segment.slice(0, dot) : segment;
  const extension = dot > 0 ? segment.slice(dot + 1) : "";
  const shortBase = shortened(base);
  const shortExtension = shortened(extension).slice(0, 3);
  if (
    shortBase === base &&
    base.length <= 8 &&
    shortExtension === extension &&
    extension.length <= 3
  ) {
    // The name is a short name already: Windows generates no second form.
    return [];
  }
  if (shortBase === "") {
    return [];
  }
  const tail = shortExtension === "" ? "" : `\\.${escaped(shortExtension)}`;
  const patterns = [`${escaped(shortBase.slice(0, 6))}~[0-9]+${tail}`];
  if (shortBase.length >= 2) {
    patterns.push(
      `${escaped(shortBase.slice(0, 2))}[0-9A-Fa-f]{4}~[0-9]+${tail}`,
    );
  }
  return patterns;
}

/** One path segment: its own name, or a short name of it on Windows. */
function segmentPattern(segment: string, shortNames: boolean): string {
  const forms = [
    escaped(segment),
    ...(shortNames ? shortNamePatterns(segment) : []),
  ];
  return `(?:${forms.join("|")})`;
}

/**
 * The pattern of one spelling of the folder, or null where the spelling
 * names no folder of its own (a drive root, a bare separator): a pattern of
 * such a spelling would replace every separator of the output.
 *
 * A run of separators matches a run of either separator of any length, so
 * that a path which a command wrote with the other separator, or doubled for
 * its own quoting (`C:\\repo`, which a program that prints JSON writes), is
 * the same path here.
 */
function spellingPattern(spelling: string, shortNames: boolean): string | null {
  if (spelling === "" || /[\\/]$/.test(spelling)) {
    return null;
  }
  let pattern = "";
  let names = 0;
  for (const part of spelling.split(/([\\/]+)/)) {
    if (part === "") {
      continue;
    }
    if (/^[\\/]+$/.test(part)) {
      pattern += "[\\\\/]+";
      continue;
    }
    pattern += segmentPattern(part, shortNames);
    // A drive letter, and the `?` and `UNC` of a prefixed path, are the
    // root's own and no name under it.
    if (!/^(?:[A-Za-z]:|\?|UNC)$/i.test(part)) {
      names += 1;
    }
  }
  return names === 0 ? null : pattern;
}

/**
 * Every spelling of one folder that a command's output can hold: the path
 * itself and, on Windows, the `\\?\` and `\\?\UNC\` prefixed forms of it,
 * which name the same folder and which a program that calls the wide file
 * API prints. The separators and the case of each spelling, and the short
 * (8.3) name of each segment, are the pattern's own.
 */
function spellingsOf(folder: string, windows: boolean): readonly string[] {
  const spellings = [folder];
  if (!windows) {
    return spellings;
  }
  if (folder.startsWith("\\\\?\\UNC\\")) {
    spellings.push(`\\\\${folder.slice(8)}`);
  } else if (folder.startsWith("\\\\?\\")) {
    spellings.push(folder.slice(4));
  } else if (folder.startsWith("\\\\")) {
    spellings.push(`\\\\?\\UNC\\${folder.slice(2)}`);
  } else if (/^[A-Za-z]:[\\/]/.test(folder)) {
    spellings.push(`\\\\?\\${folder}`);
  }
  return spellings;
}

/**
 * The pattern that matches the repository's folder in a command's output, or
 * null when none of the folders has a spelling worth matching. Windows and
 * macOS ignore the case of a path, so the pattern does there too; Linux does
 * not, where two spellings that differ in case are two folders.
 */
function folderPattern(
  folders: readonly string[],
  platform: NodeJS.Platform,
): RegExp | null {
  const windows = platform === "win32";
  const spellings = new Set<string>();
  for (const folder of folders) {
    for (const spelling of spellingsOf(folder, windows)) {
      spellings.add(spelling);
    }
  }
  const patterns = [...spellings]
    // The longest spelling first, so that a prefixed form is replaced whole
    // and not left with its prefix.
    .sort((one, other) => other.length - one.length)
    .map((spelling) => spellingPattern(spelling, windows))
    .filter((pattern): pattern is string => pattern !== null);
  if (patterns.length === 0) {
    return null;
  }
  return new RegExp(
    `(?<!${SEGMENT_END})(?:${patterns.join("|")})(?!${NAME_CHARACTER})`,
    windows || platform === "darwin" ? "gi" : "g",
  );
}

/**
 * The bytes that `JSON.stringify` writes for one code point inside a string.
 * A trim measures the encoded form, because that is what the bound is of:
 * one byte of escape-heavy output can become six bytes of JSON.
 */
function encodedBytes(codePoint: number): number {
  switch (codePoint) {
    // \b \t \n \f \r \" \\
    case 0x08:
    case 0x09:
    case 0x0a:
    case 0x0c:
    case 0x0d:
    case 0x22:
    case 0x5c:
      return 2;
    default:
      break;
  }
  if (codePoint < 0x20) {
    // \u001b, and every other control character without a short escape.
    return 6;
  }
  if (codePoint < 0x80) {
    return 1;
  }
  if (codePoint < 0x800) {
    return 2;
  }
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
    // A lone surrogate, which `JSON.stringify` writes as `\udfff`.
    return 6;
  }
  if (codePoint < 0x10000) {
    return 3;
  }
  return 4;
}

/** The bytes that `text` takes inside a JSON string, without the quotes. */
function encodedLength(text: string): number {
  let bytes = 0;
  for (const character of text) {
    bytes += encodedBytes(character.codePointAt(0) ?? 0);
  }
  return bytes;
}

/**
 * The longest start of `text` that takes at most `budget` bytes inside a
 * JSON string. It cuts between code points, never inside one and never
 * between the two halves of a surrogate pair, so the text that is answered
 * is text and not a byte that no reader can decode.
 */
function cutToEncoded(text: string, budget: number): string {
  if (budget <= 0) {
    return "";
  }
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const cost = encodedBytes(character.codePointAt(0) ?? 0);
    if (bytes + cost > budget) {
      break;
    }
    bytes += cost;
    end += character.length;
  }
  return end === text.length ? text : text.slice(0, end);
}

/** The JSON text of an answer, in bytes, as the dispatcher measures it. */
function answerBytes(answer: ShellAnswer): number {
  return Buffer.byteLength(JSON.stringify(answer), "utf8");
}

/**
 * The answer cut to `maxBytes` of its own JSON text.
 *
 * **Standard output gives way first**, and standard error is cut only once
 * standard output is gone: the error text is the shorter and the more
 * telling of the two, and a command that failed says why it failed there.
 * **A cut is always marked**: `truncated` is true whenever either text was
 * cut here, exactly as it is when the runner's output bound cut them, so an
 * answer with `truncated: false` is the whole output of a command that ran
 * to its end.
 *
 * The bound is measured, never estimated: the texts are cut against the
 * encoded size of this very answer, with the JSON wrapper and every escape
 * counted, and the result is measured again, so no ratio between the bytes
 * of output and the bytes of JSON is assumed anywhere.
 */
function fitShellAnswer(answer: ShellAnswer, maxBytes: number): ShellAnswer {
  if (answerBytes(answer) <= maxBytes) {
    return answer;
  }
  // What the two texts may take together: the bound less everything else of
  // the answer, the four quotes of the two texts included.
  const wrapper = answerBytes({ ...answer, stdout: "", stderr: "" });
  const room = maxBytes - wrapper;
  let { stdout, stderr } = answer;
  const errorBytes = encodedLength(stderr);
  if (errorBytes > room) {
    stderr = cutToEncoded(stderr, room);
    stdout = "";
  } else {
    stdout = cutToEncoded(stdout, room - errorBytes);
  }
  // Measured again, and cut further while it does not fit: the costs above
  // are this engine's, and a bound that is checked is worth more than a bound
  // that is derived. A run of this loop needs a `JSON.stringify` that writes
  // more bytes than the costs above give, which none does.
  for (let guard = 0; guard < 8; guard += 1) {
    const over = answerBytes({ ...answer, stdout, stderr }) - maxBytes;
    if (over <= 0) {
      break;
    }
    if (stdout === "") {
      stderr = cutToEncoded(stderr, Math.max(0, encodedLength(stderr) - over));
    } else {
      stdout = cutToEncoded(stdout, Math.max(0, encodedLength(stdout) - over));
    }
  }
  return Object.freeze({
    ...answer,
    stdout,
    stderr,
    truncated:
      answer.truncated || stdout !== answer.stdout || stderr !== answer.stderr,
  });
}

/**
 * The answer of a command, ready to leave the device: the repository's
 * folder replaced by the placeholder in both texts, and then the answer cut
 * to `maxBytes` of its own JSON text. The replacement comes first, because
 * it changes the size of the texts.
 */
export function shellAnswerOf(options: {
  readonly answer: ShellAnswer;
  /** Every spelling of the repository's folder that the tool holds. */
  readonly folders: readonly string[];
  readonly platform: NodeJS.Platform;
  readonly maxBytes: number;
}): ShellAnswer {
  const pattern = folderPattern(options.folders, options.platform);
  const hide = (text: string) =>
    pattern === null ? text : text.replace(pattern, SHELL_FOLDER_PLACEHOLDER);
  return fitShellAnswer(
    {
      ...options.answer,
      stdout: hide(options.answer.stdout),
      stderr: hide(options.answer.stderr),
    },
    options.maxBytes,
  );
}
