import { Lexer, lexer, type MarkedToken, type Token, type Tokens } from 'marked';
import type { BlockLine } from '../extraction/types';
import { simplifyInline } from './inline';
import { joinLines } from './lineBreaks';
import { readInline } from './markdownInline';
import type { Passage } from './segment';

/** Metadata at the top of a document. Markdown itself would take it for a heading. */
const FRONT_MATTER = /^(---|\+\+\+)[ \t]*\n(?:.*\n)*?(?:\1|\.\.\.)[ \t]*(?:\n|$)/;

/**
 * Notation at the start of a line that Markdown itself takes for text: boxes such as `[!NOTE]`,
 * `:::tip` and `!!! note`, the names of footnotes, and the addresses of links.
 */
const NOTATION =
  /^[ \t]*(?:\[![\w-]+\].*|:{3,}.*|!!!\s.*|\[\^[^\]\n]+\]:|\[[^\]\n]+\]:[ \t]*(?:https?:|[./#]).*)/gm;

/** Formulas, which are not made of words. */
const FORMULA = /^\s*\$\$/;

/** Code within a text, which is never translated. */
const CODE = /`[^`]*`/g;

/** HTML between texts that do not belong together. Includes everything that is not shown. */
const HTML_GAP =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|pre|svg|textarea)\b[\s\S]*?(?:<\/\1\s*>|$)|<\/?(?!(?:a|abbr|b|cite|code|del|em|font|i|ins|kbd|mark|s|samp|small|span|strong|sub|sup|u|var)\b)[A-Za-z][^<>]*>/gi;

/** Formatting whose markers may stay where they are if it applies to the whole text. */
const WRAPPERS: ReadonlySet<string> = new Set(['link', 'strong', 'em', 'del']);

/** Line of a text together with its place in the document. */
interface Place {
  /** Content of the line without the space around it. */
  readonly text: string;
  /** Offset within the whole text. */
  readonly offset: number;
  readonly line: number;
  readonly column: number;
}

/** Part of a text that is translated on its own. */
interface Group {
  /** Offsets within the whole text. */
  readonly from: number;
  readonly to: number;
  readonly tokens: readonly Token[];
}

/** What kind of text is read. Headings are described by their level. */
type Kind = 'paragraph' | 'cell' | number;

/**
 * Finds the texts of a Markdown document and where they are. Leaves out code, addresses and
 * metadata. A text that cannot be located is skipped, so that nothing else is ever covered.
 */
export function parseMarkdown(lines: readonly string[]): Passage[] {
  const text = lines.join('\n');
  const metadata = FRONT_MATTER.exec(text)?.[0] ?? '';
  try {
    return readBlocks(lexer(text.slice(metadata.length)), countBreaks(metadata), lines);
  } catch (error) {
    // Thousands of nested quotes or lists exceed the stack. Nobody writes that on purpose.
    if (error instanceof RangeError) return [];
    throw error;
  }
}

/** Reads the blocks of a document, a list item or a quote that starts in the given line. */
function readBlocks(
  tokens: readonly Token[],
  firstLine: number,
  source: readonly string[],
): Passage[] {
  let next = firstLine;
  return (tokens as readonly MarkedToken[]).flatMap((token): Passage[] => {
    const line = next;
    next += countBreaks(token.raw);
    switch (token.type) {
      case 'heading':
        return readText(token.text, token.tokens, locate(token.text, line, source), token.depth);
      case 'paragraph':
      case 'text':
        return readText(token.text, token.tokens ?? [token], locate(token.text, line, source));
      case 'html':
        return readHtml(token.text, locate(token.text, line, source));
      case 'blockquote':
        return readBlocks(token.tokens, line, source);
      case 'list': {
        let itemLine = line;
        return token.items.flatMap((item) => {
          const start = itemLine;
          itemLine += countBreaks(item.raw);
          return readBlocks(item.tokens, start, source);
        });
      }
      case 'table':
        return readTable(token, line, source);
      default:
        return [];
    }
  });
}

/** Reads a text. Parts that are separated by a forced line break are independent. */
function readText(
  text: string,
  tokens: readonly Token[],
  places: readonly Place[],
  kind: Kind = 'paragraph',
): Passage[] {
  if (FORMULA.test(text)) return [];
  const notations = [...text.matchAll(NOTATION)];
  const parts =
    notations.length === 0
      ? [{ from: 0, to: text.length, tokens }]
      : textsBetween(text, notations).map((part) => parsePart(text, part));
  return parts.flatMap(splitAtBreaks).flatMap((group) => readGroup(group, places, kind));
}

/** Reads a block of HTML, in which Markdown has no meaning. */
function readHtml(html: string, places: readonly Place[]): Passage[] {
  return textsBetween(html, html.matchAll(HTML_GAP))
    .map((part) => parsePart(html, part))
    .flatMap(splitAtBreaks)
    .flatMap((group) => readGroup(group, places, 'paragraph'));
}

/** Returns where the text between matches is. Leaves out what contains no letters. */
function textsBetween(text: string, matches: Iterable<RegExpExecArray>): [number, number][] {
  const parts: [number, number][] = [];
  let position = 0;
  for (const { index, 0: match } of matches) {
    parts.push([position, index]);
    position = index + match.length;
  }
  parts.push([position, text.length]);
  return parts.filter((part) => /\p{L}/u.test(text.slice(...part)));
}

/** Parses a part of a text on its own. */
function parsePart(text: string, [from, to]: [number, number]): Group {
  return { from, to, tokens: Lexer.lexInline(text.slice(from, to)) };
}

/** Reads a table. Every cell is independent. */
function readTable(table: Tokens.Table, firstLine: number, source: readonly string[]): Passage[] {
  const raw = table.raw.split('\n');
  return [table.header, ...table.rows].flatMap((cells, row) => {
    // The second line only separates the header from the rest.
    const index = row === 0 ? 0 : row + 1;
    const text = raw[index] ?? '';
    const [place] = locate(text, firstLine + index, source);
    if (!place) return [];
    return splitCells(text).flatMap(([start, end], column): Passage[] => {
      const cell = cells[column];
      const content = text.slice(start, end);
      if (cell?.text !== content.trim().replaceAll('\\|', '|')) return [];
      const from = start + content.length - content.trimStart().length;
      // The last space stays, so that the text never touches the next line.
      const to = /\s$/.test(content) ? end - 1 : end;
      return readGroup({ from, to, tokens: cell.tokens }, [place], 'cell');
    });
  });
}

/** Turns a part of a text into a passage, unless there is nothing to read in it. */
function readGroup(group: Group, places: readonly Place[], kind: Kind): Passage[] {
  // The space behind the text of a cell belongs to it, so that the columns can stay aligned.
  const { from, to, tokens } = kind === 'cell' ? group : narrow(group);
  const { lines: texts, links } = readInline(tokens, true);
  const text = simplifyInline(texts.map((line) => line.text.trim()).reduce(joinLines, ''));
  if (!/\p{L}/u.test(text.replace(CODE, ''))) return [];

  const lines = places.flatMap((place): BlockLine[] => {
    const part = place.text.slice(Math.max(0, from - place.offset), Math.max(0, to - place.offset));
    const content = kind === 'cell' ? part : part.trim();
    if (content.trim() === '') return [];
    const column = place.column + Math.max(0, from - place.offset) + part.indexOf(content);
    return [{ text: content, line: place.line, column, continuation: false }];
  });
  const [first] = lines;
  const last = lines.at(-1);
  if (!first || !last) return [];

  const visible = tokens.filter((token) => !isSilent(token));
  return [
    {
      block: {
        startLine: first.line,
        startColumn: first.column,
        endLine: last.line,
        endColumn: last.column + last.text.length,
        lines,
      },
      segments: [
        {
          text,
          source: lines.map((line, index) => ({ line: index, start: 0, end: line.text.length })),
        },
      ],
      links,
      isProse: true,
      isCell: kind === 'cell',
      level: typeof kind === 'number' ? kind : undefined,
      isMixed:
        typeof kind !== 'number' &&
        visible.length > 1 &&
        visible.some(({ type }) => type !== 'text' && type !== 'escape'),
    },
  ];
}

/** Separates a text at forced line breaks, which are used for lists without markers. */
function splitAtBreaks({ from, to, tokens }: Group): Group[] {
  const length = tokens.reduce((sum, { raw }) => sum + raw.length, 0);
  // Without exact offsets, the text can only be treated as a whole.
  if (length !== to - from) return [{ from, to, tokens }];
  const groups: Group[] = [];
  let current: Token[] = [];
  let start = from;
  let offset = from;
  for (const token of tokens) {
    const isBreak = token.type === 'br' || (token.type === 'html' && /^<br\b/i.test(token.raw));
    if (isBreak) {
      groups.push({ from: start, to: offset, tokens: current });
      current = [];
      start = offset + token.raw.length;
    } else {
      current.push(token);
    }
    offset += token.raw.length;
  }
  groups.push({ from: start, to: offset, tokens: current });
  return groups;
}

/**
 * Leaves out what surrounds a text: images, check boxes, and formatting that applies to all of
 * it. This way, the address of a link stays visible if the line consists of nothing else.
 */
function narrow(group: Group): Group {
  let { from, to } = group;
  const tokens = [...group.tokens] as MarkedToken[];
  if (tokens.reduce((sum, { raw }) => sum + raw.length, 0) !== to - from) return group;
  const dropFirst = (): void => {
    from += tokens.shift()?.raw.length ?? 0;
  };
  const dropLast = (): void => {
    to -= tokens.pop()?.raw.length ?? 0;
  };
  while (tokens[0] && isSilent(tokens[0])) dropFirst();
  while (tokens.length > 0 && isSilent(tokens.at(-1))) dropLast();

  const first = tokens[0];
  if (isPair(tokens)) {
    dropFirst();
    dropLast();
  } else if (tokens.length === 1 && first && WRAPPERS.has(first.type) && 'tokens' in first) {
    const text = 'text' in first ? first.text : '';
    from += first.raw.indexOf(text);
    to = from + text.length;
    tokens.splice(0, 1, ...((first.tokens ?? []) as MarkedToken[]));
  } else {
    return { from, to, tokens };
  }
  return narrow({ from, to, tokens });
}

/** Tells whether the first and the last token are the tags of one HTML element. */
function isPair(tokens: readonly MarkedToken[]): boolean {
  const name = tokens[0]?.type === 'html' && /^<([a-z]\w*)/i.exec(tokens[0].raw)?.[1];
  if (!name) return false;
  const closing = tokens.findIndex(
    ({ type, raw }) => type === 'html' && raw.startsWith(`</${name}`),
  );
  return closing > 0 && closing === tokens.length - 1;
}

/** Tells whether nothing of a token can be read, as with an image. */
function isSilent(token: Token | undefined): boolean {
  if (!token) return true;
  // A tag of HTML belongs to another one, and must not be separated from it.
  if (token.type === 'html') return /^<(?:!--|img\b|source\b)/i.test(token.raw);
  return readInline([token], true).lines.every(({ text }) => text.trim() === '');
}

/**
 * Finds the lines of a text in the document. Quotes and lists only add something in front of
 * their lines, so the text is always at the end. Returns nothing if any line is not there.
 */
function locate(text: string, firstLine: number, source: readonly string[]): Place[] {
  const places: Place[] = [];
  let offset = 0;
  for (const [index, content] of text.split('\n').entries()) {
    const trimmed = content.trim();
    if (trimmed !== '') {
      const line = firstLine + index;
      const column = source[line]?.lastIndexOf(trimmed) ?? -1;
      if (column === -1) return [];
      places.push({ text: trimmed, offset: offset + content.indexOf(trimmed), line, column });
    }
    offset += content.length + 1;
  }
  return places;
}

/** Returns where the cells of a table row start and end, without the lines between them. */
function splitCells(row: string): [start: number, end: number][] {
  const cells: [number, number][] = [];
  let start = 0;
  for (const { 0: match, index } of row.matchAll(/\\.|\|/g)) {
    if (match !== '|') continue;
    cells.push([start, index]);
    start = index + 1;
  }
  cells.push([start, row.length]);
  const isEmpty = (cell: [number, number] | undefined): boolean =>
    cell !== undefined && row.slice(...cell).trim() === '';
  if (isEmpty(cells[0])) cells.shift();
  if (isEmpty(cells.at(-1))) cells.pop();
  return cells;
}

/** Counts the line breaks of a text. */
function countBreaks(text: string): number {
  return text.split('\n').length - 1;
}
