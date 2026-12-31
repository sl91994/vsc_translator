import { describe, expect, it } from 'vitest';
import { protect } from '../../src/protection/protect';
import { splitIntoSegments } from '../../src/segmentation/segment';
import { inlineCode, renderSegments } from '../../src/ui/markdown';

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
      renderSegments([{ segment, parts }]);
    }
    inlineCode(text);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
