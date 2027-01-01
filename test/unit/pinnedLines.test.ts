import { describe, expect, it } from 'vitest';
import { enclosingLines, opensBlock } from '../../src/ui/pinnedLines';

/** Returns the contents of the lines that enclose the line with the given content. */
function enclosing(text: string, content: string): string[] {
  const lines = text.split('\n');
  const line = lines.findIndex((other) => other.includes(content));
  const source = { count: lines.length, textOf: (index: number): string => lines[index] ?? '' };
  return enclosingLines(source, line).map((index) => lines[index]?.trim() ?? '');
}

describe('enclosingLines', () => {
  it('finds the beginnings of all blocks around a line', () => {
    const text = 'class A { // one\n  a() {}\n\n  b() { // two\n    c();\n\n    d();\n  }\n}';
    expect(enclosing(text, 'd()')).toEqual(['b() { // two', 'class A { // one']);
    expect(enclosing(text, 'a()')).toEqual(['class A { // one']);
    expect(enclosing(text, 'class')).toEqual([]);
  });

  it('works without brackets', () => {
    expect(enclosing('class A:\n    def b(self):\n        pass\n\n        d()', 'd()')).toEqual([
      'def b(self):',
      'class A:',
    ]);
  });

  it('skips brackets and parameters on lines of their own', () => {
    expect(enclosing('void a() // one\n{\n\tb();\n}', 'b()')).toEqual(['void a() // one']);
    expect(enclosing('function a( // one\n  b,\n) {\n  c();\n}', 'c()')).toEqual([
      'function a( // one',
    ]);
  });

  it('goes by the next line with content if the line is empty', () => {
    const lines = ['a {', '', '  b', '}', ''];
    const source = { count: lines.length, textOf: (index: number): string => lines[index] ?? '' };
    expect(enclosingLines(source, 1)).toEqual([0]);
    expect(enclosingLines(source, 4)).toEqual([]);
  });

  it('gives up in huge blocks', () => {
    let read = 0;
    const source = {
      count: 1_000_000,
      textOf: (line: number): string => {
        read++;
        return line === 0 ? 'a {' : '  b';
      },
    };
    expect(enclosingLines(source, 999_999)).toEqual([]);
    expect(read).toBeLessThan(10_010);
  });
});

describe('opensBlock', () => {
  it('compares a line with the next one', () => {
    expect(opensBlock('class A { // one', '  b();')).toBe(true);
    expect(opensBlock('void a() // one', '{')).toBe(true);
    expect(opensBlock('  a(); // one', '  b();')).toBe(false);
    expect(opensBlock('  a(); // one', '}')).toBe(false);
    expect(opensBlock('  a(); // one', '')).toBe(false);
  });
});
