import { describe, expect, it } from 'vitest';
import { protect } from '../../src/protection/protect';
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
});
