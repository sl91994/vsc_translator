/** Formatting that carries no meaning in a translation. */
const FORMATTING_TAG =
  /<\/?(?:a|b|i|em|strong|small|p|br|ul|ol|li|dl|dt|dd|tt|sub|sup|para|remarks|summary)(?:\s[^<>]*)?\/?>/gi;

/** Replaces notation around code with plain backticks. Applied from top to bottom. */
const CODE_NOTATION: readonly (readonly [RegExp, string])[] = [
  // Javadoc and JSDoc: {@code x} and {@literal x}.
  [/\{@(?:code|literal|value)\s+([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g, '`$1`'],
  // Links with a label read like normal text, and links without one like code.
  [/\{@(?:link|linkcode|linkplain|see)\s+[^\s(}|]+(?:\([^)]*\))?\s*(?:\|\s*|\s)([^}]+)\}/g, '$1'],
  [/\{@(?:link|linkcode|linkplain|see)\s+([^\s}]+)\s*\}/g, '`$1`'],
  // C# and HTML.
  [/<(?:see|seealso|paramref|typeparamref)\s+\w+="([^"]*)"\s*\/>/g, '`$1`'],
  [/<(c|code|kbd|samp|var)>([^<>`]+)<\/\1>/gi, '`$2`'],
  // Sphinx roles and links.
  [/:[a-z][a-z:]*:(`[^`]+`)/g, '$1'],
  [/`([^`<>]+?)\s*<[^`<>]+>`__?/g, '$1'],
  // Markdown and rustdoc links. The lookbehind excludes array accesses such as a[0][1].
  [/(?<![\w\])`])!?\[(`[^`]+`)\](?:\[[^\]]*\]|\([^)\s]*\))?/g, '$1'],
  [/(?<![\w\])`])!?\[([^[\]]*\p{L}{2}[^[\]]*)\](?:\[[^\]]*\]|\([^)\s]*\))/gu, '$1'],
];

/** Reduces the markup of documentation comments to plain text with code in backticks. */
export function simplifyInline(text: string): string {
  const converted = CODE_NOTATION.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    text,
  );
  return (
    converted
      // Odd elements are code in backticks, which must stay as it is.
      .split(/(`+[^`]+`+)/)
      .map((piece, index) => (index % 2 === 1 ? piece : piece.replace(FORMATTING_TAG, ' ')))
      .join('')
      .replace(/\s+/g, ' ')
      .replace(/ (?=[.,;:!?)](?:\s|$))/g, '')
      .trim()
  );
}
