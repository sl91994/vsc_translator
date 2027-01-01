/**
 * How far to look for the beginning of a block. Longer blocks are rare, and looking through all
 * of a huge file while the user scrolls would take too long.
 */
const MAX_DISTANCE = 10_000;

/** Access to the lines of a document. */
export interface Lines {
  readonly count: number;
  readonly textOf: (line: number) => string;
}

/**
 * Finds the beginnings of the blocks of code that a line belongs to. Editors keep them at the top
 * while the user scrolls through the block. Goes by the indentation, which works in any language.
 */
export function enclosingLines({ count, textOf }: Lines, line: number): number[] {
  let indent = 0;
  for (let next = line; next < count; next++) {
    const text = textOf(next);
    if (text.trim() === '') continue;
    indent = indentOf(text);
    break;
  }
  const found: number[] = [];
  for (let next = line - 1; next >= 0 && indent > 0 && line - next <= MAX_DISTANCE; next--) {
    const text = textOf(next);
    if (text.trim() === '' || indentOf(text) >= indent) continue;
    indent = indentOf(text);
    // The block starts further up if this is only its bracket, or the end of its parameters.
    if (/^\s*[{})\]]/.test(text)) indent++;
    else found.push(next);
  }
  return found;
}

/** Tells whether a line is the beginning of a block, given the line after it. */
export function opensBlock(text: string, next: string): boolean {
  return indentOf(next) > indentOf(text) || /^\s*\{/.test(next);
}

/** Returns the number of characters in front of the content of a line. */
function indentOf(text: string): number {
  return text.length - text.trimStart().length;
}
