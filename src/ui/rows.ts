import { displayWidth } from '../segmentation/width';
import type { Placement } from './placement';

/**
 * Number of columns that every editor is assumed to show. The actual number is not known to
 * extensions. Shorter texts take up a single row, so their size does not matter.
 */
const MIN_COLUMNS = 80;

/** Smallest size of letters that is still easy to read, compared to the usual one. */
const MIN_SCALE = 0.75;

/**
 * Largest number of columns in front of a text for which it is certain to start in the first
 * row. Enough for the markers of nested lists.
 */
const MAX_LEAD = 20;

/** Text to draw on a line that the editor may break into several rows. */
export interface RowText {
  readonly line: number;
  /** Columns of the original text. */
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** Size of the letters, compared to the usual one. */
  readonly scale: number;
  /** Where the rows start. Missing if that is not known, or if more follows on the line. */
  readonly margin?:
    | {
        /** Columns in front of all rows but the first. */
        readonly rest: number;
        /** Further columns in front of the first row, such as those of a list marker. */
        readonly first: number;
      }
    | undefined;
  readonly isMixed: boolean;
}

/** Access to the document and the editor that the texts are drawn in. */
export interface RowContext {
  /** Returns a line of the document, or an empty text behind the end. */
  readonly lineText: (line: number) => string;
  /** Columns that a tab takes up. */
  readonly tabSize: number;
  /** Start of the first row on the screen, which may be in the middle of a line. */
  readonly top: { readonly line: number; readonly character: number };
  /** Lines that stay at the top when they are scrolled away, so that they are still complete. */
  readonly pinned?: ReadonlySet<number> | undefined;
}

/**
 * Prepares translations for an editor that breaks long lines into rows.
 *
 * The rows were made for the original, and there is no way to add any. A text that could need
 * more of them is therefore drawn smaller, so that it does not cover the next line. And since an
 * editor draws nothing that starts above the screen, a text whose first rows were scrolled away
 * starts at the first visible one instead.
 *
 * @param paragraphs Placements by paragraph. The letters of a paragraph all get the same size.
 */
export function layOutRows(
  paragraphs: readonly (readonly Placement[])[],
  { lineText, tabSize, top, pinned }: RowContext,
): RowText[] {
  const widthOf = (text: string): number =>
    displayWidth(text.replaceAll('\t', ' '.repeat(tabSize)));
  /** Widths of the originals and of their translations by line. */
  const lines = new Map<number, { original: number; translated: number }>();
  for (const { line, start, end, text } of paragraphs.flat()) {
    const sums = lines.get(line) ?? { original: 0, translated: 0 };
    lines.set(line, {
      original: sums.original + widthOf(lineText(line).slice(start, end)),
      translated: sums.translated + displayWidth(text),
    });
  }
  const scales = new Map(
    [...lines].map(([line, { original, translated }]) => {
      const width = widthOf(lineText(line));
      // Nobody misses an empty line below.
      const spare = lineText(line + 1).trim() === '' ? MIN_COLUMNS : 0;
      const available = Math.max(width, MIN_COLUMNS) + spare - (width - original);
      return [line, Math.min(1, Math.max(MIN_SCALE, available / translated))];
    }),
  );

  return paragraphs.flatMap((placements) => {
    const scale = Math.min(...placements.map(({ line }) => scales.get(line) ?? 1));
    return placements.flatMap(({ line, start, end, text, isMixed = false }): RowText[] => {
      const content = lineText(line);
      const rest = widthOf(/^\s*/.exec(content)?.[0] ?? '');
      const first = widthOf(content.slice(0, start)) - rest;
      const isAlone = content.slice(end).trim() === '';
      const row = { line, scale, isMixed };
      const isCut =
        line === top.line && !pinned?.has(line) && start < top.character && top.character < end;
      if (!isCut) {
        const margin = isAlone && first <= MAX_LEAD ? { rest, first } : undefined;
        return [{ ...row, start, end, text, margin }];
      }
      const hidden = widthOf(content.slice(start, top.character)) / scale;
      const visible = dropColumns(text, hidden);
      return [
        { ...row, start, end: top.character, text: '' },
        {
          ...row,
          start: top.character,
          end,
          text: visible,
          margin: isAlone ? { rest, first: 0 } : undefined,
        },
      ];
    });
  });
}

/** Removes the beginning of a text, but never a part of a word. */
function dropColumns(text: string, columns: number): string {
  let width = 0;
  let length = 0;
  for (const char of text) {
    width += displayWidth(char);
    if (width > columns) break;
    length += char.length;
  }
  if (/^\w/.test(text.slice(length))) length -= /\w*$/.exec(text.slice(0, length))?.[0].length ?? 0;
  return text.slice(length).trimStart();
}
