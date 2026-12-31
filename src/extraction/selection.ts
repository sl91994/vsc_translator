import { CommentIndex } from './commentIndex';
import { GENERIC_RULES, MarkerAnalyzer } from './markerAnalyzer';
import type { CommentLine } from './types';

/**
 * Removes comment markers from selected text. The selection may hold several comments and
 * other text, or start and end inside of a comment.
 */
export async function readSelection(text: string): Promise<CommentLine[]> {
  const source = text.split(/\r?\n/);
  const index = new CommentIndex(
    { lineCount: source.length, lineAt: (line) => source[line] ?? '' },
    new MarkerAnalyzer(GENERIC_RULES, true),
  );

  const lines: CommentLine[] = [];
  for (let line = 0; line < source.length; line++) {
    const content = source[line] ?? '';
    const block = content.trim() ? await index.blockAt(line, content.search(/\S/)) : undefined;
    const isWhole = block && source[block.endLine]?.slice(block.endColumn).trim() === '';
    if (isWhole) {
      lines.push(...block.lines);
      line = block.endLine;
    } else {
      lines.push({
        text: content.replace(/\s*\*+\/\s*$/, ''),
        // Lines from the middle of a comment may have a column of `*`.
        continuation: /^\s*\*(?!\*)/.test(content),
      });
    }
  }
  return lines;
}
