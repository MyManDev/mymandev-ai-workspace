/**
 * The small marks beside a name: the first letters of a person's or an
 * agent's name, and the color of a project's square. They only help to find
 * a row again; the name always stands beside them.
 */

/** How many colors a project's square has (`--color-tint-1` and so on). */
export const PROJECT_TINTS = 5;

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The first letter or digit of a word, with its marks, in upper case. */
function firstLetter(word: string): string | undefined {
  for (const { segment } of characters.segment(word)) {
    if (LETTER_OR_DIGIT.test(segment)) {
      return segment.toLocaleUpperCase();
    }
  }
  return undefined;
}

/**
 * The first letter of the first and of the last word of a name, or "?" for
 * a name without a letter or digit.
 */
export function initials(name: string): string {
  const letters = name
    .split(/\s+/)
    .map(firstLetter)
    .filter((letter) => letter !== undefined);
  const [first] = letters;
  if (first === undefined) {
    return "?";
  }
  return letters.length === 1 ? first : first + (letters.at(-1) ?? "");
}

/**
 * The color of a project's square, 1 to `PROJECT_TINTS`, from its ID, so
 * that it stays the same when the list changes.
 */
export function projectTint(projectId: string): number {
  let sum = 0;
  for (const character of projectId) {
    sum = (sum * 31 + (character.codePointAt(0) ?? 0)) % 65_521;
  }
  return (sum % PROJECT_TINTS) + 1;
}
