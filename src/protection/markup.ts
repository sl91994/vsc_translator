import type { AnswerPart, SourcePart } from './protect';

/** Notation that tells a provider which parts to leave alone. */
export type MarkupStyle = 'html' | 'xml';

/** Element name that DeepL is told to ignore. Short, since markup may count as usage. */
export const XML_TERM_TAG = 'x';

/** Opening and closing tags by style. */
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
};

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
  return parts
    .map((part) =>
      part.type === 'text' ? escape(part.value) : open + escape(part.term.sent) + close,
    )
    .join('');
}

/** Splits an answer into text and terms, and undoes the escaping. */
export function decode(answer: string, style: MarkupStyle): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let position = 0;
  const addText = (raw: string): void => {
    // Remove stray tags, which can remain when a provider breaks up an element.
    const value = unescape(raw.replace(/<[^>]*>/g, ''));
    if (value) parts.push({ type: 'text', value });
  };
  for (const match of answer.matchAll(TAGS[style].pattern)) {
    addText(answer.slice(position, match.index));
    parts.push({ type: 'term', value: unescape((match[1] ?? '').replace(/<[^>]*>/g, '')) });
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
