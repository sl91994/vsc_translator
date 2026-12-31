import { describe, expect, it } from 'vitest';
import { reverseGlossary, selectParagraphs, splitIntoWords } from '../../src/conversion/paragraphs';
import { rewriteComment } from '../../src/conversion/rewrite';
import { CommentIndex } from '../../src/extraction/commentIndex';
import { TextMateAnalyzer } from '../../src/extraction/textMateAnalyzer';
import { protect, restore } from '../../src/protection/protect';
import { needsTranslation } from '../../src/segmentation/language';
import { testRegistry } from './grammars';

/** English texts of the tests, by the text that they replace. */
const ENGLISH: Readonly<Record<string, string>> = {
  説明: 'Text.',
  長い説明: 'Asks the server for the user unless the cache still holds a recent version of it.',
  記号を含む長い説明:
    'Asks the server for the user unless the cache still holds a recent - or old one.',
};

/** Returns the texts of the paragraphs that would be converted. */
async function read(language: string, content: string, line = 0): Promise<string[]> {
  const { block } = await find(language, content, line);
  return selectParagraphs(block, (text) => needsTranslation(text, 'en')).map(({ text }) => text);
}

/** Finds the comment that starts on a line. */
async function find(language: string, content: string, line: number) {
  const lines = content.split('\n');
  const grammar = await testRegistry.load(language);
  if (!grammar) throw new Error(`no grammar for ${language}`);
  const index = new CommentIndex(
    { lineCount: lines.length, lineAt: (current) => lines[current] ?? '' },
    new TextMateAnalyzer(grammar),
  );
  const block = (await index.blocksIn(line, line))[0];
  if (!block) throw new Error('no comment');
  return { lines, block };
}

/** Converts the comment that starts on a line, and returns the whole file. */
async function convert(language: string, content: string, line = 0): Promise<string | undefined> {
  const { lines, block } = await find(language, content, line);
  const replacements = selectParagraphs(block, (text) => needsTranslation(text, 'en')).map(
    ({ segment, text }) => ({
      segment,
      words: splitIntoWords([{ value: ENGLISH[text] ?? `<${text}>`, isCode: false }]),
    }),
  );
  const own = lines.slice(block.startLine, block.endLine + 1);
  const result = rewriteComment(block, own, replacements, { maxWidth: 50, tabSize: 4 });
  if (!result) return undefined;
  /** Returns the lines before or after the change. */
  const side = (other: 'added' | 'removed'): string[] =>
    result.diff.filter(({ kind }) => kind !== other).map(({ text }) => text);
  expect(side('added')).toEqual(own);
  const before = lines.slice(0, block.startLine);
  const after = lines.slice(block.endLine + 1);
  const changed =
    (own[0] ?? '').slice(0, block.startColumn) +
    result.text +
    (own.at(-1) ?? '').slice(block.endColumn);
  // The comparison must show exactly what will be in the file.
  expect(side('removed').join('\n')).toBe(changed);
  return [...before, changed, ...after].join('\n');
}

describe('selectParagraphs', () => {
  it('keeps the markup of documentation, unlike a hover', async () => {
    expect(await read('typescript', '/** {@link Foo} を<b>返す</b> */')).toEqual([
      '{@link Foo} を<b>返す</b>',
    ]);
  });

  it('leaves out English, code and tags', async () => {
    const comment =
      '/**\n * 説明\n *\n * Done.\n *\n * @param id 値\n * @example\n * run("例")\n */';
    expect(await read('typescript', comment)).toEqual(['説明', '値']);
    expect(await read('typescript', '// 説明\n// print("例");')).toEqual(['説明']);
  });

  it('converts text that only looks like code if there is nothing else', async () => {
    expect(await read('typescript', '// width = 幅')).toEqual(['width = 幅']);
  });
});

describe('rewriteComment', () => {
  it.each([
    ['a line comment', 'c', '  // 説明', '  // Text.'],
    ['a comment without a space', 'c', '//説明', '//Text.'],
    ['a wide space', 'c', '//　説明', '// Text.'],
    ['a comment behind code', 'c', 'run(); // 説明', 'run(); // Text.'],
    ['a short block comment', 'c', '/* 説明 */ run();', '/* Text. */ run();'],
    ['a comment with spaces behind it', 'c', '/* 説明 */ run();  ', '/* Text. */ run();  '],
    ['one statement per line', 'c', '// 説明\n// 説明', '// Text.\n// Text.'],
    ['a Japanese list', 'c', '// ・説明\n// ① 説明', '// - Text.\n// ① Text.'],
    [
      'tags',
      'typescript',
      '/**\n * 説明\n *\n * @returns 説明\n */',
      '/**\n * Text.\n *\n * @returns Text.\n */',
    ],
    [
      'XML documentation',
      'csharp',
      '/// <summary>\n/// 説明\n/// </summary>\n/// <returns>説明</returns>',
      '/// <summary>\n/// Text.\n/// </summary>\n/// <returns>Text.</returns>',
    ],
    ['a docstring', 'python', 'def f():\n    """説明"""', 'def f():\n    """Text."""', 1],
  ])('replaces only the text of %s', async (_, language, content, expected, line = 0) => {
    expect(await convert(language, content, line)).toBe(expected);
  });

  it.each([
    [
      'line comments',
      'c',
      '\t// 長い説明\n\trun();',
      '\t// Asks the server for the user unless the\n\t// cache still holds a recent version of it.\n\trun();',
    ],
    [
      'list items',
      'c',
      '// - 長い説明',
      '// - Asks the server for the user unless the cache\n//   still holds a recent version of it.',
    ],
    [
      'tags',
      'typescript',
      '/**\n * @param id 長い説明\n */',
      '/**\n * @param id Asks the server for the user unless\n *   the cache still holds a recent version of it.\n */',
    ],
    [
      'documentation on a single line',
      'typescript',
      '  /** 長い説明 */',
      '  /**\n   * Asks the server for the user unless the cache\n   * still holds a recent version of it.\n   */',
    ],
    [
      'docstrings',
      'python',
      '"""説明\n\nArgs:\n    id: 長い説明\n"""',
      '"""Text.\n\nArgs:\n    id: Asks the server for the user unless the\n        cache still holds a recent version of it.\n"""',
    ],
    [
      'other block comments',
      'html',
      '<!-- 長い説明 -->',
      '<!-- Asks the server for the user unless the\n     cache still holds a recent version of it. -->',
    ],
    [
      'comments with longer lines',
      'c',
      `// 長い説明\n//\n// ${'x'.repeat(67)}`,
      `// Asks the server for the user unless the cache still holds a recent\n// version of it.\n//\n// ${'x'.repeat(67)}`,
    ],
  ])('adds lines to %s if needed', async (_, language, content, expected) => {
    expect(await convert(language, content)).toBe(expected);
  });

  it('removes lines that are no longer needed', async () => {
    expect(await convert('c', '// 説明は，\n// 続く\nrun();')).toBe('// <説明は，続く>\nrun();');
    // Every line has its own markers here.
    expect(await convert('c', '/* 説明は */\n/* 続く */')).toBe('/* <説明は続く> */');
  });

  it('adds no lines where they would end up in the code', async () => {
    const text = ENGLISH['長い説明'] ?? '';
    expect(await convert('c', 'run(); // 長い説明')).toBe(`run(); // ${text}`);
    expect(await convert('c', '/* 長い説明 */ run();')).toBe(`/* ${text} */ run();`);
  });

  it('keeps spaces behind a comment that gets several lines', async () => {
    expect((await convert('c', '/* 長い説明 */  '))?.split('\n').at(-1)).toBe(' */  ');
  });

  it('gives up if a tag in the middle of the text would get lost', async () => {
    const comment = '/// <param name="a">説明は</param>\n/// 続く';
    expect(await convert('csharp', comment)).toBeUndefined();
  });

  it('starts no line with something that looks like a list marker', async () => {
    const comment =
      '// 記号を含む長い説明\n//\n// 123456789 123456789 123456789 123456789 123456789 123456789 1234';
    const [first = '', second = ''] = (await convert('c', comment))?.split('\n') ?? [];
    expect(first).toBe('// Asks the server for the user unless the cache still holds a');
    expect(second).toBe('// recent - or old one.');
  });
});

describe('splitIntoWords', () => {
  it('removes everything that could end a line or reorder it', () => {
    const value = 'one\r\ntwo\u2028three\u0085four\u0000five \u202esix\u2066';
    expect(splitIntoWords([{ value, isCode: false }])).toEqual([
      'one',
      'two',
      'three',
      'four',
      'five',
      'six',
    ]);
  });

  it('keeps code together', () => {
    const parts = [
      { value: 'Use ', isCode: false },
      { value: '`foo(a, b)`', isCode: true },
      { value: ', not both.', isCode: false },
    ];
    expect(splitIntoWords(parts)).toEqual(['Use', '`foo(a, b)`,', 'not', 'both.']);
  });
});

describe('reverseGlossary', () => {
  it('leads from the language of the user into English', () => {
    const glossary = reverseGlossary({ 'race condition': '競合状態', middleware: null });
    expect(glossary).toEqual({ 競合状態: 'race condition', middleware: null });
    const source = protect('競合状態を防ぐ', glossary);
    const answer = [
      { type: 'text', value: 'Prevents a ' },
      { type: 'term', value: '競合状態' },
    ] as const;
    const { parts, missing } = restore(source, answer);
    expect(parts.map(({ value }) => value).join('')).toBe('Prevents a race condition');
    expect(missing).toEqual([]);
    // Models may translate the term by themselves instead of copying it.
    const own = [{ type: 'text', value: 'Prevents race conditions' }] as const;
    expect(restore(source, own).missing).toEqual([]);
    expect(restore(source, [{ type: 'text', value: 'Prevents races' }]).missing).toEqual([
      'race condition',
    ]);
  });
});
