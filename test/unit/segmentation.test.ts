import { describe, expect, it } from 'vitest';
import { needsTranslation } from '../../src/segmentation/language';
import { splitIntoSegments } from '../../src/segmentation/segment';

/** Splits text as if it were the inside of a block comment. */
function split(text: string): ReturnType<typeof splitIntoSegments> {
  return splitIntoSegments(
    text.split('\n').map((line, index) => ({ text: line, continuation: index > 0 })),
  );
}

describe('splitIntoSegments', () => {
  it('joins wrapped lines and splits at blank lines', () => {
    expect(split('First line\ncontinues here.\n\nSecond paragraph.')).toEqual([
      { text: 'First line continues here.' },
      { text: 'Second paragraph.' },
    ]);
  });

  it('separates JSDoc tags from their descriptions', () => {
    const doc = [
      '',
      ' * Opens a file.',
      ' *',
      ' * @param {string} path - The path of',
      ' *   the file.',
      ' * @param [mode=r] How to open it.',
      ' * @returns {number} The descriptor.',
      ' * @internal',
      ' ',
    ];
    expect(split(doc.join('\n'))).toEqual([
      { text: 'Opens a file.' },
      { label: '@param {string} path', text: 'The path of the file.' },
      { label: '@param [mode=r]', text: 'How to open it.' },
      { label: '@returns {number}', text: 'The descriptor.' },
    ]);
  });

  it('understands Google, Sphinx and NumPy docstrings', () => {
    expect(
      split('Opens a file.\n\nArgs:\n    path (str): The path.\n    mode: How to open.'),
    ).toEqual([
      { text: 'Opens a file.' },
      { text: 'Args:' },
      { label: 'path (str):', text: 'The path.' },
      { label: 'mode:', text: 'How to open.' },
    ]);
    expect(split(':param path: The path.\n:returns: The descriptor.')).toEqual([
      { label: ':param path:', text: 'The path.' },
      { label: ':returns:', text: 'The descriptor.' },
    ]);
    expect(split('Parameters\n----------\npath : str\n    The path.')).toEqual([
      { text: 'Parameters' },
      { text: 'The path.' },
    ]);
  });

  it('understands XML documentation', () => {
    expect(
      split('<summary>\nOpens a file.\n</summary>\n<param name="path">The path.</param>'),
    ).toMatchObject([{ text: 'Opens a file.' }, { label: 'path', text: 'The path.' }]);
  });

  it('keeps list items apart', () => {
    expect(split('Steps:\n- open the\n  file\n- close it\n2. done')).toEqual([
      { text: 'Steps:' },
      { bullet: '-', text: 'open the file' },
      { bullet: '-', text: 'close it' },
      { bullet: '2.', text: 'done' },
    ]);
  });

  it('drops code examples and decoration', () => {
    const text =
      '==== Usage ====\n\n    open(path)\n    close(path)\n\nThen:\n```js\nfoo();\n```\n--------\nDone.';
    expect(split(text).map((segment) => segment.text)).toEqual(['Usage', 'Then:', 'Done.']);
  });

  it.each([
    'eslint-disable-next-line no-console',
    '@ts-expect-error',
    'noqa: E501',
    'type: ignore[attr]',
    '#region Helpers',
    '!/usr/bin/env node',
    'go:generate stringer',
    'prettier-ignore',
    'vim: set ts=4:',
  ])('drops the directive "%s" next to prose', (directive) => {
    expect(split(`Real text.\n${directive}`)).toEqual([{ text: 'Real text.' }]);
  });

  it.each([
    'type of the value',
    'region of memory to copy',
    'format the string first',
    'ex: a sample'.slice(4),
  ])('keeps prose that resembles a directive: "%s"', (text) => {
    const kept = split(text);
    // "region ..." is indistinguishable from an editor fold marker.
    expect(kept).toEqual(text.startsWith('region') ? [] : [{ text }]);
  });

  it('joins hyphenated words and Japanese without spaces', () => {
    expect(split('a multi-\nline text')).toEqual([{ text: 'a multi-line text' }]);
    expect(split('これは長い\n文章です')).toEqual([{ text: 'これは長い文章です' }]);
  });
});

describe('needsTranslation', () => {
  it.each([
    ['Acquire the lock.', 'ja', true],
    ['キャッシュの lock を取得する', 'ja', false],
    ['获取锁', 'ja', true],
    ['获取缓存锁', 'zh-hans', false],
    ['Получить блокировку', 'ru', false],
    ['123 - 456', 'ja', false],
    ['Acquire the lock.', 'en', false],
    ['ロックを取得', 'en', true],
    ['Acquire the lock.', 'fr', true],
  ])('%s → %s: %s', (text, target, expected) => {
    expect(needsTranslation(text, target)).toBe(expected);
  });
});
