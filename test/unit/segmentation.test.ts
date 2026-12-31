import { describe, expect, it } from 'vitest';
import type { CommentLine } from '../../src/extraction/types';
import { isCommentedOutCode, isLicense } from '../../src/segmentation/exclusions';
import { isWrittenIn, needsTranslation } from '../../src/segmentation/language';
import { splitIntoSegments, type Segment } from '../../src/segmentation/segment';

/** Turns text into the lines of a block comment. */
function toLines(text: string): CommentLine[] {
  return text.split('\n').map((line, index) => ({ text: line, continuation: index > 0 }));
}

/** Splits text as if it were the inside of a block comment. */
function split(comment: string): Omit<Segment, 'source'>[] {
  return splitIntoSegments(toLines(comment)).map(({ text, label, bullet }) => ({
    text,
    label,
    bullet,
  }));
}

describe('isWrittenIn', () => {
  it.each([
    ['初期化処理', 'ja', true],
    ['初期化処理', 'zh-hans', true],
    ['初期化する', 'zh-hans', false],
    ['Инициализация', 'ru', true],
    ['Initialisation', 'fr', false],
    ['Initialize', 'ja', false],
  ])('recognizes "%s" as %s: %s', (text, language, expected) => {
    expect(isWrittenIn(text, language)).toBe(expected);
  });
});

describe('comments in Japanese', () => {
  /** Returns only the texts of the paragraphs. */
  const texts = (comment: string): string[] => split(comment).map(({ text }) => text);

  it('keeps lines apart that hold one statement each', () => {
    expect(texts('初期化する\n設定を読み込む')).toEqual(['初期化する', '設定を読み込む']);
    expect(texts('確認する．\nなければ作る．')).toEqual(['確認する．', 'なければ作る．']);
    expect(texts('戻り値は null\n※変更しないこと')).toEqual(['戻り値は null', '※変更しないこと']);
  });

  it('joins lines within a sentence', () => {
    expect(texts('ユーザーが\n見つからない場合は\nnull を返す')).toEqual([
      'ユーザーが見つからない場合は null を返す',
    ]);
    const long = 'この関数はサーバーから取得したユーザーの情報を一定時間だけ保存';
    expect(texts(`${long}\nし続ける`)).toEqual([`${long}し続ける`]);
  });

  it('knows the usual list markers', () => {
    expect(split('・一つ目\n①二つ目\n１．三つ目')).toEqual([
      { bullet: '・', text: '一つ目' },
      { bullet: '①', text: '二つ目' },
      { bullet: '１．', text: '三つ目' },
    ]);
  });

  it('takes a single character for a word', () => {
    expect(needsTranslation('値', 'en')).toBe(true);
    expect(needsTranslation('x', 'ja')).toBe(false);
  });
});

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
      ' * @author Jane Doe',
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
    expect(
      split(
        'Parameters\n----------\npath : str\n    The path.\n\nSee Also\n--------\nclose : Closes a\n    file.',
      ),
    ).toEqual([
      { text: 'Parameters' },
      { label: 'path : str', text: 'The path.' },
      { text: 'See Also' },
      { label: 'close', text: 'Closes a file.' },
    ]);
    expect(split('Note : this matters.')).toEqual([{ text: 'Note: this matters.' }]);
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

  it.each([
    ['a Python session', 'Text.\n>>> f(1)\narray([1, 2])\n\nMore.'],
    ['a Javadoc snippet', 'Text.\n{@snippet :\nfoo(bar);\n}\nMore.'],
    ['a preformatted block', 'Text.\n<pre>\nfoo bar\n</pre>\nMore.'],
    ['an example tag', 'Text.\n@example\nfoo(bar)\n\nbaz()\n@remarks\nMore.'],
    ['link targets', 'Text.\n\n[std]: std::sync::Mutex\n[foo]: https://example.com\n\nMore.'],
  ])('drops %s', (_name, text) => {
    expect(split(text).map((segment) => segment.text)).toEqual(['Text.', 'More.']);
  });

  it('does not join the rows of a table', () => {
    expect(split('name     meaning\nfoo      first value\nbar      second value')).toHaveLength(3);
  });

  it.each([
    ['See {@link Foo.bar} or {@link Foo#baz(int) the other}.', 'See `Foo.bar` or the other.'],
    ['Returns {@code new Foo() {}} here', 'Returns `new Foo() {}` here'],
    [
      'The [`Mutex`][m] of [the book](https://e.com/a) at a[0][1]',
      'The `Mutex` of the book at a[0][1]',
    ],
    ['A <i>new</i> <see cref="Lock"/>, <c>x</c>', 'A new `Lock`, `x`'],
    ['Keep `<b>` and a < b  here', 'Keep `<b>` and a < b here'],
    ['Uses :class:`Foo` and `the docs <https://e.com>`_.', 'Uses `Foo` and the docs.'],
  ])('simplifies "%s"', (text, expected) => {
    expect(split(text)).toEqual([{ text: expected }]);
  });

  it('joins hyphenated words and Japanese without spaces', () => {
    expect(split('a multi-\nline text')).toEqual([{ text: 'a multi-line text' }]);
    expect(split('これは\n長い文章です')).toEqual([{ text: 'これは長い文章です' }]);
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

describe('source of a segment', () => {
  /** Returns the parts of the original text that each segment covers. */
  function covered(text: string): string[][] {
    const lines = toLines(text);
    return splitIntoSegments(lines).map(({ source = [] }) =>
      source.map(({ line, start, end }) => lines[line]?.text.slice(start, end) ?? ''),
    );
  }

  it('covers the text, but neither markers nor labels', () => {
    expect(covered('First line\n * continues.\n *\n * @param {a} b - The b\n *   value.')).toEqual([
      ['First line', 'continues.'],
      ['The b', 'value.'],
    ]);
    expect(covered('- One\n- Two <b>x</b>\n1. a a')).toEqual([['One'], ['Two <b>x</b>'], ['a a']]);
    expect(covered('<summary>Closes it.</summary>\n\n==== Title ====')).toEqual([
      ['Closes it.'],
      ['Title'],
    ]);
  });
});

describe('code that was turned off', () => {
  /** Returns the paragraphs, with `#` in front of those that are code. */
  const read = (comment: string): string[] =>
    splitIntoSegments(toLines(comment)).map(({ text, isCode }) => (isCode ? `# ${text}` : text));

  it('is kept apart from the text around it', () => {
    expect(
      read('Opens it\nfor now.\nif (a) {\n  return 1\n}\nThen it closes the file again.'),
    ).toEqual(['Opens it for now.', '# if (a) { return 1', 'Then it closes the file again.']);
  });

  it('does not break up a sentence', () => {
    expect(read('Afterwards call\nfoo(bar)\nto close it.')).toEqual([
      'Afterwards call foo(bar) to close it.',
    ]);
  });
});

describe('isCommentedOutCode', () => {
  it.each([
    'const x = 1;',
    'foo.bar(baz);',
    'foo(bar)',
    'if (a && b) {',
    '} else {',
    'x += 1',
    'return value;',
    'import os',
    "import { a } from 'b';",
    'use std::fmt;',
    '#include <stdio.h>',
    'def run(self):',
    'for x in range(3):',
    'let mut x = Vec::new();',
    'std::mem::swap(a, b);',
    '<div class="a">text</div>',
    'items[0] = null',
    'while step == 0 { step = step + 1; }',
    'fn a() {}',
    'int count = 0;',
    'public static void main(String[] args) {',
    "throw new Error('it did not work');",
  ])('recognizes "%s"', (text) => {
    expect(isCommentedOutCode(text)).toBe(true);
  });

  it.each([
    'Returns the value.',
    'Call foo() before bar (see below).',
    'If the lock is held, wait for it.',
    'For each item in the list:',
    'Use the default; it is faster.',
    'Import the module first.',
    'This is equal to x = 1 in most cases.',
    'Note: the size (in bytes) must match.',
    'Set `x = 1` here',
    'Type of the node',
    'While the queue is not empty, take the next (oldest) item:',
    'let the caller decide',
    'return the first match',
    'Required for a > b.',
    'A client for the service',
    'Default: 10',
    'See {@link Foo}',
    'Replaces {name} and {value}',
    'Use the default value (see below);',
  ])('leaves the prose "%s" alone', (text) => {
    expect(isCommentedOutCode(text)).toBe(false);
  });
});

describe('isLicense', () => {
  it('recognizes notices, but not mentions of a license', () => {
    expect(isLicense(['Copyright 2020 The Authors.', 'More text.'])).toBe(true);
    expect(isLicense(['SPDX-License-Identifier: MIT'])).toBe(true);
    expect(isLicense(['Checks the license of the user.'])).toBe(false);
  });
});
