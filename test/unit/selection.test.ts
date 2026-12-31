import { describe, expect, it } from 'vitest';
import { readSelection } from '../../src/extraction/selection';
import { splitIntoSegments } from '../../src/segmentation/segment';

/** Returns the paragraphs of selected text. */
async function read(text: string): Promise<string[]> {
  return splitIntoSegments(await readSelection(text)).map((segment) => segment.text);
}

describe('readSelection', () => {
  it.each([
    ['a block comment', '/* Returns the\nreversed key. */', ['Returns the reversed key.']],
    ['a documentation comment', '/**\n * Returns the\n * key.\n */', ['Returns the key.']],
    [
      'line comments',
      '  // First\n  // text.\n\n  // Second text.',
      ['First text.', 'Second text.'],
    ],
    ['the middle of a comment', ' * Returns the\n * key.\n */', ['Returns the key.']],
    [
      'a comment without its start',
      'Returns the\n * reversed\n * key. */',
      ['Returns the reversed key.'],
    ],
    ['plain text', 'Some words\nand more', ['Some words and more']],
    ['text before a comment', 'Plain text.\n\n/* Comment. */', ['Plain text.', 'Comment.']],
  ])('reads %s', async (_, text, expected) => {
    expect(await read(text)).toEqual(expected);
  });
});
