import { describe, expect, it } from 'vitest';
import { parseMarkdown } from '../../src/segmentation/markdownDocument';

/** Returns the texts to translate. */
function textsOf(document: string): string[] {
  return parseMarkdown(document.split('\n')).flatMap(({ segments }) =>
    segments.map(({ text }) => text),
  );
}

/** Puts «» around everything in a document that a translation would cover. */
function mark(document: string): string {
  const lines = document.split('\n');
  const ranges = parseMarkdown(lines)
    .flatMap(({ block }) => block.lines)
    .map(({ line, column, text }) => ({ line, start: column, end: column + text.length }))
    .sort((a, b) => b.start - a.start);
  for (const { line, start, end } of ranges) {
    const text = lines[line] ?? '';
    lines[line] = `${text.slice(0, start)}«${text.slice(start, end)}»${text.slice(end)}`;
  }
  return lines.join('\n');
}

describe('parseMarkdown', () => {
  it('reads paragraphs, headings, lists and quotes', () => {
    const document = [
      '# The title #',
      '',
      'A paragraph with **bold** words',
      'on two lines.',
      '',
      '- First item',
      '  goes on',
      '  1. Nested item',
      '',
      '     Second paragraph',
      '* [ ] Open task',
      '',
      '> Quoted text',
      'without a marker',
      '> - in a list',
      '',
      'Underlined',
      '---',
    ].join('\n');
    expect(mark(document)).toBe(
      [
        '# «The title» #',
        '',
        '«A paragraph with **bold** words»',
        '«on two lines.»',
        '',
        '- «First item»',
        '  «goes on»',
        '  1. «Nested item»',
        '',
        '     «Second paragraph»',
        '* [ ] «Open task»',
        '',
        '> «Quoted text»',
        '«without a marker»',
        '> - «in a list»',
        '',
        '«Underlined»',
        '---',
      ].join('\n'),
    );
    expect(textsOf(document)).toEqual([
      'The title',
      'A paragraph with bold words on two lines.',
      'First item goes on',
      'Nested item',
      'Second paragraph',
      'Open task',
      'Quoted text without a marker',
      'in a list',
      'Underlined',
    ]);
  });

  it('tells the level of headings', () => {
    const passages = parseMarkdown(['# One', 'text', '', '### [Three](#x)', '', 'Two', '---']);
    expect(passages.map(({ level }) => level)).toEqual([1, undefined, 3, 2]);
  });

  it('leaves out everything that is not text', () => {
    const document = [
      '---',
      'title: Metadata',
      '---',
      '[![Badge](https://example.com/a.svg)](https://example.com)',
      '',
      '```sh',
      '# Not a heading',
      '```',
      '',
      '    indented code',
      '',
      '<!-- A comment',
      'on two lines -->',
      '',
      '[name]: https://example.com "Title"',
      '',
      '$$',
      'x = text',
      '$$',
      '',
      '***',
    ].join('\n');
    expect(mark(document)).toBe(document);
  });

  it('keeps formatting that applies to the whole text in place', () => {
    const document = [
      '- [Installation](#installation)',
      '- **Important**',
      '- ***[Both](a.md)***',
      '- <b>HTML</b>',
      '- ![icon](a.svg) Text',
      '- **Label:** text',
    ].join('\n');
    expect(mark(document)).toBe(
      [
        '- [«Installation»](#installation)',
        '- **«Important»**',
        '- ***[«Both»](a.md)***',
        '- <b>«HTML»</b>',
        '- ![icon](a.svg) «Text»',
        '- «**Label:** text»',
      ].join('\n'),
    );
    expect(parseMarkdown(document.split('\n')).map(({ isMixed }) => isMixed)).toEqual([
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it('drops the addresses of links in a sentence, but keeps code', () => {
    expect(
      textsOf('See [Installation](#a), [`run()`](b.md), <https://example.com> and [x].'),
    ).toEqual(['See Installation, `run()`, https://example.com and [x].']);
    expect(textsOf('See [the docs][d].\n\n[d]: https://example.com')).toEqual(['See the docs.']);
  });

  it('reads the cells of a table', () => {
    const document = [
      '> | Name   | What it *does*   |',
      '> | ------ | ---------------- |',
      '> | `a`    | One \\| other     |',
      '> | [B](b) |                  |',
    ].join('\n');
    expect(mark(document)).toBe(
      [
        '> | «Name  » | «What it *does*  » |',
        '> | ------ | ---------------- |',
        '> | `a`    | «One \\| other    » |',
        '> | «[B](b)» |                  |',
      ].join('\n'),
    );
    expect(textsOf(document)).toEqual(['Name', 'What it does', 'One | other', 'B']);
  });

  it('separates lines only where the author did', () => {
    expect(textsOf('One  \nTwo\\\nThree<br>Four\nfive')).toEqual([
      'One',
      'Two',
      'Three',
      'Four five',
    ]);
  });

  it('knows notation that is common but not part of Markdown', () => {
    const document = [
      '> [!NOTE]',
      '> Read this.',
      '',
      ':::tip Title',
      'In a box.',
      ':::',
      '',
      '[^1]: First note',
      '[^2]: Second note',
    ].join('\n');
    expect(mark(document)).toBe(
      [
        '> [!NOTE]',
        '> «Read this.»',
        '',
        ':::tip Title',
        '«In a box.»',
        ':::',
        '',
        '[^1]: «First note»',
        '[^2]: «Second note»',
      ].join('\n'),
    );
  });

  it('reads HTML without its tags', () => {
    const document = [
      '<h1 align="center">',
      '  <img src="a.svg"',
      '    alt="The logo">',
      '  Great <b>tool</b>',
      '</h1>',
      '',
      '<details><summary>More</summary>',
      '<pre>some code</pre>',
      '<p>Press <kbd>Ctrl</kbd> &amp; wait',
      'a moment</p>',
      '</details>',
    ].join('\n');
    expect(mark(document)).toBe(
      [
        '<h1 align="center">',
        '  <img src="a.svg"',
        '    alt="The logo">',
        '  «Great <b>tool</b>»',
        '</h1>',
        '',
        '<details><summary>«More»</summary>',
        '<pre>some code</pre>',
        '<p>«Press <kbd>Ctrl</kbd> &amp; wait»',
        '«a moment»</p>',
        '</details>',
      ].join('\n'),
    );
    expect(textsOf(document)).toEqual(['Great tool', 'More', 'Press `Ctrl` & wait a moment']);
  });

  it('survives absurd nesting', () => {
    expect(() => parseMarkdown(['> '.repeat(20_000) + 'text'])).not.toThrow();
  });
});
