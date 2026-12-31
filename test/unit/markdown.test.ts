import { describe, expect, it } from 'vitest';
import {
  codeBlock,
  escapeMarkdown,
  inlineCode,
  link,
  renderSegment,
  toPlainText,
} from '../../src/ui/markdown';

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

describe('codeBlock', () => {
  it('uses a fence that the code does not contain', () => {
    expect(codeBlock('a', 'c++')).toBe('```c++\na\n```');
    expect(codeBlock('```\na', 'md x')).toBe('````md\n```\na\n````');
  });
});

describe('link', () => {
  it.each([
    ['https://e.com/a_(b)', '[x](<https://e.com/a_(b)>)'],
    ['https://e.com/> [y](command:evil)', '[x](<https://e.com/%3E%20[y](command:evil)>)'],
    ['command:vscTranslator.clearCache', 'x'],
    [' command:evil', 'x'],
    ['', 'x'],
  ])('renders the address "%s" safely', (address, expected) => {
    expect(link('x', address)).toBe(expected);
  });
});

describe('renderSegment', () => {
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
    expect(items.map((item) => renderSegment(item))).toEqual([
      '`@param path` 開く `file_name` です',
      '2\\. 次',
    ]);
    expect(toPlainText(items)).toBe('@param path 開く file_name です\n2. 次');
  });
});
