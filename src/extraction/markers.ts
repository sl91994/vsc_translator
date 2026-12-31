import type { CommentSpan } from './types';

/** Openers of common languages, used when a grammar does not tag the marker itself. */
const KNOWN_OPENER =
  /^(?:\/\*+|\/\/|<!--|--\[=*\[|--|\{-|\(\*|"""|'''|#|;+|%+|(?:@?rem|dnl)\b|\.\.(?=\s)|["'])/i;

/** Closers of common languages. */
const KNOWN_CLOSER = /(?:\*+\/|-->|\]=*\]|-\}|\*\)|"""|''')$/;

/**
 * Finds the length of decoration glued to a marker, such as the `!` of `//!` or the
 * extra `#` of `###`. Anything that could be real content, such as `*.ts`, is kept.
 */
function gluedDecorationLength(content: string, marker: string): number {
  const last = marker.at(-1) ?? '';
  let length = 0;
  while (length < content.length) {
    const char = content.charAt(length);
    if (char !== last && !'!:*'.includes(char)) break;
    length++;
  }
  // Doxygen marks trailing documentation as `///<` or `//!<`.
  if (/^<(?=\s)/.test(content.slice(length))) length++;
  return /^(?:[\s\p{L}@]|$)/u.test(content.slice(length)) ? length : 0;
}

/** What is already known about a comment before its markers are measured. */
interface RawSpan {
  readonly start: number;
  readonly end: number;
  /** End of the opening marker if the analyzer knows it. */
  readonly markerEnd?: number | undefined;
  /** Start of the closing marker if the analyzer knows it. */
  readonly closerStart?: number | undefined;
  /** Whether the comment was opened on an earlier line. */
  readonly continuation: boolean;
  /** Whether the comment is still open at the end of the line. */
  readonly continues: boolean;
}

/** Locates the text between the opening and closing markers of a comment. */
export function measureSpan(line: string, raw: RawSpan): CommentSpan {
  const { start, end, continuation, continues } = raw;
  let contentStart = start;
  let marker = '';
  if (!continuation) {
    contentStart =
      raw.markerEnd ?? start + (KNOWN_OPENER.exec(line.slice(start, end))?.[0].length ?? 0);
    marker = line.slice(start, contentStart);
    contentStart += gluedDecorationLength(line.slice(contentStart, end), marker);
    marker = line.slice(start, contentStart);
  }

  let contentEnd = end;
  if (!continues) {
    const content = line.slice(contentStart, end).trimEnd();
    const closer = raw.closerStart ?? contentStart + (KNOWN_CLOSER.exec(content)?.index ?? end);
    contentEnd = Math.max(contentStart, Math.min(end, closer));
  }
  return { start, end, contentStart, contentEnd, marker };
}
