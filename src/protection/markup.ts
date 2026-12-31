import type { AnswerPart, SourcePart } from './protect';

/** Notation that tells a provider which parts to leave alone. */
export type MarkupStyle = 'html' | 'xml' | 'brackets';

/** Element name that DeepL is told to ignore. Short, since markup may count as usage. */
export const XML_TERM_TAG = 'x';

/** Rare characters around terms for language models, which handle tags less reliably. */
export const TERM_BRACKETS = ['⟦', '⟧'] as const;

/** Markers around terms by style. */
const TAGS: Readonly<Record<MarkupStyle, { open: string; close: string; pattern: RegExp }>> = {
  html: {
    open: '<span class="notranslate">',
    close: '</span>',
    pattern: /<span\b[^>]*>(.*?)<\/span>/gs,
  },
  xml: {
    open: `<${XML_TERM_TAG}>`,
    close: `</${XML_TERM_TAG}>`,
    pattern: new RegExp(`<${XML_TERM_TAG}>(.*?)</${XML_TERM_TAG}>`, 'gs'),
  },
  brackets: {
    open: TERM_BRACKETS[0],
    close: TERM_BRACKETS[1],
    pattern: new RegExp(`${TERM_BRACKETS[0]}(.*?)${TERM_BRACKETS[1]}`, 'gs'),
  },
};

/** Bracket that a model left behind without its counterpart. */
const STRAY_BRACKET = new RegExp(`[${TERM_BRACKETS.join('')}]`, 'g');

/** Characters behind the named entities that providers return. */
const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** Builds the text sent to a provider. */
export function encode(parts: readonly SourcePart[], style: MarkupStyle): string {
  const { open, close } = TAGS[style];
  const toMarkup = style === 'brackets' ? (text: string): string => text : escape;
  return parts
    .map((part) =>
      part.type === 'text' ? toMarkup(part.value) : open + toMarkup(part.term.sent) + close,
    )
    .join('');
}

/** Splits an answer into text and terms, and undoes the escaping. */
export function decode(answer: string, style: MarkupStyle): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let position = 0;
  const toText =
    style === 'brackets'
      ? (raw: string): string => raw.replace(STRAY_BRACKET, '')
      : // Stray tags can remain when a provider breaks up an element.
        (raw: string): string => unescape(raw.replace(/<[^>]*>/g, ''));
  const addText = (raw: string): void => {
    const value = toText(raw);
    if (value) parts.push({ type: 'text', value });
  };
  for (const match of answer.matchAll(TAGS[style].pattern)) {
    addText(answer.slice(position, match.index));
    parts.push({ type: 'term', value: toText(match[1] ?? '') });
    position = match.index + match[0].length;
  }
  addText(answer.slice(position));
  return parts;
}

/** Escapes characters that would be read as markup. */
function escape(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Replaces entities in one pass, so that `&amp;lt;` becomes `&lt;` and not `<`. */
export function unescape(text: string): string {
  return text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (whole, dec, hex, name) => {
    if (typeof dec === 'string') return codePoint(Number(dec), whole);
    if (typeof hex === 'string') return codePoint(parseInt(hex, 16), whole);
    return ENTITIES[String(name).toLowerCase()] ?? whole;
  });
}

/** Converts a code point, or returns the fallback if it is out of range. */
function codePoint(value: number, fallback: string): string {
  return value <= 0x10ffff ? String.fromCodePoint(value) : fallback;
}
