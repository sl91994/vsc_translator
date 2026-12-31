import type { RichPart } from '../protection/protect';

/** Characters that take up two columns in the fonts of editors. */
const WIDE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60\uffe0-\uffe6\p{Emoji_Presentation}]/u;

/** Characters that are drawn on top of the previous one. */
const COMBINING = /\p{M}|[\u200b-\u200d]/u;

/** Punctuation that belongs to the word after it. All other punctuation joins the one before. */
const OPENING = /^[([{<「『（【［〈《“‘]+$/u;

/** Endings and particles of Japanese, which look odd at the start of a line. */
const HIRAGANA = /^\p{Script=Hiragana}+$/u;

/** Longest group of words that is kept together because of them. */
const MAX_GROUP_LENGTH = 12;

/** Longest line that is shown. The hover still shows everything. */
const MAX_COLUMNS = 400;

/** How much wider the lines get until a text fits, as a share of their width. */
const WIDTH_STEP = 0.05;

/** Space for one line of a translation. */
export interface LineSpace {
  /** Column at which the line starts. */
  readonly column: number;
  /** Width of the original text, in columns. */
  readonly width: number;
}

/** Returns how many columns a text takes up. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += COMBINING.test(char) ? 0 : WIDE.test(char) ? 2 : 1;
  return width;
}

/**
 * Distributes a translation over the lines of the original. Lines get as wide as the original
 * and only wider if the text would not fit otherwise. Unused lines are empty.
 */
export function fitText(
  parts: readonly RichPart[],
  lines: readonly LineSpace[],
  language: string,
): string[] {
  const words = splitWords(parts, language);
  const total = words.reduce((sum, word) => sum + displayWidth(word), 0);
  const available = (right: number): number =>
    lines.reduce((sum, { column }) => sum + Math.max(0, right - column), 0);

  let right = Math.max(...lines.map(({ column, width }) => column + width));
  // Skip widths that cannot be enough, so that long texts take no longer than short ones.
  right += Math.max(0, Math.ceil((total - available(right)) / lines.length));
  for (;;) {
    const result = wrap(words, lines, right);
    if (result) return result.map(cutLine);
    right += Math.max(1, Math.floor(right * WIDTH_STEP));
  }
}

/** Puts words into lines, or returns undefined if there is not enough space. */
function wrap(
  words: readonly string[],
  lines: readonly LineSpace[],
  right: number,
): string[] | undefined {
  const result = lines.map(() => '');
  const widths = lines.map(() => 0);
  let current = 0;
  for (const word of words) {
    const width = displayWidth(word.trimEnd());
    while ((widths[current] ?? 0) + width > right - (lines[current]?.column ?? 0)) {
      current++;
      if (current >= lines.length) return undefined;
    }
    // Spaces between words are not needed at the start of a line.
    const text = result[current] === '' ? word.trimStart() : word;
    result[current] += text;
    widths[current] = (widths[current] ?? 0) + displayWidth(text);
  }
  return result.map((line) => line.trimEnd());
}

/** Splits a translation at the places where a line may end. */
function splitWords(parts: readonly RichPart[], language: string): string[] {
  const segmenter = createSegmenter(language);
  const words: string[] = [];
  let attachNext = false;
  const add = (word: string, attach: boolean): void => {
    if ((attach || attachNext) && words.length > 0) words[words.length - 1] += word;
    else words.push(word);
    attachNext = OPENING.test(word);
  };
  for (const { value, isCode } of parts) {
    const text = value.replace(/\s+/g, ' ');
    if (isCode) {
      add(text, false);
      continue;
    }
    for (const { segment, isWordLike } of segmenter.segment(text)) {
      const isEnding =
        HIRAGANA.test(segment) && (words.at(-1)?.length ?? 0) + segment.length <= MAX_GROUP_LENGTH;
      add(segment, isEnding || (!isWordLike && !OPENING.test(segment)));
    }
  }
  return words;
}

/** Creates a word splitter, falling back to English for unknown languages. */
function createSegmenter(language: string): Intl.Segmenter {
  const locale = Intl.Segmenter.supportedLocalesOf([language])[0] ?? 'en';
  return new Intl.Segmenter(locale, { granularity: 'word' });
}

/** Shortens a line that is too long to be useful. */
function cutLine(line: string): string {
  if (displayWidth(line) <= MAX_COLUMNS) return line;
  let width = 0;
  let length = 0;
  for (const char of line) {
    width += displayWidth(char);
    if (width >= MAX_COLUMNS) break;
    length += char.length;
  }
  return `${line.slice(0, length)}…`;
}
