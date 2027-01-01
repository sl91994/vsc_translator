import type { RichPart } from '../protection/protect';
import type { Passage, Segment } from '../segmentation/segment';
import { displayWidth } from '../segmentation/width';
import { fitText } from './layout';

/** Text to draw on one line of a document. */
export interface Placement {
  readonly line: number;
  /** Columns of the original text. */
  readonly start: number;
  readonly end: number;
  readonly text: string;
  /** Empty columns between the end of the line and the text. Only used next to the original. */
  readonly gap: number;
  /** Whether the original has words in different styles, none of which fits the translation. */
  readonly isMixed?: boolean | undefined;
}

/** Smallest width of a translation next to the original, in columns. */
const MIN_WIDTH_BESIDE = 60;

/** Columns between the longest line and the translation next to it. */
const GAP = 3;

/**
 * Places a translation exactly over the original text of a paragraph.
 *
 * @param wraps Whether the editor breaks long lines.
 */
export function placeOver(
  { block, isMixed, isCell }: Passage,
  { source = [] }: Segment,
  parts: readonly RichPart[],
  language: string,
  wraps = false,
): Placement[] {
  const places = source.flatMap((range) => {
    const line = block.lines[range.line];
    if (!line) return [];
    const width = displayWidth(line.text.slice(range.start, range.end));
    return [
      {
        // The cells of a table keep their width, so that the columns stay aligned.
        minWidth: isCell ? width : 0,
        line: line.line,
        start: line.column + range.start,
        end: line.column + range.end,
        space: { column: line.column + range.start, width },
      },
    ];
  });
  if (places.length === 0) return [];
  const texts = fitText(
    parts,
    places.map(({ space }) => space),
    language,
    wraps,
  );
  return places.map(({ line, start, end, minWidth }, index) => {
    const text = texts[index] ?? '';
    const padding = ' '.repeat(Math.max(0, minWidth - displayWidth(text)));
    return { line, start, end, text: text + padding, gap: 0, isMixed };
  });
}

/**
 * Places a translation next to the lines of a paragraph, aligned to a common column.
 *
 * @param lineText Returns the text of a line in the document.
 * @param tabSize Columns that a tab takes up.
 */
export function placeBeside(
  { block }: Passage,
  { source = [] }: Segment,
  parts: readonly RichPart[],
  language: string,
  lineText: (line: number) => string,
  tabSize: number,
): Placement[] {
  const places = source.flatMap((range) => {
    const line = block.lines[range.line]?.line;
    if (line === undefined) return [];
    const text = lineText(line);
    const width = displayWidth(text.replaceAll('\t', ' '.repeat(tabSize)));
    return [{ line, end: text.length, width }];
  });
  if (places.length === 0) return [];
  const longest = Math.max(...places.map(({ width }) => width));
  const texts = fitText(
    parts,
    places.map(() => ({ column: 0, width: MIN_WIDTH_BESIDE })),
    language,
  );
  return places
    .map(({ line, end, width }, index) => ({
      line,
      start: end,
      end,
      text: texts[index] ?? '',
      gap: longest - width + GAP,
    }))
    .filter(({ text }) => text !== '');
}
