import { describe, expect, it } from 'vitest';
import type { CommentBlock } from '../../src/extraction/types';
import { parseMarkdown } from '../../src/segmentation/markdownDocument';
import { splitIntoSegments } from '../../src/segmentation/segment';
import { displayWidth } from '../../src/segmentation/width';
import { fitText } from '../../src/ui/layout';
import { placeBeside, placeOver, type Placement } from '../../src/ui/placement';

/** Creates the parts of a translation without code. */
const plain = (value: string): { value: string; isCode: boolean }[] => [{ value, isCode: false }];

describe('fitText', () => {
  /** Creates lines that start at the left edge. */
  const lines = (...widths: number[]): { column: number; width: number }[] =>
    widths.map((width) => ({ column: 0, width }));

  it('counts wide characters twice', () => {
    expect(displayWidth('abc')).toBe(3);
    expect(displayWidth('日本語、')).toBe(8);
    expect(displayWidth('か\u3099')).toBe(2);
  });

  it('fills the lines of the original', () => {
    expect(fitText(plain('one two three four'), lines(9, 9), 'en')).toEqual([
      'one two',
      'three four',
    ]);
    expect(fitText(plain('one'), lines(9, 9), 'en')).toEqual(['one', '']);
  });

  it('gets wider instead of losing text', () => {
    const text = 'one two three four five six seven eight';
    expect(fitText(plain(text), lines(5), 'en')).toEqual([text]);
    expect(fitText(plain(text), lines(5, 5), 'en').join(' ')).toBe(text);
  });

  it('breaks Japanese between words, with punctuation at the end of a line', () => {
    const text = 'キャッシュに触れる前にロックを取得してください。そうしないと競合します。';
    const result = fitText(plain(text), lines(40, 40), 'ja');
    expect(result.join('')).toBe(text);
    expect(result[1]).not.toMatch(/^[、。]/);
  });

  it('does not start a line with a Japanese particle', () => {
    const parts = [{ value: '`key`', isCode: true }, ...plain(' は値の一部です')];
    for (const width of [5, 8, 12]) {
      expect(fitText(parts, lines(width, width, width), 'ja').join('\n')).not.toMatch(/^は/m);
    }
  });

  it('keeps code in one piece', () => {
    const parts = [...plain('呼び出し '), { value: '`a b c`', isCode: true }, ...plain('、その後')];
    expect(fitText(parts, lines(12, 14), 'ja')).toEqual(['呼び出し', '`a b c`、その後']);
  });

  it('cuts absurdly long lines', () => {
    const [line = ''] = fitText(plain('word '.repeat(500)), lines(10), 'en');
    expect(displayWidth(line)).toBeLessThanOrEqual(401);
    expect(line.endsWith('…')).toBe(true);
    const [whole = ''] = fitText(plain('word '.repeat(500)), lines(10), 'en', true);
    expect(whole).toHaveLength(2499);
  });
});

describe('placement', () => {
  const source = ['  foo(); // The first', '\t// @param x The value', '\t//   to use'];
  const block: CommentBlock = {
    startLine: 10,
    startColumn: 1,
    endLine: 11,
    endColumn: 12,
    lines: [
      { text: ' @param x The value', continuation: false, line: 11, column: 3 },
      { text: '   to use', continuation: false, line: 12, column: 3 },
    ],
  };
  const segments = splitIntoSegments(block.lines);
  const passage = { block, segments };
  const [segment] = segments;
  const lineText = (line: number): string => source[line - 10] ?? '';
  /** Returns the original text that a placement covers. */
  const covered = ({ line, start, end }: Placement): string => lineText(line).slice(start, end);

  it('covers exactly the original text', () => {
    const placements = segment ? placeOver(passage, segment, plain('使う値'), 'ja') : [];
    expect(placements.map(covered)).toEqual(['The value', 'to use']);
    expect(placements.map(({ text }) => text)).toEqual(['使う値', '']);
  });

  it('aligns translations next to the original', () => {
    const placements = segment
      ? placeBeside(passage, segment, plain('値'.repeat(50)), 'ja', lineText, 4)
      : [];
    expect(placements.map(({ line, start, end, gap }) => [line, start, end, gap])).toEqual([
      [11, 22, 22, 3],
      [12, 12, 12, 13],
    ]);
  });

  it('keeps the columns of a table aligned', () => {
    const table = ['| Name | Long name     |', '| ---- | ------------- |'];
    const texts = parseMarkdown(table).flatMap((cell) =>
      cell.segments.flatMap((text) => placeOver(cell, text, plain('名前'), 'ja')),
    );
    expect(texts.map(({ text }) => text)).toEqual(['名前', '名前         ']);
  });
});
