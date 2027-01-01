import type { MarkedToken, Token } from 'marked';
import type { CommentLine } from '../extraction/types';
import { unescape } from '../protection/markup';

/** Addresses of linked code, by the code as it is written in the text. */
export type Links = ReadonlyMap<string, string>;

/** Text of a paragraph, a heading or a table cell. */
export interface InlineText {
  readonly lines: readonly CommentLine[];
  readonly links: Links;
}

/** Link labels that name code, such as `File` or `os.File`, but not a word such as "here". */
const CODE_LABEL = /^(?=.*[^a-z])[^\s`]+$/;

/**
 * HTML that says nothing by itself. Other tags are kept, because they may as well be the type
 * parameters of `Promise<string>`. Those of `List<Source>` are the reason to mind the case.
 */
const SILENT_HTML =
  /^<(?:!--|\/?(?:abbr|center|cite|del|details|div|figcaption|figure|font|h[1-6]|img|ins|mark|picture|source|span|summary|u|video)\b)/;

/** Returns the text of inline tokens without formatting. */
export function readLabel(tokens: readonly Token[]): string {
  return (tokens as readonly MarkedToken[])
    .map((token) => {
      if ('tokens' in token && token.tokens) return readLabel(token.tokens);
      return token.type === 'text' ? unescape(token.text) : 'text' in token ? token.text : '';
    })
    .join('');
}

/**
 * Converts inline tokens to the notation of comments, with code in backticks.
 *
 * @param isDocument Whether this is a document of its own rather than the description of code,
 *   in which the links mostly lead to other parts of the code.
 */
export function readInline(tokens: readonly Token[], isDocument = false): InlineText {
  const links = new Map<string, string>();
  const lines: { text: string; continuation: false; separate: boolean }[] = [
    { text: '', continuation: false, separate: false },
  ];
  const addLine = (text: string, separate: boolean): void => {
    lines.push({ text, continuation: false, separate });
  };
  const add = (text: string): void => {
    const [head = '', ...others] = text.split('\n');
    const last = lines.at(-1);
    if (last) last.text += head;
    for (const other of others) addLine(other, false);
  };

  const visit = (token: MarkedToken): void => {
    switch (token.type) {
      case 'codespan':
        add(token.raw.replace(/\s+/g, ' '));
        break;
      case 'br':
        addLine('', true);
        break;
      case 'html':
        if (/^<br\b/i.test(token.raw)) addLine('', true);
        else if (!SILENT_HTML.test(token.raw)) add(token.raw);
        break;
      case 'link': {
        const label = readLabel(token.tokens);
        const isAddress = label === token.href;
        const isCode = token.tokens[0]?.type === 'codespan' && token.tokens.length === 1;
        if (!isAddress && !isCode && (isDocument || !CODE_LABEL.test(label))) {
          // The address of other links gets lost, since the label may change its place.
          (token.tokens as MarkedToken[]).forEach(visit);
          break;
        }
        const text = isAddress ? label : isCode ? (token.tokens[0]?.raw ?? '') : `\`${label}\``;
        // The same code with different targets cannot be told apart afterwards.
        links.set(text, (links.get(text) ?? token.href) === token.href ? token.href : '');
        add(text);
        break;
      }
      case 'image':
        break;
      default:
        if ('tokens' in token && token.tokens) (token.tokens as MarkedToken[]).forEach(visit);
        else if ('text' in token) add(token.type === 'text' ? unescape(token.text) : token.text);
    }
  };
  (tokens as readonly MarkedToken[]).forEach(visit);

  // Some servers break every line of a docstring, even in the middle of a sentence.
  return {
    lines: lines.map((line, index) => ({
      ...line,
      separate:
        line.separate &&
        !/^\s*\p{Ll}/u.test(line.text) &&
        !/,\s*$/.test(lines[index - 1]?.text ?? ''),
    })),
    links,
  };
}
