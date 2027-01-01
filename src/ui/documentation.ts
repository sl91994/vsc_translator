import { lexer, type MarkedToken, type Token, type Tokens } from 'marked';
import type { CommentLine } from '../extraction/types';
import { simplifyInline } from '../segmentation/inline';
import { readInline, readLabel, type Links } from '../segmentation/markdownInline';
import { splitIntoSegments, type Segment } from '../segmentation/segment';
import { codeBlock, escapeMarkdown, link } from './markdown';

/** One block of a hover, such as a paragraph, a list item or a code example. */
export interface Block {
  /** Texts to translate. Empty if the block is shown as it is. */
  readonly segments: readonly Segment[];
  readonly links?: Links | undefined;
  /** Whether the block follows the previous one without a gap, like the items of a list. */
  readonly isTight?: boolean | undefined;
  /** Builds the Markdown of the block. Receives one rendered text per segment. */
  layout(texts: readonly string[]): string;
}

/** Characters of one hover that are translated at most. The rest is cut. */
export const MAX_CHARACTERS = 5_000;

/**
 * Facts such as `size = 8`, which rust-analyzer shows above the description. For a string in the
 * code, this is its value, which must not be sent.
 */
const FACTS = /^(?:[\w ]{1,20} = \S|(?:no|needs) Drop$|value of literal\b)/;

/** Turns segments into blocks that are shown below each other. */
export function toBlocks(segments: readonly Segment[], links?: Links): Block[] {
  return segments.map((segment) => ({
    segments: [segment],
    links,
    layout: ([text = '']) => text,
  }));
}

/** Splits the Markdown of a hover into blocks, so that a translation can keep its structure. */
export function parseDocumentation(markdown: string): Block[] {
  try {
    return parseBlocks(lexer(markdown));
  } catch (error) {
    // Thousands of nested quotes or lists exceed the stack. Nobody writes that on purpose.
    if (error instanceof RangeError) return [];
    throw error;
  }
}

/** Drops the blocks from the point where the texts to translate get too long. */
export function limitLength(blocks: readonly Block[]): {
  readonly blocks: readonly Block[];
  readonly isCut: boolean;
} {
  let characters = 0;
  const cut = blocks.findIndex(({ segments }) => {
    characters += segments.reduce((sum, { text }) => sum + text.length, 0);
    return characters > MAX_CHARACTERS;
  });
  return cut === -1 ? { blocks, isCut: false } : { blocks: blocks.slice(0, cut), isCut: true };
}

/** Joins the Markdown of blocks. */
export function joinBlocks(items: readonly (readonly [Block, string])[]): string {
  return items
    .filter(([, markdown]) => markdown !== '')
    .map(([block, markdown], index) =>
      index === 0 ? markdown : (block.isTight ? '\n' : '\n\n') + markdown,
    )
    .join('');
}

/** Converts the tokens of a document, a list item or a quote. */
function parseBlocks(tokens: readonly Token[]): Block[] {
  /** Heading above the current token. Decides how the docstrings of NumPy are read. */
  let section: string | undefined;
  return (tokens as readonly MarkedToken[]).flatMap((token): Block[] => {
    switch (token.type) {
      case 'heading': {
        const { lines, links } = readInline(token.tokens);
        section = joinLines(lines);
        return [
          {
            segments: [{ text: section }],
            links,
            layout: ([text = '']) => `${'#'.repeat(token.depth)} ${text}`,
          },
        ];
      }
      case 'paragraph':
        return parseParagraph(token.tokens, section);
      case 'text':
        return parseParagraph(token.tokens ?? [token], section);
      case 'html': {
        const text = token.text.replace(/<[^>]*>/g, ' ');
        return parseParagraph([{ type: 'text', raw: text, text }], section);
      }
      case 'code':
        return [keep(codeBlock(token.text, token.lang))];
      case 'hr':
        return [keep('---')];
      case 'list':
        return parseList(token);
      case 'blockquote':
        return parseBlocks(token.tokens).map((block) => indent(block, '> ', '> '));
      case 'table':
        return [parseTable(token)];
      default:
        return [];
    }
  });
}

/** Converts a paragraph. Docstrings may hold several entries in a single one. */
function parseParagraph(tokens: readonly Token[], section: string | undefined): Block[] {
  const navigation = readNavigation(tokens);
  if (navigation !== undefined) return [keep(navigation)];

  const { lines, links } = readInline(tokens);
  const text = joinLines(lines);
  if (FACTS.test(text)) return [keep(escapeMarkdown(text))];
  return toBlocks(splitIntoSegments(lines, section), links);
}

/** Converts a list. The blocks inside of an item are indented below its marker. */
function parseList(list: Tokens.List): Block[] {
  return list.items.flatMap((item, position) => {
    const marker = list.ordered ? `${Number(list.start) + position}. ` : '- ';
    const rest = ' '.repeat(marker.length);
    const blocks = item.tokens.flatMap((token) =>
      parseBlocks([token]).map((block, index) => ({
        ...block,
        // Only lists may follow directly. A paragraph would become part of the previous one.
        isTight: block.isTight || (token.type === 'list' && index === 0 && !list.loose),
      })),
    );
    return blocks.map((block, index) => ({
      ...indent(block, index === 0 ? marker : rest, rest),
      isTight: index === 0 ? position > 0 && !list.loose : block.isTight,
    }));
  });
}

/** Converts a table. All cells are translated on their own. */
function parseTable(table: Tokens.Table): Block {
  const cells = [table.header, ...table.rows].flat().map(({ tokens }) => readInline(tokens));
  const columns = table.header.length;
  return {
    segments: cells.map(({ lines }) => ({ text: joinLines(lines) })),
    links: new Map(cells.flatMap(({ links }) => [...links])),
    layout: (texts) => {
      const rows = Array.from({ length: Math.ceil(texts.length / columns) }, (_, row) =>
        texts
          .slice(row * columns, (row + 1) * columns)
          .map((text) => ` ${text.replace(/(?<!\\)\|/g, '\\|')} |`)
          .join(''),
      );
      rows.splice(1, 0, ' - |'.repeat(columns));
      return rows.map((row) => `|${row}`).join('\n');
    },
  };
}

/** Creates a block that is shown without a translation. */
function keep(markdown: string): Block {
  return { segments: [], layout: () => markdown };
}

/** Puts a prefix in front of all lines of a block. */
function indent(block: Block, first: string, rest: string): Block {
  return {
    ...block,
    layout: (texts) => {
      const markdown = block.layout(texts);
      return (
        markdown &&
        first +
          markdown.replace(/\n(.*)/g, (_, line: string) =>
            // Blank lines need the `>` of a quote, but no trailing spaces.
            line === '' ? `\n${rest.trimEnd()}` : `\n${rest}${line}`,
          )
      );
    },
  };
}

/**
 * Reads a paragraph that consists of links only. These lead to other pages and say nothing
 * about the code, so they are kept. Returns undefined for any other paragraph.
 */
function readNavigation(tokens: readonly Token[]): string | undefined {
  const links = tokens.filter((token): token is Tokens.Link => token.type === 'link');
  const others = tokens.filter(({ type }) => type !== 'link' && type !== 'image');
  if (links.length === 0 || /\p{L}/u.test(readLabel(others))) return undefined;
  return links
    .map(({ tokens: label, href }) => link(escapeMarkdown(readLabel(label)), href))
    .join(' | ');
}

/** Joins lines to a single text without markup other than backticks. */
function joinLines(lines: readonly CommentLine[]): string {
  return simplifyInline(lines.map(({ text }) => text).join(' '));
}
