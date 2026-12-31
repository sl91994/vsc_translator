import type { Block } from './documentation';
import { escapeMarkdown, inlineCode, link } from './markdown';

/** Error, warning or hint of a compiler, linter or similar tool. */
export interface Problem {
  readonly message: string;
  /** Tool that found the problem, such as `rustc`. */
  readonly source?: string | undefined;
  /** Identifier to search for, such as `E0308`. */
  readonly code?: string | undefined;
  /** Address with an explanation of the code. */
  readonly codeTarget?: string | undefined;
  /** Notes about other places that belong to the problem. */
  readonly related: readonly RelatedNote[];
}

/** Note about another place, such as "value moved here". */
export interface RelatedNote {
  readonly message: string;
  /** Name of the place, such as `main.rs(3, 9)`. */
  readonly label: string;
  /** Address of the place. */
  readonly target: string;
}

/** Problem in the form of a block. */
export interface ProblemBlock extends Block {
  /** Texts to translate that belong to the message itself rather than to a note. */
  readonly statements: readonly string[];
}

/** Line of a message. */
interface MessageLine {
  readonly text: string;
  /** Width of the space in front, which shows how the lines belong together. */
  readonly indentation: number;
  /** Whether the line shows code, and is not worth translating. */
  readonly isCode: boolean;
}

/** Width of a tab in front of a line. */
const TAB_WIDTH = 4;

/** Widest indentation that is kept. */
const MAX_INDENTATION = 12;

/** Space that Markdown does not remove. */
const FIXED_SPACE = '\u00a0';

/** Line break within a paragraph. */
const LINE_BREAK = '  \n';

/**
 * Code in the first line of the output of rustc, such as `error[E0308]: mismatched types`. There
 * may be control characters for colors around it.
 */
const RUSTC_CODE = /^.*error\[(E\d{4})\]/;

/** Lines that hold a single name or type, as in "have (string)", or an excerpt of the code. */
const CODE_LINE = /^\S+$|^\w+ \(.*\)$|^\d*\s*\||^[\s^~-]+$/;

/** Addresses in a message. */
const ADDRESS = /\bhttps?:\/\/[^\s<>"'`)\]]*[^\s<>"'`)\].,;:!?]/g;

/**
 * Converts a problem to a block of a hover. Every line is a text of its own, since tools use
 * them for separate statements. Returns undefined if the message is empty.
 */
export function toProblemBlock(problem: Problem): ProblemBlock | undefined {
  const lines = splitMessage(problem.message);
  if (lines.length === 0) return undefined;
  const related = problem.related
    .map((note) => ({ ...note, lines: splitMessage(note.message) }))
    .filter((note) => note.lines.length > 0);
  const statements = lines.filter(({ isCode }) => !isCode).map(({ text }) => text);
  const texts = [
    ...statements,
    ...related.map((note) => note.lines.map(({ text }) => text).join(' ')),
  ];

  const layout = (rendered: readonly string[]): string => {
    const remaining = [...rendered];
    const message = lines
      .map(
        ({ text, indentation, isCode }) =>
          FIXED_SPACE.repeat(indentation) + (isCode ? inlineCode(text) : (remaining.shift() ?? '')),
      )
      .join(LINE_BREAK);
    const name = nameOf(problem);
    const notes = related.map(
      ({ label, target }) => `- ${link(escapeMarkdown(label), target)}: ${remaining.shift() ?? ''}`,
    );
    return [
      name ? `${message} ${link(escapeMarkdown(name), problem.codeTarget ?? '')}` : message,
      notes.join('\n'),
    ]
      .filter(Boolean)
      .join('\n\n');
  };
  return {
    statements,
    segments: texts.map((text) => ({ text })),
    links: new Map(texts.flatMap((text) => text.match(ADDRESS) ?? []).map((url) => [url, url])),
    layout,
  };
}

/**
 * Finds out the code of a problem. Some tools put a label for a link there, which is of no use
 * for a search. rust-analyzer does so by default, but passes on the output of rustc.
 *
 * @param output What the tool would print in a terminal, if that is known.
 */
export function readCode(
  value: string | number | undefined,
  target: string | undefined,
  output: string | undefined,
): Pick<Problem, 'code' | 'codeTarget'> {
  const code = value?.toString();
  if (code && !/\s/.test(code)) return { code, codeTarget: target };
  const hidden = RUSTC_CODE.exec(output ?? '')?.[1];
  return hidden
    ? { code: hidden, codeTarget: `https://doc.rust-lang.org/error_codes/${hidden}.html` }
    : {};
}

/** Returns a problem as it is written in the panel of VS Code, to search for it. */
export function toOriginalText(problem: Problem): string {
  return [problem.message.trim(), nameOf(problem)].filter(Boolean).join(' ');
}

/** Returns the source and code in the notation of VS Code, such as `rustc(E0308)`. */
function nameOf({ source = '', code }: Problem): string {
  return code ? `${source}(${code})` : source;
}

/** Splits a message into lines and drops blank ones. */
function splitMessage(message: string): MessageLine[] {
  return message.split(/\r?\n/).flatMap((line): MessageLine[] => {
    const text = line.trim();
    if (text === '') return [];
    const space = line.slice(0, line.length - line.trimStart().length);
    const indentation = space.replaceAll('\t', ' '.repeat(TAB_WIDTH)).length;
    return [
      {
        text,
        indentation: Math.min(MAX_INDENTATION, indentation),
        isCode: CODE_LINE.test(text),
      },
    ];
  });
}
