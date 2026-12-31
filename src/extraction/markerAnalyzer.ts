import { measureSpan } from './markers';
import type { CommentSpan, LineAnalyzer, LineResult } from './types';

/** Comment syntax of a language. */
export interface CommentRules {
  readonly line: readonly string[];
  readonly block: readonly (readonly [open: string, close: string])[];
}

/** Markers shared by many languages, used when nothing is known about the language. */
export const GENERIC_RULES: CommentRules = {
  line: ['//', '#', '--', ';', '%'],
  block: [
    ['/*', '*/'],
    ['<!--', '-->'],
    ['{-', '-}'],
    ['(*', '*)'],
  ],
};

/** Closing marker of the block comment that is open, or undefined outside of comments. */
type State = string | undefined;

/** Finds comments by searching for markers. Less precise than a grammar, but needs none. */
export class MarkerAnalyzer implements LineAnalyzer<State> {
  readonly initialState = undefined;

  /**
   * @param wholeLineOnly Ignore markers that follow code. Use this when the rules are a guess.
   */
  constructor(
    private readonly rules: CommentRules,
    private readonly wholeLineOnly = false,
  ) {}

  analyze(line: string, state: State): LineResult<State> {
    const spans: CommentSpan[] = [];
    let position = 0;

    if (state !== undefined) {
      const close = line.indexOf(state);
      const end = close === -1 ? line.length : close + state.length;
      const continues = close === -1;
      const closerStart = continues ? undefined : close;
      spans.push(measureSpan(line, { start: 0, end, closerStart, continuation: true, continues }));
      if (continues) return { spans, state, continues };
      position = end;
    }

    while (position < line.length) {
      const block = this.rules.block.find(([open]) => line.startsWith(open, position));
      if (block && this.canStartAt(line, position)) {
        const [open, close] = block;
        const markerEnd = position + open.length;
        const closerStart = line.indexOf(close, markerEnd);
        const continues = closerStart === -1;
        const end = continues ? line.length : closerStart + close.length;
        spans.push(
          measureSpan(line, {
            start: position,
            end,
            markerEnd,
            closerStart: continues ? undefined : closerStart,
            continuation: false,
            continues,
          }),
        );
        if (continues) return { spans, state: close, continues };
        position = end;
        continue;
      }

      const marker = this.rules.line.find((candidate) => line.startsWith(candidate, position));
      if (marker !== undefined && this.canStartAt(line, position)) {
        const end = line.length;
        const markerEnd = position + marker.length;
        spans.push(
          measureSpan(line, {
            start: position,
            end,
            markerEnd,
            closerStart: end,
            continuation: false,
            continues: false,
          }),
        );
        break;
      }
      position = skipString(line, position) ?? position + 1;
    }
    return { spans, state: undefined, continues: false };
  }

  /** Rejects markers in the middle of a word, such as the `//` of a URL. */
  private canStartAt(line: string, position: number): boolean {
    const before = line.slice(0, position);
    return this.wholeLineOnly ? before.trim() === '' : /(?:^|[\s;,{}()[\]])$/.test(before);
  }
}

/** Returns the position after the string literal that starts here, if there is one. */
function skipString(line: string, position: number): number | undefined {
  const quote = line.charAt(position);
  if (!`"'\``.includes(quote)) return undefined;
  for (let index = position + 1; index < line.length; index++) {
    if (line.charAt(index) === '\\') index++;
    else if (line.charAt(index) === quote) return index + 1;
  }
  // An unpaired quote is more likely an apostrophe than a string.
  return undefined;
}
