import { describe, expect, it } from 'vitest';
import { splitIntoWords } from '../../src/conversion/paragraphs';
import { rewriteComment } from '../../src/conversion/rewrite';
import { protect } from '../../src/protection/protect';
import { parseMarkdown } from '../../src/segmentation/markdownDocument';
import { splitIntoSegments } from '../../src/segmentation/segment';
import { parseDocumentation } from '../../src/ui/documentation';
import { inlineCode, renderSegment } from '../../src/ui/markdown';
import { toProblemBlock } from '../../src/ui/problem';

/**
 * Comments come from repositories that the user may not trust. None of them may freeze the
 * extension host, which is what badly written regular expressions do on repetitive text.
 */
describe('repetitive comments', () => {
  it.each([
    '`',
    '_a',
    'aA',
    'a.',
    '/a',
    ':a',
    '::a',
    '{@code ',
    '[`a`]',
    '<a ',
    '$',
    'a@',
    '-',
    'a(',
    'a(b)',
    'a((b)',
    ' ',
  ])('are processed quickly: "%s"', (seed) => {
    const text = `${seed.repeat(5000 / seed.length)}!`;
    const start = performance.now();
    const segments = splitIntoSegments([{ text, continuation: false }]);
    for (const segment of segments) {
      const parts = protect(segment.text).map((part) => ({
        value: part.type === 'text' ? part.value : part.term.display,
        isCode: part.type === 'term',
      }));
      renderSegment({ segment, parts });
    }
    inlineCode(text);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it.each(['- ', 'a ', '* a ', '値', '値 ', '・', '、', 'は'])(
    'are processed quickly when they are converted: "%s"',
    (seed) => {
      const text = seed.repeat(5000 / seed.length);
      const start = performance.now();
      const lines = [{ text, continuation: false, line: 0, column: 0 }];
      const block = { startLine: 0, startColumn: 0, endLine: 0, endColumn: text.length, lines };
      const segment = { text, source: [{ line: 0, start: 0, end: text.length }] };
      splitIntoSegments(lines);
      const words = splitIntoWords([{ value: text, isCode: false }]);
      rewriteComment(block, [text], [{ segment, words }], { maxWidth: 80, tabSize: 4 });
      expect(performance.now() - start).toBeLessThan(500);
    },
  );

  it.each([
    "'",
    " '",
    ' "',
    '‘',
    '“',
    ': a',
    ': a, ',
    'a, ',
    'a A ',
    '(',
    'a (',
    'a.b',
    '| ',
    '^ ',
  ])('are processed quickly in messages: "%s"', (seed) => {
    const message = `${seed.repeat(5000 / seed.length)}!`;
    const start = performance.now();
    for (const { text } of toProblemBlock({ message, related: [] })?.segments ?? []) {
      protect(text, {}, { names: ['a', 'A'] });
    }
    expect(performance.now() - start).toBeLessThan(500);
  });

  it.each(['`', '*', '_', '[', '[a](', '<a ', '> ', '- ', '|', '&nbsp;', '**a*', '  \n'])(
    'are processed quickly in documentation: "%s"',
    (seed) => {
      const start = performance.now();
      parseDocumentation(`${seed.repeat(20_000 / seed.length)}!`);
      expect(performance.now() - start).toBeLessThan(1000);
    },
  );

  it.each([
    '`',
    '*',
    '_',
    '[',
    '[a](',
    '<a ',
    '<!-- ',
    '<pre>',
    '<b>a',
    '> ',
    '- ',
    '|a',
    '|a\n|-\n',
    '[^a]: a\n',
    ':::a\n',
    '---\n',
    'a  \n',
    '- a\n\n  ',
  ])('are processed quickly in documents: "%s"', (seed) => {
    const document = `${seed.repeat(20_000 / seed.length)}!`;
    for (const text of [document, `<div>${document}`, `---\n${document}`]) {
      const start = performance.now();
      parseMarkdown(text.split('\n'));
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });
});
