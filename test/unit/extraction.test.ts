import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { IGrammar } from 'vscode-textmate';
import { CommentIndex } from '../../src/extraction/commentIndex';
import {
  GENERIC_RULES,
  MarkerAnalyzer,
  type CommentRules,
} from '../../src/extraction/markerAnalyzer';
import { TextMateAnalyzer } from '../../src/extraction/textMateAnalyzer';
import type { LineSource } from '../../src/extraction/types';
import { splitIntoSegments } from '../../src/segmentation/segment';
import { testRegistry } from './grammars';

const FIXTURES = new URL('../fixtures/languages/', import.meta.url);
const EXPECTED = 'Acquire the lock before touching the cache. Otherwise writers may race.';

/** Document backed by an array, which tests may edit. */
function sourceOf(lines: string[]): LineSource {
  return {
    get lineCount() {
      return lines.length;
    },
    lineAt: (line) => lines[line] ?? '',
  };
}

/** Creates an index for a language, using its TextMate grammar. */
async function indexFor(language: string, lines: string[]): Promise<CommentIndex> {
  const grammar = await testRegistry.load(language);
  if (!grammar) throw new Error(`no grammar for ${language}`);
  return new CommentIndex(sourceOf(lines), new TextMateAnalyzer(grammar));
}

/** Returns the paragraphs of the comment at a position. */
async function textsAt(index: CommentIndex, line: number, column: number): Promise<string[]> {
  const block = await index.blockAt(line, column);
  return block ? splitIntoSegments(block.lines).map((segment) => segment.text) : [];
}

describe.each(readdirSync(FIXTURES))('TextMate extraction of %s', (file) => {
  const lines = readFileSync(new URL(file, FIXTURES), 'utf8').split('\n');
  const language = file.split('.')[0] ?? '';

  it('returns the whole comment from any of its lines', async () => {
    const index = await indexFor(language, lines);
    for (const word of ['lock', 'writers']) {
      const line = lines.findIndex((text) => text.includes(word));
      expect(await textsAt(index, line, lines[line]?.indexOf(word) ?? 0)).toEqual([EXPECTED]);
    }
  });

  it('ignores strings that look like comments', async () => {
    const index = await indexFor(language, lines);
    const line = lines.findIndex((text) => text.includes('not a comment'));
    expect(await index.blockAt(line, lines[line]?.indexOf('not') ?? 0)).toBeUndefined();
  });
});

describe('CommentIndex', () => {
  it('keeps comments of different kinds or columns apart', async () => {
    const index = await indexFor('typescript', [
      'const a = 1; // First note.',
      '// Second note.',
      '/* Third note. */',
      'foo(); /* Fourth. */ bar(); // Fifth.',
    ]);
    expect(await textsAt(index, 0, 20)).toEqual(['First note.']);
    expect(await textsAt(index, 1, 5)).toEqual(['Second note.']);
    expect(await textsAt(index, 2, 5)).toEqual(['Third note.']);
    expect(await textsAt(index, 3, 12)).toEqual(['Fourth.']);
    expect(await textsAt(index, 3, 33)).toEqual(['Fifth.']);
    expect(await textsAt(index, 3, 2)).toEqual([]);
  });

  it('joins a trailing comment with aligned lines below it', async () => {
    const index = await indexFor('go', [
      'x := 1 // The number of',
      '       // open files.',
      'y := 2',
    ]);
    expect(await textsAt(index, 0, 10)).toEqual(['The number of open files.']);
  });

  it('lists the comments in a range once', async () => {
    const lines = ['/* One', 'two */ f(); /* three */ g(); // four', 'h();', '// five', '// six'];
    const index = await indexFor('typescript', lines);
    const starts = async (first: number, last: number): Promise<string[]> =>
      (await index.blocksIn(first, last)).map(
        ({ startLine, startColumn, endLine }) => `${startLine}:${startColumn}-${endLine}`,
      );
    expect(await starts(0, 4)).toEqual(['0:0-1', '1:12-1', '1:29-1', '3:0-4']);
    // Comments that start above or end below are complete.
    expect(await starts(1, 3)).toEqual(['0:0-1', '1:12-1', '1:29-1', '3:0-4']);
    expect(await starts(2, 2)).toEqual([]);
    expect(await starts(5, 9)).toEqual([]);
  });

  it('analyzes again only from the edited line on', async () => {
    const lines = ['// one', 'a', 'b', '// two'];
    const analyzer = new MarkerAnalyzer(GENERIC_RULES);
    const analyze = vi.spyOn(analyzer, 'analyze');
    const index = new CommentIndex(sourceOf(lines), analyzer);
    await index.blockAt(3, 3);
    expect(analyze).toHaveBeenCalledTimes(4);

    analyze.mockClear();
    lines[2] = '/* open';
    index.invalidateFrom(2);
    expect((await index.blockAt(3, 3))?.startLine).toBe(2);
    expect(analyze).toHaveBeenCalledTimes(2);
  });

  it('stays responsive on large documents', async () => {
    const lines = Array.from({ length: 3_000 }, (_, i) => `const v${i} = f(${i}); // note ${i}`);
    const index = await indexFor('typescript', lines);
    let longestPause = 0;
    let previous = performance.now();
    const timer = setInterval(() => {
      longestPause = Math.max(longestPause, performance.now() - previous);
      previous = performance.now();
    }, 1);
    expect(await textsAt(index, 2_999, 30)).toEqual(['note 2999']);
    clearInterval(timer);
    expect(longestPause).toBeLessThan(200);
  });
});

describe('MarkerAnalyzer', () => {
  const python: CommentRules = { line: ['#'], block: [['"""', '"""']] };
  const c: CommentRules = { line: ['//'], block: [['/*', '*/']] };

  it.each([
    ['a block over several lines', c, ['/* Acquire the', '   lock. */', 'f();'], 1, 5],
    ['a docstring', python, ['    """Acquire the', '    lock.', '    """'], 1, 6],
    ['consecutive line comments', c, ['f(); // Acquire the', '     // lock.'], 0, 10],
  ])('finds %s', async (_name, rules, lines, line, column) => {
    const index = new CommentIndex(sourceOf(lines), new MarkerAnalyzer(rules));
    expect(await textsAt(index, line, column)).toEqual(['Acquire the lock.']);
  });

  it.each([
    ['a string', c, 's = "// text";', 6],
    ['a URL', c, 'open https://example.com', 14],
  ])('ignores markers in %s', async (_name, rules, line, column) => {
    const index = new CommentIndex(sourceOf([line]), new MarkerAnalyzer(rules));
    expect(await index.blockAt(0, column)).toBeUndefined();
  });

  it('only accepts whole lines when guessing', async () => {
    const guess = new MarkerAnalyzer(GENERIC_RULES, true);
    const index = new CommentIndex(sourceOf(['issue #12 is open', '  ; A real comment']), guess);
    expect(await index.blockAt(0, 8)).toBeUndefined();
    expect(await textsAt(index, 1, 8)).toEqual(['A real comment']);
  });
});

describe('slow computers', () => {
  /** Creates an analyzer whose grammar runs out of time for a number of calls. */
  async function setUpSlow(failures: number) {
    const grammar = await testRegistry.load('typescript');
    if (!grammar) throw new Error('no grammar');
    let calls = 0;
    const slow = {
      tokenizeLine: (...[line, stack]: Parameters<IGrammar['tokenizeLine']>) => {
        const isLate = calls++ < failures;
        const result = grammar.tokenizeLine(line, stack);
        return isLate ? { ...result, tokens: [], stoppedEarly: true } : result;
      },
    } as unknown as IGrammar;
    const index = new CommentIndex(sourceOf(['// Wait.']), new TextMateAnalyzer(slow));
    return { index, calls: () => calls };
  }

  it('tries again if a grammar was not ready in time', async () => {
    const { index } = await setUpSlow(3);
    expect((await index.blockAt(0, 4))?.lines[0]?.text.trim()).toBe('Wait.');
  });

  it('gives up on a grammar that is always too slow', async () => {
    const { index, calls } = await setUpSlow(Infinity);
    expect(await index.blockAt(0, 4)).toBeUndefined();
    expect(calls()).toBeLessThan(15);
  });
});
