import type { CommentBlock, CommentLine } from '../extraction/types';
import { isDirective } from './directives';
import { isCommentedOutCode, isSentence } from './exclusions';
import { simplifyInline } from './inline';
import { isStatement, joinLines } from './lineBreaks';
import type { Links } from './markdownInline';
import { displayWidth } from './width';

/** A paragraph of a comment. This is the unit of translation and caching. */
export interface Segment {
  /** Text to translate, always on a single line. */
  readonly text: string;
  /** Part shown untranslated in front of the text, such as `@param name`. */
  readonly label?: string | undefined;
  /** List marker such as `-` or `1.`. */
  readonly bullet?: string | undefined;
  /** Whether this is code that was turned off. Only worth translating if the user asks for it. */
  readonly isCode?: boolean | undefined;
  /** Where the text was found, without the label and list marker. One entry per line. */
  readonly source?: readonly SourceRange[] | undefined;
}

/** Part of a comment line that belongs to a paragraph. */
export interface SourceRange {
  /** Index of the line within the comment. */
  readonly line: number;
  /** Offsets within the text of that line. */
  readonly start: number;
  readonly end: number;
}

/** Text that reads as one unit: a comment, or a paragraph of a Markdown document. */
export interface Passage {
  readonly block: CommentBlock;
  readonly segments: readonly Segment[];
  readonly links?: Links | undefined;
  /** Whether this is the text of a document rather than a comment. */
  readonly isProse?: boolean;
  /** Whether only some of the words are bold, linked or formatted otherwise. */
  readonly isMixed?: boolean;
  /** Whether this is the cell of a table, including the space behind its text. */
  readonly isCell?: boolean;
  /** Level of a heading, where 1 is the title of a document. */
  readonly level?: number | undefined;
}

/** Paragraph that is still being collected. */
interface Draft {
  text: string;
  readonly label?: string | undefined;
  readonly bullet?: string | undefined;
  readonly isCode?: boolean;
}

/** Indentation after a blank line from which text is taken for a code example. */
const CODE_INDENT = 4;

/**
 * List markers. A plain `-` or `*` needs a space to tell it from an option or emphasis, whereas
 * those used in Japanese stand directly in front of the text.
 */
const BULLET =
  /^(?:([-*+•]|\d{1,3}[.)])\s+|(・(?!・)|[①-⑳]|\d{1,2}[．）]|[０-９]{1,2}[.．)）])\s*)(?=\S)/;

/** JSDoc, Javadoc, Doxygen and Sphinx tags that are followed by a name. */
const NAMED_TAG =
  /^(?:[@\\](?:param|arg|argument|tparam|typeparam|template|property|prop|throws|exception|raises)(?:\[[^\]]*\])?(?:\s+\{[^}]*\})?\s+(?:\[[^\]]*\]|[^\s:–—-]\S*)|:(?:param|parameter|arg|argument|key|keyword|raises|type|var|ivar|cvar)\s+[^:]+:)(?:\s+[-–—](?=\s))?/;

/** Any other documentation tag, with an optional type. */
const TAG = /^(?:[@\\][A-Za-z][\w-]*(?:\s+\{[^}]*\})?|:[A-Za-z][\w-]*:)(?=\s|$)(?:\s+[-–—](?=\s))?/;

/** Google style entry such as `name (int): text`. Only valid when indented. */
const INDENTED_ENTRY = /^\*{0,2}[A-Za-z_][\w.]*(?:\s*\([^)]*\))?\s*:(?=\s+\S)/;

/** NumPy style entry such as `name : int`. Only valid below an underlined heading. */
const NUMPY_ENTRY = /^([\w*.]+(?:, ?[\w*.]+)*) : (\S.*)$/;

/** Underlined heading below which NumPy entries are followed by a description, not a type. */
const NUMPY_DESCRIPTIONS = /^see also$/i;

/** Opening XML documentation tag of C# or F#. */
const XML_OPEN = /^<([A-Za-z]\w*)((?:\s+[\w:]+="[^"]*")*)\s*>/;

/** Closing XML documentation tag at the end of a line. Inline tags such as `</b>` are kept. */
const XML_CLOSE =
  /<\/(?:summary|remarks|returns|value|example|para|param|typeparam|exception|description)>$/;

/** Decoration around a heading, such as `==== Title ====`. */
const HEADING_DECORATION = /^(?:[=\-*#~_+]{3,}|#{1,6})\s+|\s+[=\-*#~_+|]{3,}$|\s+[*|]$/g;

/** Work marks that start a new thought even without a blank line. */
const WORK_MARK = /^(?:(?:TODO|FIXME|XXX|HACK|NOTE|BUG)\b|※)/;

/** Lines that hold commands, tables, link targets, directives or names rather than prose. */
const VERBATIM_LINE =
  /^(?:[@\\](?:author|since|version|date|copyright)\b|\$ |\||\[[^\]]+\]:\s*\S|\.\. [\w-]+::)/;

/** Beginnings of code examples and how to recognize their last line. */
const EXAMPLES: readonly { readonly start: RegExp; readonly end: RegExp }[] = [
  { start: /^(?:```|~~~)/, end: /^(?:```|~~~)/ },
  { start: /^\{@snippet\b/, end: /^\}/ },
  { start: /^<(pre|code)\b[^>]*>(?!.*<\/\1>)/, end: /<\/(?:pre|code)>/ },
  // A Python session lasts until the next blank line.
  { start: /^>>>/, end: /^$/ },
];

/** JSDoc tag whose content is code until the next tag. */
const EXAMPLE_TAG = /^@example\b/;

/** Wide gaps, which are typical of tables and diagrams. Their lines must not be joined. */
const COLUMN_GAP = /\S {3,}\S/;

/** Underline of a heading. */
const UNDERLINE = /^(?:-{3,}|={3,}|~{3,}|\^{3,})$/;

/** Reference such as `.. [1]` in a Sphinx document. */
const CITATION = /^\.\. (\[\w+\])\s+/;

/**
 * Splits a comment into paragraphs. Code examples, tables and tool directives are dropped.
 *
 * @param section Underlined heading above the first line, if there is one.
 */
export function splitIntoSegments(lines: readonly CommentLine[], section?: string): Segment[] {
  const segments: Segment[] = [];
  let current: Draft | undefined;
  /** Where the text of the current paragraph was found. */
  let source: SourceRange[] = [];
  /** Recognizes the end of the code example that the current line is in. */
  let exampleEnd: RegExp | undefined;
  /** Whether the lines after an `@example` tag are being skipped. */
  let inExampleTag = false;
  let afterBlank = true;
  /** Whether the last paragraph was a list item or tag, whose later paragraphs are indented. */
  let insideItem = false;
  /** Whether the current paragraph ends with the last line, even if no blank line follows. */
  let isComplete = false;
  const longest = Math.max(0, ...lines.map((line) => displayWidth(line.text.trim())));

  const flush = (): void => {
    const text = simplifyInline(current?.text ?? '');
    if (text) segments.push({ ...current, text, source });
    current = undefined;
    source = [];
  };

  for (const [index, line] of removeLayout(lines).entries()) {
    const indent = line.length - line.trimStart().length;
    let text = line.trim().replace(XML_CLOSE, '').trimEnd();

    if (exampleEnd) {
      if (exampleEnd.test(text)) {
        exampleEnd = undefined;
        afterBlank = true;
      }
      continue;
    }
    exampleEnd = EXAMPLES.find(({ start }) => start.test(text))?.end;
    if (exampleEnd || EXAMPLE_TAG.test(text)) {
      flush();
      inExampleTag = !exampleEnd;
      continue;
    }
    if (inExampleTag && !TAG.test(text)) continue;
    inExampleTag = false;

    if (UNDERLINE.test(text) && current) section = current.text;
    // Blank lines and pure decoration such as `-----` separate paragraphs.
    if (!/[\p{L}\p{N}]/u.test(text)) {
      flush();
      afterBlank = true;
      continue;
    }

    const isExample = afterBlank && !insideItem && indent >= CODE_INDENT && !BULLET.test(text);
    if (isExample || VERBATIM_LINE.test(text) || isDirective(text)) {
      flush();
      // Keep `afterBlank` so that the following lines of an example are dropped as well.
      if (!isExample) afterBlank = false;
      continue;
    }

    const isHeading = /^#{1,6}\s/.test(text);
    const isSeparate = lines[index]?.separate === true || isComplete;
    text = text.replace(HEADING_DECORATION, '');

    // A line that only looks like code may be a part of a sentence.
    const canStartCode = !current?.text || isComplete || /[.:!?]$/.test(current.text);
    const isCode = current?.isCode ? !isSentence(text) : canStartCode && isCommentedOutCode(text);
    if (current && isCode !== (current.isCode ?? false)) flush();

    const start = isCode ? undefined : parseStart(text, indent, section);
    // The first line of an HTML paragraph starts a new one, like after a blank line.
    if (/^<p>/i.test(text) || COLUMN_GAP.test(text)) flush();
    if (start) {
      flush();
      current = start;
      insideItem = true;
    } else if (current && !isHeading && !WORK_MARK.test(text) && !(isSeparate && current.text)) {
      current.text = joinLines(current.text, text);
    } else {
      flush();
      if (indent === 0) insideItem = false;
      current = isCode ? { text, isCode } : { text };
    }
    // Only characters at the edges were removed, so the text still occurs in the line.
    const added = start ? start.text : text;
    const position = lines[index]?.text.lastIndexOf(added) ?? -1;
    if (added && position !== -1) {
      source.push({ line: index, start: position, end: position + added.length });
    }
    afterBlank = false;
    isComplete = isStatement(text, longest);
    if (!isCode && (isHeading || current.text.endsWith(':'))) flush();
  }
  flush();
  return segments;
}

/** Recognizes list items and documentation tags at the start of a line. */
function parseStart(text: string, indent: number, section: string | undefined): Draft | undefined {
  const numpy = section === undefined ? null : NUMPY_ENTRY.exec(text);
  if (numpy?.[1] && numpy[2]) {
    return NUMPY_DESCRIPTIONS.test(section ?? '')
      ? { label: numpy[1], text: numpy[2] }
      : { label: text, text: '' };
  }

  const bullet = BULLET.exec(text) ?? CITATION.exec(text);
  const marker = bullet?.[1] ?? bullet?.[2];
  if (bullet && marker) return { bullet: marker, text: text.slice(bullet[0].length) };

  const tag =
    NAMED_TAG.exec(text) ?? TAG.exec(text) ?? (indent > 0 ? INDENTED_ENTRY.exec(text) : null);
  if (tag) {
    return { label: tag[0].replace(/\s+[-–—]$/, ''), text: text.slice(tag[0].length).trim() };
  }

  const xml = XML_OPEN.exec(text);
  if (xml) {
    const name = /\b(?:name|cref)="([^"]*)"/.exec(xml[2] ?? '')?.[1];
    const body = text.slice(xml[0].length);
    return name === undefined ? { text: body.trim() } : { label: name, text: body.trim() };
  }
  return undefined;
}

/** Tells whether the lines of a block comment start with a column of `*`. */
export function hasStarColumn(lines: readonly CommentLine[]): boolean {
  const continued = lines.filter((line) => line.continuation && line.text.trim() !== '');
  return continued.length > 0 && continued.every((line) => /^\s*\*/.test(line.text));
}

/** Removes the common indentation and the `*` column of block comments. */
function removeLayout(lines: readonly CommentLine[]): string[] {
  const hasStars = hasStarColumn(lines);
  const texts = lines.map((line) =>
    line.continuation && hasStars ? line.text.replace(/^\s*\*/, '') : line.text,
  );

  // The opening line starts right after its marker, so it is indented differently.
  const indentOf = (continuation: boolean): number =>
    Math.min(
      ...texts
        .filter((text, index) => lines[index]?.continuation === continuation && text.trim() !== '')
        .map((text) => text.length - text.trimStart().length),
    );
  const indents = { opening: indentOf(false), continued: indentOf(true) };
  return texts.map((text, index) =>
    text.slice(lines[index]?.continuation ? indents.continued : indents.opening),
  );
}
