import type { CommentBlock } from '../extraction/types';
import type { Glossary, RichPart } from '../protection/protect';
import { joinLines } from '../segmentation/lineBreaks';
import { splitIntoSegments, type Segment } from '../segmentation/segment';

/** Paragraph of a comment that may be converted into English. */
export interface Paragraph {
  readonly segment: Segment;
  /**
   * Text as it stands in the comment. Unlike the text of the segment, it still contains the
   * markup of documentation, such as `{@link Foo}`, which must not get lost in the file.
   */
  readonly text: string;
}

/** Characters that make text appear in another order than it is stored. */
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Spaces, line breaks and control characters. */
const GAPS = /[\s\p{Cc}]+/gu;

/**
 * Selects the paragraphs of a comment that are worth converting. Code that was turned off is
 * only converted if there is nothing else, since some sentences merely look like code.
 *
 * @param isTranslatable Tells whether a text is written in another language than English.
 */
export function selectParagraphs(
  block: CommentBlock,
  isTranslatable: (text: string) => boolean,
): Paragraph[] {
  const paragraphs = splitIntoSegments(block.lines)
    .map((segment) => ({ segment, text: readText(block, segment) }))
    .filter(({ text }) => isTranslatable(text));
  const prose = paragraphs.filter(({ segment }) => !segment.isCode);
  return prose.length > 0 ? prose : paragraphs;
}

/** Reads the text of a paragraph from the lines of its comment. */
function readText(block: CommentBlock, { source = [] }: Segment): string {
  return source
    .map(({ line, start, end }) => block.lines[line]?.text.slice(start, end) ?? '')
    .reduce(joinLines, '');
}

/**
 * Splits a translation into words that may be separated by a line break. Code stays in one
 * piece. Services are not trusted, so nothing remains that could end a line of the file or
 * hide what the text really says.
 */
export function splitIntoWords(parts: readonly RichPart[]): string[] {
  // Control characters were removed, so none of them can occur in the text.
  const placeholder = '\u0000';
  return parts
    .map(({ value, isCode }) => {
      const text = value.replace(DIRECTION_MARKS, '').replace(GAPS, ' ');
      return isCode ? text.trim().replaceAll(' ', placeholder) : text;
    })
    .join('')
    .split(' ')
    .filter(Boolean)
    .map((word) => word.replaceAll(placeholder, ' '));
}

/** Turns fixed translations around, so that they lead from the user's language into English. */
export function reverseGlossary(glossary: Glossary): Glossary {
  return Object.fromEntries(
    Object.entries(glossary).map(([term, translation]) =>
      translation ? [translation, term] : [term, null],
    ),
  );
}
