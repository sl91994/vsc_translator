import type { BlockLine, CommentBlock } from '../extraction/types';
import { hasStarColumn, type Segment } from '../segmentation/segment';
import { displayWidth } from '../segmentation/width';

/** English text for a paragraph, split where a line may end. */
export interface Replacement {
  readonly segment: Segment;
  readonly words: readonly string[];
}

/** How the lines of a file should look. */
export interface LineStyle {
  /** Columns that a line should not exceed. */
  readonly maxWidth: number;
  readonly tabSize: number;
}

/** One line of a comparison. */
export interface DiffLine {
  readonly kind: 'same' | 'removed' | 'added';
  readonly text: string;
}

/** Comment with its paragraphs replaced. */
export interface RewrittenComment {
  /** Comparison of the whole lines, including code in front of and behind the comment. */
  readonly diff: readonly DiffLine[];
  /** Text to put in place of the comment, with `\n` as line break. */
  readonly text: string;
}

/** Line of a paragraph within the file. */
interface Place {
  readonly line: BlockLine;
  /** The whole line, including the code and indentation in front of the comment. */
  readonly full: string;
  /** Columns between which the text stands. */
  readonly start: number;
  readonly end: number;
}

/** Decoration at the end of lines, which may be dropped when the lines change. */
const DECORATION = /^[\s*|=\-#~_+]*$/;

/**
 * Words that mean something else at the start of a line: list markers, headings, quotes, tags
 * and fences. They stay on the line of the word before them.
 */
const LINE_START_SYNTAX = /^(?:[-*+•#>|=~]|\d{1,3}[.)]$|[@\\]\w|:\w+|`{3})/;

/** Opening marker of a string that serves as documentation, as in Python. */
const QUOTE_MARKER = /^\w*["']/;

/**
 * Puts English text into a comment. Markers, indentation, tags and list markers stay as they
 * are, and lines are added or removed as needed. Returns undefined if a paragraph is mixed with
 * something that would get lost.
 *
 * @param lines The whole lines of the file from the start to the end of the comment.
 */
export function rewriteComment(
  block: CommentBlock,
  lines: readonly string[],
  replacements: readonly Replacement[],
  style: LineStyle,
): RewrittenComment | undefined {
  // Comments that already have longer lines keep them.
  const maxWidth = Math.max(style.maxWidth, ...lines.map((line) => line.length));
  const diff: DiffLine[] = [];
  let next = 0;
  const copyUntil = (end: number): void => {
    for (; next < end; next++) diff.push({ kind: 'same', text: lines[next] ?? '' });
  };
  for (const { segment, words } of replacements) {
    const places = placesOf(block, segment, lines);
    const [first] = places;
    const last = places.at(-1);
    const isTogether = places.every(
      ({ line }, index) => line.line === (first?.line.line ?? 0) + index,
    );
    if (!first || !last || !isTogether || words.length === 0) return undefined;
    const added = writeParagraph(block, segment, places, words, { ...style, maxWidth });
    if (!added) return undefined;
    copyUntil(first.line.line - block.startLine);
    for (const { full } of places) diff.push({ kind: 'removed', text: full });
    diff.push(...added.map((text): DiffLine => ({ kind: 'added', text })));
    next += places.length;
  }
  copyUntil(lines.length);
  const result = diff
    .filter(({ kind }) => kind !== 'removed')
    .map(({ text }) => text)
    .join('\n');
  const after = (lines.at(-1)?.length ?? 0) - block.endColumn;
  return { diff, text: result.slice(block.startColumn, result.length - after) };
}

/** Finds the lines that hold the text of a paragraph. */
function placesOf(
  block: CommentBlock,
  { source = [] }: Segment,
  lines: readonly string[],
): Place[] {
  return source.flatMap(({ line: index, start, end }) => {
    const line = block.lines[index];
    const full = lines[(line?.line ?? -1) - block.startLine];
    return line && full !== undefined
      ? [{ line, full, start: line.column + start, end: line.column + end }]
      : [];
  });
}

/** Writes the lines of one paragraph. */
function writeParagraph(
  block: CommentBlock,
  segment: Segment,
  places: readonly Place[],
  words: readonly string[],
  { maxWidth, tabSize }: LineStyle,
): string[] | undefined {
  const [first] = places;
  const last = places.at(-1);
  if (!first || !last) return undefined;
  const isClosed = closesAtOnce(first);
  // Several comments of one line each become a single one, so only their markers are dropped.
  const isDroppable = ({ full, end }: Place): boolean =>
    isClosed || DECORATION.test(full.slice(end));
  if (!places.slice(0, -1).every(isDroppable)) return undefined;

  const widthOf = (text: string): number =>
    displayWidth(text.replaceAll('\t', ' '.repeat(tabSize)));
  const rest = last.full.slice(last.end);
  // What follows the comment is none of our business, not even spaces.
  const isFollowed = last.line.line === block.endLine && block.endColumn < last.full.length;
  const suffix = isFollowed ? rest : rest.trimEnd();
  const wrapAfter = (
    prefix: string,
    further: string | undefined,
    available = maxWidth - widthOf(suffix),
  ): string[] => {
    const texts =
      further === undefined
        ? [words.join(' ')]
        : wrap(words, available - widthOf(prefix), available - widthOf(further));
    return texts.map((text, index) => (index === 0 ? prefix : (further ?? '')) + text);
  };

  const before = first.full.slice(0, first.line.column);
  const lead = normalizeLead(first.full.slice(first.line.column, first.start), segment);
  const further = prefixOfFurtherLines(block, segment, places);
  const result = wrapAfter(before + lead, further);
  const marker = before.slice(block.startColumn);
  if (isClosed && result.length > 1 && marker.startsWith('/*')) {
    // Text that no longer fits next to the markers moves below them, as is common everywhere.
    const indent = before.slice(0, block.startColumn);
    const start = `${indent} * `;
    return [
      indent + marker,
      ...wrapAfter(
        start + lead.trimStart(),
        start + hangingIndent(segment, lead.trimStart()),
        maxWidth,
      ),
      `${indent} ${suffix.trimStart()}`,
    ];
  }
  result[result.length - 1] += suffix;
  return result;
}

/** Tells whether a comment both opens and closes on this line, as in `/* text *\/`. */
function closesAtOnce({ line, full }: Place): boolean {
  return !line.continuation && full.slice(line.column + line.text.length).trim() !== '';
}

/** Determines how further lines of a paragraph start. Returns undefined if there can be none. */
function prefixOfFurtherLines(
  block: CommentBlock,
  segment: Segment,
  [first, second]: readonly Place[],
): string | undefined {
  if (!first) return undefined;
  const { line, full, start } = first;
  const isClosed = closesAtOnce(first);
  if (second && !isClosed) return widen(second.full.slice(0, second.start));

  const hasStars = hasStarColumn(block.lines);
  const content = full.slice(line.column, start);
  const lead = leadOf(content, line.continuation && hasStars);
  const hanging = hangingIndent(segment, normalizeLead(content.slice(lead.length), segment));
  if (line.continuation) return widen(lead) + hanging;

  // Nothing can be added below a comment that shares its line with code.
  const indent = full.slice(0, block.startColumn);
  if (indent.trim() !== '') return undefined;
  const isAlone = block.startLine === block.endLine && full.slice(block.endColumn).trim() === '';
  if (isClosed && !isAlone) return undefined;
  const before = full.slice(0, line.column);
  const continued = block.lines.filter(({ continuation }) => continuation);
  if (!isClosed && continued.length === 0) return widen(before + lead) + hanging;

  // The text stands next to the opening marker of a block comment. Other lines show the style.
  const leads = continued
    .filter(({ text }) => /[^\s*]/.test(text))
    .map(({ text }) => leadOf(text, hasStars))
    .sort((a, b) => a.length - b.length);
  if (leads[0] !== undefined) return widen(leads[0]) + hanging;
  const marker = before.slice(indent.length);
  if (marker.startsWith('/*')) return `${indent} * ${hanging}`;
  if (QUOTE_MARKER.test(marker)) return indent + hanging;
  return indent + ' '.repeat(marker.length + lead.length) + hanging;
}

/** Returns the indentation of a line, including the `*` of block comments if they have one. */
function leadOf(text: string, hasStars: boolean): string {
  return (hasStars ? /^\s*\*?\s*/ : /^\s*/).exec(text)?.[0] ?? '';
}

/** Returns how far the further lines of a list item or tag are indented. */
function hangingIndent({ bullet, label }: Segment, lead: string): string {
  if (bullet) return ' '.repeat(displayWidth(lead));
  if (/^[@\\]/.test(lead)) return ' '.repeat(2);
  // Sections of docstrings, as in `name: text`. XML tags need no indentation.
  return label && lead.trim() !== '' && !lead.startsWith('<') ? ' '.repeat(4) : '';
}

/** Replaces the spaces and list markers in front of a text that are not used in English. */
function normalizeLead(lead: string, { bullet }: Segment): string {
  const text = bullet === '・' ? lead.replace(/・\s*$/, '- ') : lead;
  return text.replaceAll('\u3000', ' ');
}

/** Replaces wide spaces without changing the width of the indentation. */
function widen(prefix: string): string {
  return prefix.replaceAll('\u3000', '  ');
}

/** Distributes words over lines. A word that is too long gets a line of its own. */
function wrap(words: readonly string[], firstWidth: number, furtherWidth: number): string[] {
  const groups: string[] = [];
  for (const word of words) {
    if (groups.length > 0 && LINE_START_SYNTAX.test(word)) groups.push(`${groups.pop()} ${word}`);
    else groups.push(word);
  }
  const lines: string[] = [];
  let current: string[] = [];
  let used = 0;
  for (const group of groups) {
    const width = displayWidth(group);
    const available = lines.length === 0 ? firstWidth : furtherWidth;
    if (current.length > 0 && used + 1 + width > available) {
      lines.push(current.join(' '));
      current = [];
    }
    used = current.length === 0 ? width : used + 1 + width;
    current.push(group);
  }
  return [...lines, current.join(' ')];
}
