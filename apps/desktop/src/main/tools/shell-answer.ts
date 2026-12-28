// The answer of the shell tool, made ready to leave the device (#36, third
// slice; security review of 2026-12-18, defects 1 and 2). Three rules, all
// of them the tool's own and none of them the dispatcher's, applied in this
// order to the texts that a command wrote:
//
// 1. **The repository's folder is replaced by a placeholder**
//    (`SHELL_FOLDER_PLACEHOLDER`, Project Manager decision of 2026-12-18).
//    A build log commonly holds the folder a build ran in, so refusing such
//    an answer would refuse the ordinary answer of the capability; carrying
//    the folder would hand the provider the directory layout of the person's
//    device. The folder is therefore replaced here, before the texts are put
//    into JSON, and what the provider sees is `<repository>/src/a.ts` where
//    the command wrote the whole path.
// 2. **An unfinished last line is dropped** (`withoutUnfinishedLine`; found
//    by the final check of #564). A stream can stop in the middle of a
//    write, and its text can then end with the start of the folder,
//    `/home/<name>/Proj`, which the replacement does not see, because it
//    matches whole spellings only, and which the dispatcher's rule does not
//    refuse either. The line is dropped where the streams may have stopped
//    so (`mayBeUnfinished`): `truncated` is true, `result` is not
//    `exited`, `exitCode` is not 0, or the streams were still open when the
//    runner answered. An answer that is `exited` with the exit code 0 and
//    not `truncated`, and whose streams had closed, is not touched.
// 3. **The answer is cut to the bound that the tool promises**
//    (`fitShellAnswer`). The bound is a bound of the answer's own JSON text,
//    measured, not of the bytes of output that were read: JSON escaping
//    makes 256 KiB of a real log into more than 256 KiB of JSON, and an
//    answer larger than the caller's budget is dropped whole, so the agent
//    would get nothing of a command that ran.
//
// Both cuts, the drop of rule 2 and the cut of rule 3, move back to the
// start of a whole spelling of the folder that the replacement left, or of
// a placeholder that it wrote, where one spans the cut (`beforeSplit`).
//
// Why here and not in the dispatcher's `answer_has_path` rule. That rule
// can only refuse a whole answer, which would refuse the ordinary answer
// of this capability (rule 1). The replacement needs two things that the
// dispatcher does not have: the raw texts before JSON escaping, and the
// tool's own knowledge that these two fields are a command's output and
// not a path that a tool chose to answer. Both spellings of the folder,
// the one the resolution named **and** its real path, which is the
// command's working folder and the path that `pwd` prints, are known to
// both. The dispatcher's rule still holds for this tool, after the
// replacement, as it holds for every other: it refuses a whole answer
// that still holds either spelling, in any case and with any run of
// either separator, with no boundary on either side, so a sibling whose
// name begins with the folder's own (`/real/repo-old`, which the
// replacement below leaves alone) is refused there, and so is a folder
// that the replacement missed because a letter is glued in front of it
// (`-I/real/repo`). Only the replacement looks for the folder's short
// (8.3) names and for a spelling whose letters a command wrote in another
// code page, though the rule's case fold finds a few of the latter, such
// as `ı` written as `i`. A spelling that neither knows, such as the MSYS
// path `/c/work/repo` of `C:\work\repo`, passes both.
import type { ShellCommandEnd } from "../shell-process.ts";
import { BEST_FIT_LETTERS } from "./best-fit.ts";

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
 * The typographic quotes `‘ ’ “ ” « »`, as they are written in a character
 * class: a boundary on either side of the folder.
 */
const TYPOGRAPHIC_QUOTES = "\\u2018\\u2019\\u201c\\u201d\\u00ab\\u00bb";

/**
 * The characters that close the folder as a space does, as they are written
 * in a character class, each a boundary on either side of the folder:
 * whitespace, which is every character that `\s` matches (the no-break
 * spaces U+00A0 and U+202F that French writes inside `« »` among them), a
 * control character, and the punctuation that a line commonly puts around a
 * path or after it: a quote (the backtick and the typographic quotes among
 * them), a bracket, a colon, a comma, a semicolon, and the `|`, `?` and `*`
 * that Windows reserves in a name.
 */
const CLOSING =
  "\\s\\u0000-\\u001f\\u007f\"'`<>:;,|?*()\\[\\]{}" + TYPOGRAPHIC_QUOTES;

/**
 * A character that continues a name after the folder, so that a match which
 * ends inside a longer name is not the folder: a placeholder that
 * over-replaces is a defect of its own, which the plain substring test of
 * the dispatcher's rule shows. A boundary is the end of the text, a
 * separator, a character of `CLOSING`, and a run of periods followed by the
 * end of the text or by a character of `CLOSING`: a period that ends a
 * sentence (`Working folder is /real/repo.`), an ellipsis
 * (`Scanning /real/repo...`), and a period before a closing quote, a
 * bracket, or the escape sequence of a colour (`"/real/repo."`). On Windows
 * such a run names the folder itself: `C:\repo..` is `C:\repo`. Everything
 * else continues the name, and so does a period followed by a name
 * character or by a separator, so `/real/repo-old`, `/real/repo.bak`,
 * `/real/repo.d`, `/real/repo./x`, `/real/repository` and a sibling `app+1`
 * hold no match of the folder, while a folder in backticks, as cargo writes
 * one, is replaced.
 */
const NAME_CHARACTER = `(?:[^${CLOSING}\\\\/.]|\\.(?!\\.*(?:[${CLOSING}]|$)))`;

/**
 * A character that continues a name **before** the folder. The two classes
 * are deliberately not the same (security review of 2026-12-18, second
 * round). What comes before the folder has only one thing to stop: a match
 * that is the tail of a longer path, `/real/repo` where the folder is
 * `/repo`. That needs the characters which genuinely end a segment's name -
 * a letter, a digit, a dot, a hyphen, an underscore - and nothing else. On
 * Windows a match that begins with a drive letter and its colon is the tail
 * of no longer file path, as no file name holds a colon, so the folder
 * starts there whatever comes before it (`DRIVE`), though a longer drive or
 * scheme name that ends in the drive letter gives that letter to the match.
 *
 * Every character of `CLOSING` is a boundary here as well, because a line
 * that closes the folder with a quote or a space opens it with one
 * (`cannot access ‘/real/repo/x’`, and the no-break spaces of a French
 * `« /real/repo »`): a character that blocked the match in front of the
 * folder would undo the boundary after it. So is the punctuation below,
 * which cannot end a path segment but is very often what a line puts in
 * front of one: `PWD=/mnt/projects/app`, `--prefix=C:\...`,
 * `set TEMP=C:\...`. Counting it as part of a name blocked the match there,
 * which cost an `answer_has_path` refusal for a plain spelling - the very
 * refusal that the placeholder exists to remove - and leaked the folder
 * outright for a short (8.3) spelling, which the dispatcher's rule cannot
 * see either. Unlike the characters of `CLOSING`, this punctuation stays
 * part of a name in `NAME_CHARACTER`, where making it a boundary would
 * replace a sibling folder such as `app+1`.
 *
 * The letter that ends an escape sequence of a terminal, such as the `m`
 * of a colour, is in this class but ends no name. A colour code
 * (`\u001b[1m`), the `\u001b[35m\u001b[K` that `grep --color` writes, and
 * the underline that eslint writes around a path each put one right before
 * the folder, where it blocked the match as the punctuation above did, at
 * the same cost. The folder therefore also starts right after a complete
 * sequence (`ESCAPE_SEQUENCE`), a place that the pattern of the folder
 * accepts besides those that this class leaves open (`folderPatterns`), as
 * it accepts a drive letter and its colon on Windows (`DRIVE`); a letter
 * anywhere else still continues a name.
 */
const SEGMENT_END = `[^${CLOSING}\\\\/=@#$%&+!^~]`;

/**
 * A complete CSI escape sequence of a terminal, as it is written in a
 * pattern: ESC and `[`, its parameter bytes (`0` to `?`), its intermediate
 * bytes (a space to `/`), and the final byte that ends it (`@` to `~`). A
 * sequence that has not ended is none, so in `\u001b[1/real/repo` the
 * folder is not replaced: the `1` before it is a parameter byte, which ends
 * no sequence, and a digit, which continues a name.
 *
 * In the look-behind before the folder it is read from right to left: from
 * a final byte over the intermediate and parameter bytes before it, none
 * of which is a final byte. So a character is read back from one place at
 * most, the place after the final byte that follows it, and the time stays
 * linear: a run of 64 Ki digits is read back once, from the letter after
 * it.
 */
const ESCAPE_SEQUENCE = "\\u001b\\[[0-?]*[ -/]*[@-~]";

/**
 * A drive letter and its colon, as they are written in a pattern: where the
 * folder starts on Windows, whatever comes before them. A spelling that
 * begins with them (`C:\Users\me\repo`) is the tail of no longer file path,
 * because no file name holds a colon, so no character in front of the drive
 * letter can make the match another folder, though a longer drive or scheme
 * name that ends in the drive letter gives that letter to the match. The
 * look-behind before the folder (`SEGMENT_END`) refused a letter there all
 * the same, so a folder glued to a compiler's flag (`-IC:\...`, `/IC:\...`,
 * `-LC:\...`, `/FoC:\...`) was left as it was: a plain spelling cost an
 * `answer_has_path` refusal, and a short (8.3) spelling, or one written in
 * another code page, which the dispatcher's rule cannot see, reached the
 * provider with the person's name, or its first letters, in it.
 *
 * The colon is what frees the place: `plainNamePattern` gives the drive
 * letter a short (8.3) form as well (`C_1A2B~1`), which Windows never writes
 * and a name can hold, and a match that begins with it keeps the
 * look-behind, as one that begins with a separator does.
 */
const DRIVE = "[A-Za-z]:";

/** Escapes the characters that a regular expression reads as syntax. */
function escaped(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
}

/** The ASCII characters that a short (8.3) name can hold, as it holds them. */
const SHORT_NAME_CHARACTERS = /[^A-Za-z0-9$%'\-_@~`!(){}^#&]/g;

/** Each UTF-16 unit of U+007F (DEL) and above, as Windows reads a name. */
const DEL_AND_ABOVE = /[\u007f-\uffff]/g;

/**
 * What a short (8.3) name writes for a character of U+007F and above. NTFS
 * drops it: `cmd.exe` prints `Çalışma Klasörü` as `ALMAKL~1`, and a folder
 * named `a`, DEL, `bcdefghij` as `ABCDEF~1`. The form with `_` in its place,
 * which this replacement assumed before, is matched as well: which form a
 * volume writes is its file system's and its settings', which the
 * replacement does not read.
 */
const WRITTEN_FOR_DEL_AND_ABOVE: readonly string[] = Object.freeze(["", "_"]);

/**
 * A name without what a short name drops, a period and a space, with
 * `written` for a character of U+007F and above and `_` for any other
 * character that a short name cannot hold; the rest is kept.
 */
function shortened(name: string, written: string): string {
  return name
    .replace(/[. ]/g, "")
    .replace(DEL_AND_ABOVE, written)
    .replace(SHORT_NAME_CHARACTERS, "_");
}

/**
 * The patterns of the Windows short (8.3) name of one path segment, or none
 * where the name needs no short form at all. Windows generates such a name
 * for every long name on a volume where 8.3 names are on (they are on by
 * default, and this machine's are): the first six characters of the name
 * with a tilde and a number, which it writes only for a name that keeps
 * three characters or more before its extension, or the first two
 * characters with four hexadecimal digits, which it writes after four
 * collisions, and at once and alone for a name that keeps fewer than three:
 * `ağış` keeps `a` and is `A1D98~1`, never `A~1`, `my.folder` is
 * `MYA913~1.FOL`, and `ğışöçü` keeps none and is `D95A~1`, as `dir /x` lists
 * them. `realpath` answers the long name, so neither folder spelling that
 * the tool holds is the short one, and a command that asks for it
 * (`for %I in (".") do @echo %~sfI`, and whatever a tool of the person's
 * project does) prints a path that nothing else here would recognise.
 */
function shortNamePatterns(segment: string): readonly string[] {
  const dot = segment.lastIndexOf(".");
  const base = dot > 0 ? segment.slice(0, dot) : segment;
  const extension = dot > 0 ? segment.slice(dot + 1) : "";
  if (
    shortened(base, "") === base &&
    base.length <= 8 &&
    shortened(extension, "") === extension &&
    extension.length <= 3
  ) {
    // The name is a short name already: Windows generates no second form.
    return [];
  }
  const patterns = new Set<string>();
  for (const written of WRITTEN_FOR_DEL_AND_ABOVE) {
    const shortBase = shortened(base, written);
    const shortExtension = shortened(extension, written).slice(0, 3);
    const tail = shortExtension === "" ? "" : `\\.${escaped(shortExtension)}`;
    // Only a name that keeps three characters or more has this form: `A~1`
    // is another folder than `ağış`.
    if (shortBase.length >= 3) {
      patterns.add(`${escaped(shortBase.slice(0, 6))}~[0-9]+${tail}`);
    }
    // As many of the first two characters as the name keeps, none included.
    patterns.add(
      `${escaped(shortBase.slice(0, 2))}[0-9A-Fa-f]{4}~[0-9]+${tail}`,
    );
  }
  return [...patterns];
}

/**
 * The plain ASCII letters and digits that a code page's best fit can write
 * for one character, and the most of them that it writes for it: its own
 * letters without their marks (`ğ` is `g`, `İ` is `I`, a full-width `Ａ` is
 * `A`, `ﬁ` is `fi`), and the letters that `BEST_FIT_LETTERS` holds for it
 * beyond those (`ı` is `i`, `ß` is `s`, `α` is `a`), of which a code page
 * writes one.
 */
function bestFit(character: string): {
  readonly letters: string;
  readonly most: number;
} {
  const plain = character.normalize("NFKD").replace(/\p{M}/gu, "");
  const own = /^[A-Za-z0-9]+$/.test(plain) ? plain : "";
  const more = BEST_FIT_LETTERS.get(character) ?? "";
  return {
    letters: own + more,
    most: Math.max(own.length, more === "" ? 0 : 1),
  };
}

/** A run of the characters of U+0080 and above in a name, captured. */
const ABOVE_ASCII = /([\u0080-\uffff]+)/;

/**
 * A character class of `units`, each one UTF-16 unit, written as its escape
 * so that none of them reads as the syntax of the class.
 */
function unitClass(units: Iterable<string>): string {
  let written = "";
  for (const unit of units) {
    written += `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`;
  }
  return `[${written}]`;
}

/**
 * What a run of characters of U+0080 and above in a name is matched as
 * besides its own spelling: from one to `most` of `units`, each one UTF-16
 * unit.
 */
interface BrokenRun {
  readonly units: ReadonlySet<string>;
  readonly most: number;
}

/**
 * The broken spelling of a run of characters of U+0080 and above in a name:
 * the run written by a command as U+FFFD, as `?`, or as the plain ASCII
 * letters of its best fit (Project Manager decision of 2026-12-24, which
 * accepts that a sibling folder whose name differs from the folder's only in
 * such letters is replaced as well). A code page that does not hold a
 * character writes `?` for it (two for a character beyond U+FFFF) or a
 * letter of its best fit, and a byte that UTF-8 cannot read is read as
 * U+FFFD: one for each byte that starts no character, and one for up to
 * three bytes that start one but do not complete it, so a run can be fewer
 * U+FFFD than characters, or more.
 *
 * How a run is matched is this tool's own: as any text of U+FFFD, `?`, and
 * the letters of the best fit of its characters, of at least one character
 * and at most four for each UTF-16 unit of the run (or the letters of a
 * character's own best fit, where they are more). None of them is a
 * separator. The run's own characters are not among them: what a code page
 * writes for them, read as UTF-8, is not one of them, except by a chance
 * misreading (code page 1251 writes `Рё` in the bytes of `и`), so a text
 * that holds them is the run in its own spelling or the name of another
 * folder (`项目` next to `中文项目`), which is not replaced. A `?` right
 * after such a run can be taken for one of its letters.
 */
function brokenRun(run: string): BrokenRun {
  const units = new Set<string>(["\ufffd", "?"]);
  let most = 0;
  for (const character of run) {
    const fit = bestFit(character);
    for (const letter of fit.letters) {
      units.add(letter);
    }
    most += Math.max(4 * character.length, fit.most);
  }
  return { units, most };
}

/**
 * One UTF-16 unit as a pattern without the `u` flag compares it where it
 * ignores case (ECMAScript, `Canonicalize`): its upper case, unless that is
 * more than one unit, or an ASCII character for one that is none.
 */
function caseFolded(unit: string): string {
  const upper = unit.toUpperCase();
  return upper.length !== 1 || (unit >= "\u0080" && upper < "\u0080")
    ? unit
    : upper;
}

/**
 * A part of a name that holds a run of characters of U+0080 and above: a
 * run, which matches in its own spelling or in its broken one, or the ASCII
 * characters between two runs, which match in their own spelling only.
 */
interface NamePart {
  /** The part's own spelling, as its UTF-16 units. */
  readonly own: readonly string[];
  /** The broken spelling of a run, and null for ASCII characters. */
  readonly broken: BrokenRun | null;
  /** The fewest and the most units that the parts before this one take. */
  readonly from: number;
  readonly to: number;
}

/**
 * A name that holds a run of characters of U+0080 and above. Its long form
 * is matched in code (`longNameEnd`) and not by a pattern, because the
 * letters of a run can also be the ASCII characters that follow it (`ğg`,
 * where the best fit of `ğ` is `g`, and `idée`, where that of `é` is `e`).
 * A text can then be split among the parts in more than one place, and a
 * pattern that fails after the name tries every way to split it: for a name
 * of twelve such runs that is up to four ways for each of them, and one
 * line held the main process for a second.
 */
interface RunName {
  /**
   * A pattern without such a choice that matches wherever the long form
   * does: from the fewest to the most units that the long form takes, of
   * any that it can hold. What must follow the name is not in it.
   *
   * It misses no match of the long form:
   * - every unit that the long form can match is in the class: the name's
   *   own, and those of the broken spelling of each run;
   * - the long form matches one unit for each ASCII character and, for each
   *   run, one at least and, at most, the longer of the run and the most of
   *   its broken spelling. The pattern has no `u` flag, so a character
   *   beyond U+FFFF is two units in both.
   */
  readonly loose: string;
  /** The pattern of any units that the long form can hold, up to its most. */
  readonly held: string;
  /** The parts of the long form, in order. */
  readonly parts: readonly NamePart[];
  /** The patterns of the name's short (8.3) forms, none off Windows. */
  readonly shortNames: readonly string[];
}

/** `name` as a name that holds a run, or null where it holds none. */
function runNameOf(name: string, shortNames: boolean): RunName | null {
  const parts: NamePart[] = [];
  const units = new Set<string>();
  let least = 0;
  let most = 0;
  // The runs are at the odd places of the split, because it captures them.
  for (const [index, part] of name.split(ABOVE_ASCII).entries()) {
    if (part === "") {
      continue;
    }
    // `split("")` cuts a text into its UTF-16 units, as a pattern without
    // the `u` flag reads it.
    const own = part.split("");
    const broken = index % 2 === 1 ? brokenRun(part) : null;
    parts.push({ own, broken, from: least, to: most });
    for (const unit of [...own, ...(broken?.units ?? [])]) {
      units.add(unit);
    }
    least += broken === null ? own.length : 1;
    most += Math.max(own.length, broken?.most ?? 0);
  }
  if (parts.every((part) => part.broken === null)) {
    return null;
  }
  return {
    loose: `${unitClass(units)}{${least},${most}}`,
    held: `${unitClass(units)}{0,${most}}`,
    parts,
    shortNames: shortNames ? shortNamePatterns(name) : [],
  };
}

/** The pattern of a name without such a run: itself, or a short name. */
function plainNamePattern(name: string, shortNames: boolean): string {
  const forms = [escaped(name), ...(shortNames ? shortNamePatterns(name) : [])];
  return `(?:${forms.join("|")})`;
}

/**
 * One spelling of the folder as the parts that match it one after another: a
 * name that holds a run of characters of U+0080 and above, and the pattern
 * of everything between two such names. Null where the spelling names no
 * folder of its own (a drive root, a bare separator): a match of such a
 * spelling would replace every separator of the output.
 *
 * A run of separators matches a run of either separator of any length, so
 * that a path which a command wrote with the other separator, or doubled for
 * its own quoting (`C:\\repo`, which a program that prints JSON writes), is
 * the same path here.
 *
 * A spelling that begins with a separator (`/home/me/repo`, `\\server\share`,
 * and the `\\?\` forms) can start a match at one place of a run of
 * separators only: its first separator, or, where a name's character comes
 * right before the run (`-I\\server\share`, `x//repo`), its second, because
 * the look-behind before the folder (`SEGMENT_END`) refuses the first. That
 * is the place where a try from anywhere in the run would first match,
 * because what follows the run decides alone whether it matches, and a
 * match never ends inside a run (no spelling ends with a separator); so
 * the matches are the same as where every place was tried. Tried at every
 * place, each try read to the run's end before it failed, which took time
 * that grew with the square of the run: 64 Ki slashes in a command's
 * output held the main process for 20 seconds or more. Right after a
 * complete escape sequence (`ESCAPE_SEQUENCE`) the folder's look-behind
 * accepts the first as well; the second is then tried only where the first
 * failed, so such a run is read twice, which stays linear.
 */
function spellingParts(
  spelling: string,
  shortNames: boolean,
): readonly (string | RunName)[] | null {
  if (spelling === "" || /[\\/]$/.test(spelling)) {
    return null;
  }
  const parts: (string | RunName)[] = [];
  let pattern = "";
  let names = 0;
  for (const part of spelling.split(/([\\/]+)/)) {
    if (part === "") {
      continue;
    }
    if (/^[\\/]+$/.test(part)) {
      pattern +=
        pattern === "" && parts.length === 0
          ? `(?:(?<![\\\\/])|(?<=${SEGMENT_END}[\\\\/]))[\\\\/]+`
          : "[\\\\/]+";
      continue;
    }
    const runName = runNameOf(part, shortNames);
    if (runName === null) {
      pattern += plainNamePattern(part, shortNames);
    } else {
      if (pattern !== "") {
        parts.push(pattern);
      }
      parts.push(runName);
      pattern = "";
    }
    // A drive letter, and the `?` and `UNC` of a prefixed path, are the
    // root's own and no name under it.
    if (!/^(?:[A-Za-z]:|\?|UNC)$/i.test(part)) {
      names += 1;
    }
  }
  if (pattern !== "") {
    parts.push(pattern);
  }
  return names === 0 ? null : parts;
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
 * A name that holds a run of characters of U+0080 and above, as a step of a
 * spelling of the folder: its long form, or else a short one, each followed
 * by what must follow the name. Each pattern is sticky.
 */
interface NameStep {
  readonly loose: RegExp;
  readonly held: RegExp;
  readonly parts: readonly NamePart[];
  /** What must follow the name; it takes no character. */
  readonly after: RegExp;
  /** A short form and what must follow it, or null where there is none. */
  readonly short: RegExp | null;
  /** Whether the case of a letter is ignored. */
  readonly ignoreCase: boolean;
}

/**
 * A pattern of the folder, in two stages (`matchFrom`). A folder without a
 * name that holds a run is matched by the first alone, and the second only
 * repeats it.
 */
interface FolderPattern {
  /**
   * Matches at every place where a spelling of the folder does, and also
   * where the text only could be one (`RunName.loose`).
   */
  readonly places: RegExp;
  /** The steps of each spelling, in the order in which they are tried. */
  readonly spellings: readonly (readonly (RegExp | NameStep)[])[];
  /**
   * Whether a match ends at the farthest end that a spelling, and the long
   * and the short form of a name in it, give at its place, and not at the
   * first that is found. Without a boundary after the folder the long form
   * can end inside the short one: for a name `idé`, `IDE4F2~1` begins with
   * its broken spelling `IDE`.
   * A name's own spelling still comes before its broken one.
   */
  readonly farthest: boolean;
}

/** The patterns of the repository's folder in a command's output. */
interface FolderPatterns {
  /**
   * The folder between the boundaries: what the replacement replaces. It
   * starts at the start of the text, after a character that is no
   * `SEGMENT_END`, right after a complete escape sequence
   * (`ESCAPE_SEQUENCE`), or, on Windows, at a drive letter and its colon,
   * whatever comes before them (`DRIVE`), and it ends where no
   * `NAME_CHARACTER` follows it. After a sequence, a spelling that begins
   * with a separator matches from the first separator of a run, as it does
   * after a space (`spellingParts`).
   */
  readonly folder: FolderPattern;
  /**
   * A whole spelling of the folder without the boundaries around it, so also
   * one that a name's character continues before or after it, which the
   * replacement leaves as it is: `-I/real/repo`, a sibling `<folder>-old`.
   * A cut moves back to the start of one that spans it
   * (`beforeWholeSpelling`), so it ends as far as a spelling of the folder
   * reaches (`FolderPattern.farthest`). The look-behind before a first
   * separator (`spellingParts`) stays, so that a run of separators is read
   * at most twice.
   */
  readonly wholeSpelling: FolderPattern;
}

/**
 * The pattern of the folder in any of `spellings`, between `start`, where
 * the folder starts, and `end`, what must follow it.
 */
function folderPattern(
  spellings: readonly (readonly (string | RunName)[])[],
  start: string,
  end: string,
  ignoreCase: boolean,
  farthest: boolean,
): FolderPattern {
  const flags = ignoreCase ? "i" : "";
  const loose = spellings.map((parts) =>
    parts
      .map((part) =>
        typeof part === "string"
          ? part
          : `(?:${[part.loose, ...part.shortNames].join("|")})`,
      )
      .join(""),
  );
  return {
    places: new RegExp(`${start}(?:${loose.join("|")})${end}`, `g${flags}`),
    spellings: spellings.map((parts) =>
      parts.map((part, index) => {
        const last = index === parts.length - 1;
        if (typeof part === "string") {
          return new RegExp(`${part}${last ? end : ""}`, `y${flags}`);
        }
        // Between two names there is a separator.
        const after = last ? end : "(?=[\\\\/])";
        return {
          loose: new RegExp(`${part.loose}${after}`, `y${flags}`),
          held: new RegExp(part.held, `y${flags}`),
          parts: ignoreCase
            ? part.parts.map(({ own, broken, from, to }) => ({
                own: own.map(caseFolded),
                broken: broken && {
                  units: new Set([...broken.units].map(caseFolded)),
                  most: broken.most,
                },
                from,
                to,
              }))
            : part.parts,
          after: new RegExp(after, "y"),
          short:
            part.shortNames.length === 0
              ? null
              : new RegExp(
                  `(?:${part.shortNames.join("|")})${after}`,
                  `y${flags}`,
                ),
          ignoreCase,
        };
      }),
    ),
    farthest,
  };
}

/**
 * The patterns that match the repository's folder in a command's output, or
 * null when none of the folders has a spelling worth matching. Windows and
 * macOS ignore the case of a path, so the patterns do there too; Linux does
 * not, where two spellings that differ in case are two folders.
 */
function folderPatterns(
  folders: readonly string[],
  platform: NodeJS.Platform,
): FolderPatterns | null {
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
    .map((spelling) => spellingParts(spelling, windows))
    .filter((parts) => parts !== null);
  if (patterns.length === 0) {
    return null;
  }
  const ignoreCase = windows || platform === "darwin";
  // Where the folder starts. On Windows the starts are one look-ahead, so
  // that a place where two of them hold, such as a drive letter after a
  // space, is tried once: as alternatives, a place where the folder does not
  // match would be tried again from the second of them.
  const start = windows
    ? `(?=(?<!${SEGMENT_END})|(?<=${ESCAPE_SEQUENCE})|${DRIVE})`
    : `(?:(?<!${SEGMENT_END})|(?<=${ESCAPE_SEQUENCE}))`;
  return {
    folder: folderPattern(
      patterns,
      start,
      `(?!${NAME_CHARACTER})`,
      ignoreCase,
      false,
    ),
    wholeSpelling: folderPattern(patterns, "", "", ignoreCase, true),
  };
}

/**
 * Where the long form of a name that starts at `start` ends in `text`, or -1
 * where the name is not there: the end that a pattern of its parts would
 * find first, which tries a run in its own spelling before its broken one,
 * and the most units of a broken one first.
 *
 * The parts are gone through once each, from the last to the first, and for
 * each place that the name can reach it is noted where the name ends when
 * the part starts there. Every split of the text is covered so. For one
 * place in a text, each name costs at most its own length times the
 * characters that it can take, apart from a run of periods, which is read to
 * its end. No split is tried on its own.
 */
function longNameEnd(name: NameStep, text: string, start: number): number {
  name.loose.lastIndex = start;
  if (!name.loose.test(text)) {
    return -1;
  }
  // The units from `start` on that the long form can hold, and none after
  // them: the name cannot end there, and `after` would read a run of periods
  // that follows several places again for each of them.
  name.held.lastIndex = start;
  const units = (name.held.exec(text)?.[0] ?? "").split("");
  if (name.ignoreCase) {
    units.forEach((unit, at) => (units[at] = caseFolded(unit)));
  }
  // For each place, counted from `start`: where the name ends when the parts
  // gone through so far start there, or -1.
  let ends: number[] = [];
  for (let at = 0; at <= units.length; at += 1) {
    name.after.lastIndex = start + at;
    ends.push(name.after.test(text) ? start + at : -1);
  }
  for (const { own, broken, from, to } of [...name.parts].reverse()) {
    const before = new Array<number>(ends.length).fill(-1);
    // The farthest place that the broken spelling reaches from `at`, and the
    // farthest up to it from which the rest of the name matches. Both only
    // go down with `at`, so the two loops together go over the places once.
    // They begin as far after the last place where the part can start as the
    // broken spelling reaches from there.
    const last = Math.min(units.length, to + (broken?.most ?? 0));
    let reach = last;
    let next = last;
    for (let at = last; at >= from; at -= 1) {
      const end = ends[at + own.length] ?? -1;
      if (end >= 0 && own.every((unit, index) => units[at + index] === unit)) {
        before[at] = end;
      }
      if (broken === null) {
        continue;
      }
      if (at < units.length && !broken.units.has(units[at] ?? "")) {
        reach = at;
      }
      reach = Math.min(reach, at + broken.most);
      while (next > at && (next > reach || (ends[next] ?? -1) < 0)) {
        next -= 1;
      }
      if (next > at && before[at] === -1) {
        before[at] = ends[next] ?? -1;
      }
    }
    ends = before;
  }
  return ends[0] ?? -1;
}

/**
 * Where a spelling of the folder that starts at `start` ends, or -1. A name
 * that another one follows ends in one place only, before the next
 * separator, in its long form and in its short one, so what follows it
 * cannot need another end of it.
 */
function spellingEnd(
  steps: readonly (RegExp | NameStep)[],
  text: string,
  start: number,
  farthest: boolean,
): number {
  let end = start;
  for (const step of steps) {
    const from = end;
    end = -1;
    let pattern: RegExp | null = null;
    if (step instanceof RegExp) {
      pattern = step;
    } else {
      end = longNameEnd(step, text, from);
      if (end < 0 || farthest) {
        pattern = step.short;
      }
    }
    if (pattern !== null) {
      pattern.lastIndex = from;
      if (pattern.test(text)) {
        end = Math.max(end, pattern.lastIndex);
      }
    }
    if (end < 0) {
      return -1;
    }
  }
  return end;
}

/**
 * The first match of `pattern` in `text` that starts at `from` or after it
 * and before `until`, or null: the first place that could be the folder and
 * is.
 */
function matchFrom(
  pattern: FolderPattern,
  text: string,
  from: number,
  until: number,
): { readonly start: number; readonly end: number } | null {
  const { places, spellings, farthest } = pattern;
  places.lastIndex = from;
  for (
    let place = places.exec(text);
    place !== null && place.index < until;
    place = places.exec(text)
  ) {
    const start = place.index;
    let end = -1;
    for (const steps of spellings) {
      if (end < 0 || farthest) {
        end = Math.max(end, spellingEnd(steps, text, start, farthest));
      }
    }
    if (end >= 0) {
      return { start, end };
    }
    places.lastIndex = start + 1;
  }
  return null;
}

/**
 * A text of a command with the repository's folder replaced, and the places
 * where the replacement wrote the placeholder, which a cut must not split
 * (`beforeSplit`).
 */
interface ReplacedText {
  readonly text: string;
  /** The index in `text` at which each placeholder starts, in order. */
  readonly placeholders: readonly number[];
}

/**
 * `text` with every match of `pattern` replaced by the placeholder, and the
 * places of the placeholders.
 */
function replaceFolder(text: string, pattern: FolderPattern): ReplacedText {
  const placeholders: number[] = [];
  let replaced = "";
  let end = 0;
  for (
    let match = matchFrom(pattern, text, 0, text.length);
    match !== null;
    match = matchFrom(pattern, text, end, text.length)
  ) {
    replaced += text.slice(end, match.start);
    placeholders.push(replaced.length);
    replaced += SHELL_FOLDER_PLACEHOLDER;
    end = match.end;
  }
  return { text: replaced + text.slice(end), placeholders };
}

/**
 * Whether the streams of an answer may have stopped in the middle of a
 * write, so that a text can end with the start of the folder: the runner's
 * output bound cut them (`truncated`); the runner killed the process tree at
 * a bound (`timeout`, `output_limit`), and a program that buffers its output
 * writes it in blocks, so its last write before the kill can end at any
 * byte; or the command did not end with the exit code 0. A crash, an abort
 * or a kill can end a program in the middle of a write, and the interpreter
 * that the runner started then answers with a code of its own, which no
 * number tells from the code of a program that failed by itself. The runner
 * also stops reading a short while after the exit where a program that the
 * command left behind still holds the streams (`streamsOpen`), and that
 * program can be in the middle of its output. Any other answer, `exited`
 * with the exit code 0, `truncated: false` and closed streams, is taken as
 * written to its end.
 */
function mayBeUnfinished(answer: ShellAnswer, streamsOpen: boolean): boolean {
  return (
    answer.truncated ||
    answer.result !== "exited" ||
    answer.exitCode !== 0 ||
    streamsOpen
  );
}

/**
 * How a text of an answer is cut, for one repository: by the drop of an
 * unfinished last line, and by the cut to the answer bound.
 */
interface CutRule {
  /**
   * L: the UTF-16 units that the drop takes from a last line longer than
   * that, before its cut moves back (`withoutUnfinishedLine`), and how far
   * before a cut a whole spelling that spans it is looked for
   * (`beforeWholeSpelling`).
   */
  readonly bound: number;
  /** Whether a spelling of the folder holds a line end of its own. */
  readonly acrossLines: boolean;
  /** `FolderPatterns.wholeSpelling`. */
  readonly wholeSpelling: FolderPattern;
}

/**
 * The cuts of a text for the folders of one repository.
 *
 * L is eight units for each unit of the longest spelling of the folder, its
 * prefixed forms included, and 64 more. It is chosen to hold a start of a
 * match, and a match can be longer than its spelling: a separator that a
 * command doubled for its own quoting takes two units, and four where it
 * was doubled again (a path in JSON inside JSON); a unit of a run of
 * characters of U+0080 and above takes at most four (`brokenRun`);
 * and a short (8.3) name takes at most twelve characters (eight, a period
 * and three), which is at most eight for each unit of the name that it
 * stands for (`_1A2B~1` for a name `ğ` of one unit). Eight units for each
 * unit cover all of these together, and the 64 units are a margin.
 */
function cutRule(
  folders: readonly string[],
  windows: boolean,
  wholeSpelling: FolderPattern,
): CutRule {
  const spellings = folders.flatMap((folder) => spellingsOf(folder, windows));
  const longest = Math.max(0, ...spellings.map((spelling) => spelling.length));
  return {
    bound: 8 * longest + 64,
    acrossLines: spellings.some((spelling) => /[\n\r]/.test(spelling)),
    wholeSpelling,
  };
}

/**
 * Where a cut of `text` at `cut` falls: at `cut`, or at the start of a whole
 * spelling of the folder that spans it, so that what the cut keeps does not
 * end in the start of that spelling. The replacement leaves a spelling that
 * a name's character continues before or after it
 * (`FolderPatterns.wholeSpelling`), and a cut inside it would keep its
 * start, which neither the replacement nor the dispatcher's rule sees.
 *
 * A whole spelling is looked for from L units before the cut, also where it
 * starts inside an earlier one, and spellings that overlap are taken
 * together: the cut moves back to the start of the first of them, and the
 * search repeats from there until no whole spelling spans the cut. Moving
 * back only keeps less, so a text that fitted a bound still fits it.
 */
function beforeWholeSpelling(text: string, cut: number, rule: CutRule): number {
  const pattern = rule.wholeSpelling;
  let moved = cut;
  do {
    cut = moved;
    // The start and the end of the spellings found so far that overlap.
    let start = 0;
    let end = 0;
    for (
      let match = matchFrom(pattern, text, Math.max(0, cut - rule.bound), cut);
      match !== null;
      // The next spelling can start inside this one.
      match = matchFrom(pattern, text, match.start + 1, cut)
    ) {
      if (match.start >= end) {
        start = match.start;
      }
      end = Math.max(end, match.end);
      if (end > cut) {
        moved = start;
        break;
      }
    }
  } while (moved < cut);
  return cut;
}

/**
 * Where a cut of a replaced text at `cut` falls: before a whole spelling of
 * the folder that spans it (`beforeWholeSpelling`), and then at the start of
 * a placeholder that the replacement wrote, where it would split one, so
 * that what is kept never ends in a part of a placeholder, which a reader
 * would take for output. The same text where the command wrote it itself is
 * output, and is cut as any other. The text can be the start of the text
 * that `placeholders` was made for, as their places are the same in it.
 */
function beforeSplit(
  replaced: ReplacedText,
  cut: number,
  rule: CutRule,
): number {
  const before = beforeWholeSpelling(replaced.text, cut, rule);
  return (
    replaced.placeholders.find(
      (start) =>
        start < before && before < start + SHELL_FOLDER_PLACEHOLDER.length,
    ) ?? before
  );
}

/**
 * A text of an answer that may be unfinished (`mayBeUnfinished`), without
 * its unfinished last line: what follows its last line end (`\n` or `\r`),
 * and of a line longer than L only the last L units.
 *
 * A match of the folder holds no line end, unless a spelling of the folder
 * holds one itself, so a start of the folder that a stream stopped in
 * begins on the stream's last line; and such a start is shorter than a
 * match, which L is chosen to hold (`cutRule`). Of a longer line only the
 * last L units go, and more only where the cut moves back (below), because
 * output that a command writes without a line end, such as a minified file
 * or a program's own bytes, can be most of an answer. Where a spelling of
 * the folder holds a line end, the last L units are dropped whatever lines
 * they hold.
 *
 * The cut moves back to the start of a whole spelling of the folder or of a
 * placeholder that spans it (`beforeSplit`), and to the start of a surrogate
 * pair, so that what is kept never ends in half of a character.
 */
function withoutUnfinishedLine(replaced: ReplacedText, rule: CutRule): string {
  const { text } = replaced;
  const lineEnd = rule.acrossLines
    ? -1
    : Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r"));
  let cut = Math.max(lineEnd + 1, text.length - rule.bound);
  cut = beforeSplit(replaced, cut, rule);
  const before = text.charCodeAt(cut - 1);
  const after = text.charCodeAt(cut);
  if (
    before >= 0xd800 &&
    before <= 0xdbff &&
    after >= 0xdc00 &&
    after <= 0xdfff
  ) {
    cut -= 1;
  }
  return text.slice(0, cut);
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

/** What the cut to the answer bound must not split (`beforeSplit`). */
interface AnswerCuts {
  readonly rule: CutRule;
  /** `ReplacedText.placeholders` of each text. */
  readonly stdout: readonly number[];
  readonly stderr: readonly number[];
}

/**
 * The answer cut to `maxBytes` of its own JSON text.
 *
 * **Standard output gives way first**, and standard error is cut only once
 * standard output is gone: the error text is the shorter and the more
 * telling of the two, and a command that failed says why it failed there.
 * **A cut is always marked**: `truncated` is true whenever either text was
 * cut here, exactly as it is when the runner's output bound cut them, so an
 * answer with `truncated: false` holds all that the runner read.
 *
 * The bound is measured, never estimated: the texts are cut against the
 * encoded size of this very answer, with the JSON wrapper and every escape
 * counted, and the result is measured again, so no ratio between the bytes
 * of output and the bytes of JSON is assumed anywhere.
 *
 * A cut that lands inside a whole spelling of the folder that the
 * replacement left, or inside a placeholder that it wrote, moves back to its
 * start (`beforeSplit`), where `cuts` are given: the start of a spelling
 * that the cut would keep is seen neither by the replacement nor by the
 * dispatcher's rule. A shorter text fits as well.
 */
function fitShellAnswer(
  answer: ShellAnswer,
  maxBytes: number,
  cuts: AnswerCuts | null,
): ShellAnswer {
  if (answerBytes(answer) <= maxBytes) {
    return answer;
  }
  // What the two texts may take together: the bound less everything else of
  // the answer, the four quotes of the two texts included.
  const wrapper = answerBytes({ ...answer, stdout: "", stderr: "" });
  const room = maxBytes - wrapper;
  /**
   * `text`, the text of `stream`, cut to `budget` bytes inside a JSON
   * string, and back to the start of what the cut must not split.
   */
  const cut = (
    stream: "stdout" | "stderr",
    text: string,
    budget: number,
  ): string => {
    const kept = cutToEncoded(text, budget);
    if (cuts === null || kept.length === text.length) {
      return kept;
    }
    const replaced = { text, placeholders: cuts[stream] };
    return text.slice(0, beforeSplit(replaced, kept.length, cuts.rule));
  };
  let { stdout, stderr } = answer;
  const errorBytes = encodedLength(stderr);
  if (errorBytes > room) {
    stderr = cut("stderr", stderr, room);
    stdout = "";
  } else {
    stdout = cut("stdout", stdout, room - errorBytes);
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
      stderr = cut("stderr", stderr, Math.max(0, encodedLength(stderr) - over));
    } else {
      stdout = cut("stdout", stdout, Math.max(0, encodedLength(stdout) - over));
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
 * folder replaced by the placeholder in both texts, the unfinished last line
 * of each dropped where the streams may have stopped in the middle of a
 * write (`mayBeUnfinished`), and then the answer cut to `maxBytes` of its
 * own JSON text. The replacement comes first: a whole match is then one
 * placeholder, which no cut splits, where a drop of the raw text could cut a
 * match in two and keep its start; and the replacement changes the size of
 * the texts, which the cut measures. A spelling of the folder that the
 * replacement left, because a name's character continues it, is text that
 * either cut could split, so both look for one across the cut as well
 * (`beforeSplit`).
 */
export function shellAnswerOf(options: {
  readonly answer: ShellAnswer;
  /** Whether the streams were still open when the runner answered. */
  readonly streamsOpen: boolean;
  /** Every spelling of the repository's folder that the tool holds. */
  readonly folders: readonly string[];
  readonly platform: NodeJS.Platform;
  readonly maxBytes: number;
}): ShellAnswer {
  const { answer } = options;
  const patterns = folderPatterns(options.folders, options.platform);
  if (patterns === null) {
    // No spelling of the folder is worth matching (a drive root, which
    // starts every path on the drive), so there is no start of one to drop
    // either.
    return fitShellAnswer(answer, options.maxBytes, null);
  }
  const rule = cutRule(
    options.folders,
    options.platform === "win32",
    patterns.wholeSpelling,
  );
  const stdout = replaceFolder(answer.stdout, patterns.folder);
  const stderr = replaceFolder(answer.stderr, patterns.folder);
  const cuts = {
    rule,
    stdout: stdout.placeholders,
    stderr: stderr.placeholders,
  };
  if (!mayBeUnfinished(answer, options.streamsOpen)) {
    return fitShellAnswer(
      { ...answer, stdout: stdout.text, stderr: stderr.text },
      options.maxBytes,
      cuts,
    );
  }
  const keptStdout = withoutUnfinishedLine(stdout, rule);
  const keptStderr = withoutUnfinishedLine(stderr, rule);
  return fitShellAnswer(
    {
      ...answer,
      stdout: keptStdout,
      stderr: keptStderr,
      // Texts that lost a line are less than what the command wrote, and
      // the agent must not read the answer as whole.
      truncated:
        answer.truncated ||
        keptStdout.length < stdout.text.length ||
        keptStderr.length < stderr.text.length,
    },
    options.maxBytes,
    cuts,
  );
}
