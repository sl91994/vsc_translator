import { describe, expect, it } from 'vitest';
import type { Placement } from '../../src/ui/placement';
import { layOutRows, type RowText } from '../../src/ui/rows';

/** Lays out translations over whole lines, from the given columns on. */
function layOut(
  lines: readonly string[],
  translations: readonly { line: number; start?: number; end?: number; text: string }[][],
  top = { line: 0, character: 0 },
  pinned?: ReadonlySet<number>,
): RowText[] {
  const lineText = (line: number): string => lines[line] ?? '';
  const toPlacement = ({
    line,
    start = 0,
    end = lineText(line).length,
    text,
  }: (typeof translations)[number][number]): Placement => ({ line, start, end, text, gap: 0 });
  return layOutRows(
    translations.map((placements) => placements.map(toPlacement)),
    { lineText, tabSize: 4, top, pinned },
  );
}

describe('layOutRows', () => {
  const long = 'word '.repeat(40).trim();

  it('draws letters smaller if the text could cover the next line', () => {
    const scaleOf = (length: number, next: string): number | undefined =>
      layOut([long, next], [[{ line: 0, text: '値'.repeat(length) }]])[0]?.scale;
    expect(scaleOf(99, 'next')).toBe(1);
    expect(scaleOf(110, 'next')).toBeCloseTo(199 / 220);
    expect(scaleOf(200, 'next')).toBe(0.75);
    // An empty line may be covered.
    expect(scaleOf(110, '')).toBe(1);
  });

  it('keeps the size of texts that fit into one row in any case', () => {
    expect(layOut(['short', 'next'], [[{ line: 0, text: '値'.repeat(40) }]])[0]?.scale).toBe(1);
  });

  it('counts everything on the line', () => {
    const line = `| ${'a'.repeat(50)} | ${'b'.repeat(50)} |`;
    const cells = [
      [{ line: 0, start: 2, end: 52, text: '値'.repeat(25) }],
      [{ line: 0, start: 55, end: 105, text: '値'.repeat(30) }],
    ];
    const scales = layOut([line, 'next'], cells).map(({ scale }) => scale);
    expect(scales[0]).toBe(scales[1]);
    expect(scales[0]).toBeCloseTo(100 / 110);
  });

  it('uses one size for all lines of a paragraph', () => {
    const rows = layOut(
      [long, long, 'next'],
      [
        [
          { line: 0, text: '値' },
          { line: 1, text: '値'.repeat(110) },
        ],
      ],
    );
    expect(rows.map(({ scale }) => scale < 1)).toEqual([true, true]);
  });

  it('indents further rows like the editor does', () => {
    const marginOf = (line: string, start: number, end = line.length): RowText['margin'] =>
      layOut([line], [[{ line: 0, start, end, text: '値' }]])[0]?.margin;
    expect(marginOf('text', 0)).toEqual({ rest: 0, first: 0 });
    expect(marginOf('  - text', 4)).toEqual({ rest: 2, first: 2 });
    expect(marginOf('\t- text', 3)).toEqual({ rest: 4, first: 2 });
    expect(marginOf('[text](address)', 1, 5)).toBeUndefined();
    expect(marginOf(`${'x'.repeat(30)} // text`, 34)).toBeUndefined();
  });

  it('starts at the first visible row if the beginning was scrolled away', () => {
    const text = '0123456789 abcdefghi klmnopqrs';
    const rows = layOut([long], [[{ line: 0, text }]], { line: 0, character: 15 });
    expect(rows.map(({ start, end, text }) => ({ start, end, text }))).toEqual([
      { start: 0, end: 15, text: '' },
      { start: 15, end: long.length, text: 'abcdefghi klmnopqrs' },
    ]);
    expect(layOut([long], [[{ line: 0, text }]], { line: 0, character: 0 })).toHaveLength(1);
    expect(
      layOut([long], [[{ line: 0, text: '値' }]], { line: 0, character: 15 }).at(-1)?.text,
    ).toBe('');
  });

  it('keeps lines complete that the editor pins at the top', () => {
    const top = { line: 0, character: 15 };
    const rows = layOut([long], [[{ line: 0, text: 'text' }]], top, new Set([0]));
    expect(rows.map(({ start, text }) => [start, text])).toEqual([[0, 'text']]);
  });
});
