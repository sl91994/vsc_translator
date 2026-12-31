import { displayWidth } from './width';

/** Characters written without spaces between words. */
const SPACELESS = /[\p{Script=Han}\u3041-\u30ff、。，．]/u;

/** Ends of sentences. Splitting there never tears one apart. */
const SENTENCE_END = /[。．！？!?]$/;

/** Commas, particles and other endings after which a Japanese sentence goes on. */
const UNFINISHED =
  /(?:[、，,（「『【([]|[はがをにでとのへもやて]|から|まで|より|ので|ため|とき|時|場合|際|[ばら]|つつ|または|および|かつ)$/;

/** Smallest width of lines that were probably wrapped because they were full, in columns. */
const MIN_FULL_WIDTH = 50;

/** Share of the longest line from which a line counts as full. */
const FULL_SHARE = 0.85;

/** Joins two lines of a paragraph, minding hyphens and languages without spaces. */
export function joinLines(left: string, right: string): string {
  if (left === '') return right;
  const spaceless = SPACELESS.test(left.slice(-1)) && SPACELESS.test(right.slice(0, 1));
  const hyphenated = /\p{L}-$/u.test(left) && /^\p{Ll}/u.test(right);
  return spaceless || hyphenated ? left + right : `${left} ${right}`;
}

/**
 * Tells whether a line stands for itself, although no blank line follows. Comments in Japanese
 * and Chinese often hold one statement per line without a full stop, and joining those would
 * change their meaning. Lines in other languages are always joined.
 *
 * @param longest Width of the longest line in the comment.
 */
export function isStatement(line: string, longest: number): boolean {
  if (!SPACELESS.test(line)) return false;
  if (SENTENCE_END.test(line)) return true;
  if (UNFINISHED.test(line)) return false;
  return displayWidth(line) < Math.max(MIN_FULL_WIDTH, longest * FULL_SHARE);
}
