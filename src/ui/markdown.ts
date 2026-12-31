import type { RichPart } from '../protection/protect';
import type { Segment } from '../segmentation/segment';

/** Paragraph to show, with either its translation or the original text. */
export interface RenderedSegment {
  readonly segment: Segment;
  readonly parts: readonly RichPart[];
}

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

/** Renders the paragraphs of a comment. */
export function renderSegments(items: readonly RenderedSegment[]): string {
  return items
    .map(({ segment, parts }) => {
      const text = parts
        .map(({ value, isCode }) =>
          isCode
            ? inlineCode(value)
            : (/^\s/.test(value) ? ' ' : '') +
              escapeMarkdown(value.trim()) +
              (/\S\s$/.test(value) ? ' ' : ''),
        )
        .join('');
      const label = segment.label ? `${inlineCode(segment.label)} ` : '';
      // Numbers are written out, because Markdown would renumber them.
      const bullet = segment.bullet
        ? /\d/.test(segment.bullet)
          ? `${escapeMarkdown(segment.bullet)} `
          : '- '
        : '';
      return bullet + label + text;
    })
    .join('\n\n');
}

/** Returns the paragraphs as plain text for the clipboard. */
export function toPlainText(items: readonly RenderedSegment[]): string {
  return items
    .map(({ segment, parts }) =>
      [segment.bullet, segment.label, parts.map((part) => part.value).join('')]
        .filter(Boolean)
        .join(' '),
    )
    .join('\n');
}
