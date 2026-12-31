import { describe, expect, it } from 'vitest';
import { escapeMarkdown, inlineCode, renderSegments, toPlainText } from '../../src/ui/markdown';

describe('escapeMarkdown', () => {
  it.each([
    ['[x](command:evil)', '\\[x\\]\\(command\\:evil\\)'],
    ['<img src=x>', '&lt;img src=x&gt;'],
    ['**a** https://e.com', '\\*\\*a\\*\\* https\\://e\\.com'],
    ['a\n\n# b', 'a \\# b'],
    ['&lt;', '&amp;lt;'],
  ])('neutralizes "%s"', (text, expected) => {
    expect(escapeMarkdown(text)).toBe(expected);
  });
});

describe('inlineCode', () => {
  it.each([
    ['foo()', '`foo()`'],
    ['`foo`', '`foo`'],
    ['``a`b``', '``a`b``'],
    ['a`', '`` a` ``'],
    ['`', '`` ` ``'],
  ])('renders %s as %s', (text, expected) => {
    expect(inlineCode(text)).toBe(expected);
  });
});

describe('renderSegments', () => {
  const items = [
    {
      segment: { text: '', label: '@param path' },
      parts: [
        { value: '開く ', isCode: false },
        { value: 'file_name', isCode: true },
        { value: ' です', isCode: false },
      ],
    },
    { segment: { text: '', bullet: '2.' }, parts: [{ value: '次', isCode: false }] },
  ];

  it('combines labels, list markers and terms', () => {
    expect(renderSegments(items)).toBe('`@param path` 開く `file_name` です\n\n2\\. 次');
    expect(toPlainText(items)).toBe('@param path 開く file_name です\n2. 次');
  });
});
