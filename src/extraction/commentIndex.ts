import { setImmediate } from 'node:timers/promises';
import type {
  BlockLine,
  CommentBlock,
  CommentSpan,
  LineAnalyzer,
  LineResult,
  LineSource,
} from './types';

/** Longest comment that is assembled. Larger ones are cut, never skipped. */
const MAX_BLOCK_LINES = 1_000;

/** How long to analyze before letting other work of the extension host run. */
const SLICE_MS = 10;

/** Finds the comments of one document, keeping the results of lines that did not change. */
export class CommentIndex<State = unknown> {
  /**
   * @param results Results of the first lines, if they are known. Everything after the end has
   *   not been analyzed yet.
   */
  constructor(
    private readonly source: LineSource,
    private readonly analyzer: LineAnalyzer<State>,
    private readonly results: LineResult<State>[] = [],
  ) {}

  /**
   * Returns the index of a changed copy of the document.
   *
   * @param firstLine The first line that differs. Results of the lines above are reused.
   */
  copyFor(source: LineSource, firstLine: number): CommentIndex<State> {
    return new CommentIndex(source, this.analyzer, this.results.slice(0, firstLine));
  }

  /** Forgets the results from an edited line on, since its state affects all later lines. */
  invalidateFrom(line: number): void {
    this.results.length = Math.min(this.results.length, line);
  }

  /** Returns the comment at a position, including directly adjacent lines that belong to it. */
  async blockAt(line: number, column: number): Promise<CommentBlock | undefined> {
    await this.analyzeUpTo(line);
    const spans = this.results[line]?.spans ?? [];
    const index = spans.findIndex((span) => span.start <= column && column <= span.end);
    const hit = spans[index];
    if (!hit) return undefined;

    let startLine = line;
    let first = hit;
    if (index === 0) {
      while (line - startLine < MAX_BLOCK_LINES && this.isLinked(startLine - 1, startLine)) {
        startLine--;
        first = this.results[startLine]?.spans.at(-1) ?? first;
        // A line with several comments can only be linked through its last one.
        if ((this.results[startLine]?.spans.length ?? 0) > 1) break;
      }
    }

    let endLine = line;
    let last = hit;
    if (index === spans.length - 1) {
      while (endLine - startLine < MAX_BLOCK_LINES) {
        await this.analyzeUpTo(endLine + 1);
        if (!this.isLinked(endLine, endLine + 1)) break;
        endLine++;
        last = this.results[endLine]?.spans[0] ?? last;
        if ((this.results[endLine]?.spans.length ?? 0) > 1) break;
      }
    }

    const lines: BlockLine[] = [];
    for (let current = startLine; current <= endLine; current++) {
      const span =
        current === line
          ? hit
          : current < line
            ? this.results[current]?.spans.at(-1)
            : this.results[current]?.spans[0];
      if (!span) continue;
      lines.push({
        text: this.source.lineAt(current).slice(span.contentStart, span.contentEnd),
        continuation: span.marker === '',
        line: current,
        column: span.contentStart,
      });
    }
    return { startLine, startColumn: first.start, endLine, endColumn: last.end, lines };
  }

  /** Returns all comments that touch a range of lines, from top to bottom. */
  async blocksIn(firstLine: number, lastLine: number): Promise<CommentBlock[]> {
    await this.analyzeUpTo(lastLine);
    const blocks: CommentBlock[] = [];
    for (let line = firstLine; line <= lastLine; line++) {
      for (const { start } of this.results[line]?.spans ?? []) {
        const last = blocks.at(-1);
        const isKnown =
          last &&
          (line < last.endLine || (line === last.endLine && start < last.endColumn)) &&
          (line > last.startLine || start >= last.startColumn);
        const block = isKnown ? undefined : await this.blockAt(line, start);
        if (block) blocks.push(block);
      }
    }
    return blocks;
  }

  /** Analyzes lines up to and including the given one, pausing regularly. */
  private async analyzeUpTo(line: number): Promise<void> {
    let sliceEnd = Date.now() + SLICE_MS;
    // Edits may shorten the results while this is paused, so always continue from the end.
    while (this.results.length <= line && this.results.length < this.source.lineCount) {
      const state = this.results.at(-1)?.state ?? this.analyzer.initialState;
      this.results.push(this.analyzer.analyze(this.source.lineAt(this.results.length), state));
      if (Date.now() >= sliceEnd) {
        await setImmediate();
        sliceEnd = Date.now() + SLICE_MS;
      }
    }
  }

  /** Tells whether the comment at the end of one line goes on in the next line. */
  private isLinked(upper: number, lower: number): boolean {
    const upperResult = this.results[upper];
    const above = upperResult?.spans.at(-1);
    const below = this.results[lower]?.spans[0];
    if (!upperResult || !above || !below) return false;
    if (upperResult.continues) return true;
    return (
      above.marker !== '' &&
      above.marker === below.marker &&
      above.start === below.start &&
      this.endsLine(upper, above) &&
      this.endsLine(lower, below) &&
      this.source.lineAt(lower).slice(0, below.start).trim() === ''
    );
  }

  /** Tells whether no code follows a comment. */
  private endsLine(line: number, span: CommentSpan): boolean {
    return this.source.lineAt(line).slice(span.end).trim() === '';
  }
}
