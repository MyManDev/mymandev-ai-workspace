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
//    refuse either. The line is dropped where the answer says that its
//    streams may have stopped so (`mayBeUnfinished`): `truncated` is true,
//    `result` is not `exited`, or `exitCode` is null. An answer that is
//    `exited` with an exit code and not `truncated` is not touched.
// 3. **The answer is cut to the bound that the tool promises**
//    (`fitShellAnswer`). The bound is a bound of the answer's own JSON text,
//    measured, not of the bytes of output that were read: JSON escaping
//    makes 256 KiB of a real log into more than 256 KiB of JSON, and an
//    answer larger than the caller's budget is dropped whole, so the agent
//    would get nothing of a command that ran.
//
// Both cuts, the drop of rule 2 and the cut of rule 3, move back to the
// start of a whole spelling of the folder that the replacement left and
// that spans the cut, as `beforeWholeSpelling` finds one.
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
 * The colon is what frees the place: `segmentPattern` gives the drive letter
 * a short (8.3) form as well (`C_1A2B~1`), which Windows never writes and a
 * name can hold, and a match that begins with it keeps the look-behind, as
 * one that begins with a separator does.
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

/** A run of the characters of U+0080 and above in a name. */
const ABOVE_ASCII = /[\u0080-\uffff]+/g;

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
 * The class that matches a run of characters of U+0080 and above in a
 * broken spelling (`aboveAsciiPattern`): its members, each one UTF-16 unit,
 * and the most of them that it matches for the run.
 */
function brokenRun(run: string): {
  readonly units: ReadonlySet<string>;
  readonly most: number;
} {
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
 * The pattern of a run of characters of U+0080 and above in a name: the run
 * in its own spelling, or written by a command as U+FFFD, as `?`, or as the
 * plain ASCII letters of its best fit (Project Manager decision of
 * 2026-12-24, which accepts that a sibling folder whose name differs from
 * the folder's only in such letters is replaced as well). A code page that
 * does not hold a character writes `?` for it (two for a character beyond
 * U+FFFF) or a letter of its best fit, and a byte that UTF-8 cannot read is
 * read as U+FFFD: one for each byte that starts no character, and one for up
 * to three bytes that start one but do not complete it, so a run can be
 * fewer U+FFFD than characters, or more.
 *
 * How a run is matched is this tool's own: as any text of U+FFFD, `?`, and
 * the letters of the best fit of its characters, of at least one character
 * and at most four for each UTF-16 unit of the run (or the letters of a
 * character's own best fit, where they are more). The bound keeps one run
 * cheap: the class holds no separator, so at one place in a text a run is
 * tried in at most that many ways. The run's own characters are not in the
 * class: what a code page writes for them, read as UTF-8, is not one of
 * them, except by a chance misreading (code page 1251 writes `Рё` in the
 * bytes of `и`), so a text that holds them is the run in its own spelling
 * or the name of another folder (`项目` next to `中文项目`), which is not
 * replaced. A `?` right after such a run can be taken for one of its
 * letters.
 */
function aboveAsciiPattern(run: string): string {
  const broken = brokenRun(run);
  return `(?:${escaped(run)}|${unitClass(broken.units)}{1,${broken.most}})`;
}

/**
 * The look-ahead in front of the long pattern of a name that holds a run of
 * characters of U+0080 and above, and nothing for a name that holds none:
 * from `least` to `most` of the characters that the pattern can match, and
 * then a character that does not continue a name, or the end of the text.
 *
 * The class of a run can hold the ASCII letter that follows the run (`ğg`,
 * where the class of `ğ` holds `g`, and `idée`, where the class of `é`
 * holds `e`), so a text can be split between the class and the letter in
 * more than one place. The look-ahead is one class with one bound, so its
 * own time is linear, and it refuses at once, before any split is tried, a
 * place where `least` to `most` of the class's characters are followed
 * neither by a character that ends a name nor by the end of the text.
 *
 * It refuses only a place where the pattern fails as well, so the matches
 * are the same as without it:
 * - every character that the pattern can match is in the class: the name's
 *   own characters, and U+FFFD, `?` and the best-fit letters of each run.
 *   The `i` flag of Windows and macOS folds the case of a class exactly as
 *   it folds the case of the pattern;
 * - the pattern matches from `least` to `most` UTF-16 units: each ASCII
 *   character one, and each run one at least and, at most, the longer of
 *   the run and the most of its class. The folder's pattern has no `u`
 *   flag, so a character beyond U+FFFF is two units, in the class as in the
 *   pattern;
 * - in a match of the folder, a name is followed by a separator, where it is
 *   not the folder's last name, and by a place where `NAME_CHARACTER` does
 *   not match, where it is (`folderPattern`); a separator is no
 *   `NAME_CHARACTER`.
 * So wherever the pattern matches and the folder's pattern goes on after
 * it, the class's characters reach the end of the name's match, and the
 * look-ahead holds there.
 */
function longNameLookAhead(name: string): string {
  const runs = [...name.matchAll(ABOVE_ASCII)].map((run) => run[0]);
  if (runs.length === 0) {
    return "";
  }
  // `split("")` cuts a text into its UTF-16 units, as a pattern without the
  // `u` flag reads it.
  const units = new Set<string>(name.split(""));
  let least = name.length;
  let most = name.length;
  for (const run of runs) {
    const broken = brokenRun(run);
    for (const unit of broken.units) {
      units.add(unit);
    }
    least += 1 - run.length;
    most += Math.max(run.length, broken.most) - run.length;
  }
  return `(?=${unitClass(units)}{${least},${most}}(?!${NAME_CHARACTER}))`;
}

/**
 * The pattern of a name in its long form: its ASCII characters as they are,
 * and each run of characters of U+0080 and above as `aboveAsciiPattern`
 * matches it, behind the look-ahead of `longNameLookAhead`.
 */
function longNamePattern(name: string): string {
  let pattern = longNameLookAhead(name);
  let end = 0;
  for (const run of name.matchAll(ABOVE_ASCII)) {
    pattern += escaped(name.slice(end, run.index)) + aboveAsciiPattern(run[0]);
    end = run.index + run[0].length;
  }
  return pattern + escaped(name.slice(end));
}

/** One path segment: its own name, or a short name of it on Windows. */
function segmentPattern(segment: string, shortNames: boolean): string {
  const forms = [
    longNamePattern(segment),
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
      pattern +=
        pattern === ""
          ? `(?:(?<![\\\\/])|(?<=${SEGMENT_END}[\\\\/]))[\\\\/]+`
          : "[\\\\/]+";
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
   * after a space (`spellingPattern`).
   */
  readonly folder: RegExp;
  /**
   * A whole spelling of the folder without the boundaries around it, so also
   * one that a name's character continues before or after it, which the
   * replacement leaves as it is: `-I/real/repo`, a sibling `<folder>-old`.
   * A cut moves back to the start of one that spans it
   * (`beforeWholeSpelling`). The look-behind before a first separator
   * (`spellingPattern`) stays, so that a run of separators is read at most
   * twice.
   */
  readonly wholeSpelling: RegExp;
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
    .map((spelling) => spellingPattern(spelling, windows))
    .filter((pattern): pattern is string => pattern !== null);
  if (patterns.length === 0) {
    return null;
  }
  const spelling = `(?:${patterns.join("|")})`;
  const flags = windows || platform === "darwin" ? "gi" : "g";
  // Where the folder starts. On Windows the starts are one look-ahead, so
  // that a place where two of them hold, such as a drive letter after a
  // space, is tried once: as alternatives, a place where the folder does not
  // match would be tried again from the second of them.
  const start = windows
    ? `(?=(?<!${SEGMENT_END})|(?<=${ESCAPE_SEQUENCE})|${DRIVE})`
    : `(?:(?<!${SEGMENT_END})|(?<=${ESCAPE_SEQUENCE}))`;
  return {
    folder: new RegExp(`${start}${spelling}(?!${NAME_CHARACTER})`, flags),
    wholeSpelling: new RegExp(spelling, flags),
  };
}

/**
 * A text of a command with the repository's folder replaced, and the places
 * where the replacement wrote the placeholder, which the drop of an
 * unfinished last line must not split (`withoutUnfinishedLine`).
 */
interface ReplacedText {
  readonly text: string;
  /** The index in `text` at which each placeholder starts, in order. */
  readonly placeholders: readonly number[];
}

/**
 * `text` with every match of `pattern` replaced by the placeholder: the text
 * that `text.replace(pattern, SHELL_FOLDER_PLACEHOLDER)` gives, with the
 * places of the placeholders kept.
 */
function replaceFolder(text: string, pattern: RegExp): ReplacedText {
  const placeholders: number[] = [];
  let replaced = "";
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    replaced += text.slice(end, match.index);
    placeholders.push(replaced.length);
    replaced += SHELL_FOLDER_PLACEHOLDER;
    end = match.index + match[0].length;
  }
  return { text: replaced + text.slice(end), placeholders };
}

/**
 * Whether the streams of an answer may have stopped in the middle of a
 * write, so that a text can end with the start of the folder: the runner's
 * output bound cut them (`truncated`); the runner killed the process tree at
 * a bound (`timeout`, `output_limit`), and a program that buffers its output
 * writes it in blocks, so its last write before the kill can end at any
 * byte; or the process that the runner started ended without an exit code
 * (`exitCode` null). Any other answer, `exited` with an exit code and
 * `truncated: false`, is taken as written to its end.
 */
function mayBeUnfinished(answer: ShellAnswer): boolean {
  return (
    answer.truncated || answer.result !== "exited" || answer.exitCode === null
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
  readonly wholeSpelling: RegExp;
}

/**
 * The cuts of a text for the folders of one repository.
 *
 * L is eight units for each unit of the longest spelling of the folder, its
 * prefixed forms included, and 64 more. It is chosen to hold a start of a
 * match, and a match can be longer than its spelling: a separator that a
 * command doubled for its own quoting takes two units, and four where it
 * was doubled again (a path in JSON inside JSON); a unit of a run of
 * characters of U+0080 and above takes at most four (`aboveAsciiPattern`);
 * and a short (8.3) name takes at most twelve characters (eight, a period
 * and three), which is at most eight for each unit of the name that it
 * stands for (`_1A2B~1` for a name `ğ` of one unit). Eight units for each
 * unit cover all of these together, and the 64 units are a margin.
 */
function cutRule(
  folders: readonly string[],
  windows: boolean,
  wholeSpelling: RegExp,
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
    pattern.lastIndex = Math.max(0, cut - rule.bound);
    for (
      let match = pattern.exec(text);
      match !== null && match.index < cut;
      match = pattern.exec(text)
    ) {
      if (match.index >= end) {
        start = match.index;
      }
      end = Math.max(end, match.index + match[0].length);
      if (end > cut) {
        moved = start;
        break;
      }
      // The next spelling can start inside this one.
      pattern.lastIndex = match.index + 1;
    }
  } while (moved < cut);
  return cut;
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
 * The cut moves back to the start of a whole spelling of the folder that
 * spans it (`beforeWholeSpelling`), then to the start of a placeholder that
 * the replacement wrote, where it would split one, and to the start of a
 * surrogate pair, so that what is kept never ends in a part of a
 * placeholder, which a reader would take for output, or in half of a
 * character.
 */
function withoutUnfinishedLine(replaced: ReplacedText, rule: CutRule): string {
  const { text, placeholders } = replaced;
  const lineEnd = rule.acrossLines
    ? -1
    : Math.max(text.lastIndexOf("\n"), text.lastIndexOf("\r"));
  let cut = Math.max(lineEnd + 1, text.length - rule.bound);
  cut = beforeWholeSpelling(text, cut, rule);
  const split = placeholders.find(
    (start) => start < cut && cut < start + SHELL_FOLDER_PLACEHOLDER.length,
  );
  if (split !== undefined) {
    cut = split;
  }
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
 *
 * A cut that lands inside a whole spelling of the folder that the
 * replacement left moves back to its start (`beforeWholeSpelling`), where a
 * `rule` is given: the start of it that the cut would keep is seen neither
 * by the replacement nor by the dispatcher's rule. A shorter text fits as
 * well.
 */
function fitShellAnswer(
  answer: ShellAnswer,
  maxBytes: number,
  rule: CutRule | null,
): ShellAnswer {
  if (answerBytes(answer) <= maxBytes) {
    return answer;
  }
  // What the two texts may take together: the bound less everything else of
  // the answer, the four quotes of the two texts included.
  const wrapper = answerBytes({ ...answer, stdout: "", stderr: "" });
  const room = maxBytes - wrapper;
  /**
   * `text` cut to `budget` bytes inside a JSON string, and back to the start
   * of a whole spelling of the folder that spans the cut.
   */
  const cut = (text: string, budget: number): string => {
    const kept = cutToEncoded(text, budget);
    return rule === null || kept.length === text.length
      ? kept
      : text.slice(0, beforeWholeSpelling(text, kept.length, rule));
  };
  let { stdout, stderr } = answer;
  const errorBytes = encodedLength(stderr);
  if (errorBytes > room) {
    stderr = cut(stderr, room);
    stdout = "";
  } else {
    stdout = cut(stdout, room - errorBytes);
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
      stderr = cut(stderr, Math.max(0, encodedLength(stderr) - over));
    } else {
      stdout = cut(stdout, Math.max(0, encodedLength(stdout) - over));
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
 * folder replaced by the placeholder in both texts, the unfinished last
 * line of each dropped where the answer says that the streams may have
 * stopped in the middle of a write (`mayBeUnfinished`), and then the answer
 * cut to `maxBytes` of its own JSON text. The replacement comes first: a
 * whole match is then one placeholder, which the drop never splits, where a
 * drop of the raw text could cut a match in two and keep its start; and the
 * replacement changes the size of the texts, which the cut measures. A
 * spelling of the folder that the replacement left, because a name's
 * character continues it, is text that either cut could split, so both
 * look for one across the cut (`beforeWholeSpelling`).
 */
export function shellAnswerOf(options: {
  readonly answer: ShellAnswer;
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
  if (!mayBeUnfinished(answer)) {
    return fitShellAnswer(
      { ...answer, stdout: stdout.text, stderr: stderr.text },
      options.maxBytes,
      rule,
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
    rule,
  );
}
