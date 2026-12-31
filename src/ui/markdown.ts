import type { RichPart } from '../protection/protect';
import type { Segment } from '../segmentation/segment';

/** Addresses of linked code, by the code as it is written in the text. */
export type Links = ReadonlyMap<string, string>;

/** Paragraph to show, with either its translation or the original text. */
export interface RenderedSegment {
  readonly segment: Segment;
  readonly parts: readonly RichPart[];
}

/** Kinds of links that are allowed. Commands in particular must not come from outside. */
const SAFE_LINK = /^(?:https?|file):\/\//i;

/** Default length of the fence around a code block. */
const FENCE_LENGTH = 3;

/** Escapes text so that it is shown literally. Comments and translations are not trusted. */
export function escapeMarkdown(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[\\`*_{}[\]()#+\-.!|~:@]/g, '\\$&')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** Renders text as inline code, whatever characters it contains. */
export function inlineCode(text: string): string {
  const code = stripBackticks(text.replace(/\s+/g, ' '));
  const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longestRun + 1);
  const padding = code.startsWith('`') || code.endsWith('`') ? ' ' : '';
  return fence + padding + code + padding + fence;
}

/** Renders a code block, whatever characters it contains. */
export function codeBlock(code: string, language = ''): string {
  const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(FENCE_LENGTH, longestRun + 1));
  return `${fence}${/^[\w+#.-]*/.exec(language)?.[0] ?? ''}\n${code}\n${fence}`;
}

/** Renders a link, or only its label if the address is not a harmless one. */
export function link(label: string, address: string): string {
  if (!SAFE_LINK.test(address)) return label;
  return `[${label}](<${address.replace(/[<>\s\\]/g, encodeURIComponent)}>)`;
}

/**
 * Removes the backticks around a term, which it may still have from the original comment.
 * Counts them one by one, since a regular expression takes seconds on thousands of backticks.
 */
function stripBackticks(text: string): string {
  let count = 0;
  while (
    count * 2 < text.length - 1 &&
    text.charAt(count) === '`' &&
    text.charAt(text.length - 1 - count) === '`'
  ) {
    count++;
  }
  return text.slice(count, text.length - count);
}

/** Renders a paragraph. */
export function renderSegment({ segment, parts }: RenderedSegment, links?: Links): string {
  const text = parts
    .map(({ value, isCode }) =>
      isCode
        ? link(inlineCode(value), links?.get(value) ?? '')
        : (/^\s/.test(value) ? ' ' : '') +
          escapeMarkdown(value.trim()) +
          (/\S\s$/.test(value) ? ' ' : ''),
    )
    .join('');
  const label = segment.label ? `${inlineCode(segment.label.replaceAll('`', ''))} ` : '';
  // Numbers are written out, because Markdown would renumber them.
  const bullet = segment.bullet
    ? /\p{N}/u.test(segment.bullet)
      ? `${escapeMarkdown(segment.bullet)} `
      : '- '
    : '';
  return bullet + label + text;
}

/** Returns the paragraphs as plain text for the clipboard. */
export function toPlainText(items: readonly RenderedSegment[]): string {
  return items
    .map(({ segment, parts }) =>
      [segment.bullet, segment.label?.replaceAll('`', ''), parts.map((part) => part.value).join('')]
        .filter(Boolean)
        .join(' '),
    )
    .join('\n');
}
