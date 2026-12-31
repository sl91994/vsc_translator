import {
  INITIAL,
  type IGrammar,
  type IToken,
  type ITokenizeLineResult,
  type StateStack,
} from 'vscode-textmate';
import { measureSpan } from './markers';
import type { CommentSpan, LineAnalyzer, LineResult } from './types';

/** Longer lines are almost always generated code. VS Code uses the same limit. */
const MAX_LINE_LENGTH = 20_000;

/** Upper bound for one line, so that a badly behaved grammar cannot freeze the host. */
const LINE_TIME_LIMIT_MS = 200;

/**
 * How often lines of a document may be analyzed again after they ran out of time. Mostly happens
 * to the first line, since a grammar compiles its patterns when it needs them. That work is
 * kept, so the next attempt gets further. Without it, a slow computer would miss comments.
 */
const MAX_RETRIES = 10;

/** Tells whether a token is part of a comment or a docstring. */
function isComment(token: IToken): boolean {
  return token.scopes.some(
    (scope) =>
      (/^comment(?:\.|$)/.test(scope) &&
        // Code disabled by `#if 0` is tagged as a comment but holds no prose.
        !scope.startsWith('comment.block.preprocessor')) ||
      /^string\..*\bdocstring\b/.test(scope),
  );
}

/** Tells whether a token is a marker such as `//` or `"""`, given that it is in a comment. */
function isMarker(token: IToken): boolean {
  return token.scopes.some((scope) => /^punctuation\.definition\.(?:comment|string)/.test(scope));
}

/** Parser state between two lines. */
interface State {
  readonly stack: StateStack;
  /** Whether the next line starts inside a comment. */
  readonly inComment: boolean;
}

/** Finds comments with the same grammars that VS Code uses for syntax highlighting. */
export class TextMateAnalyzer implements LineAnalyzer<State> {
  readonly initialState: State = { stack: INITIAL, inComment: false };

  private retriesLeft = MAX_RETRIES;

  constructor(private readonly grammar: IGrammar) {}

  analyze(line: string, state: State): LineResult<State> {
    if (line.length > MAX_LINE_LENGTH) return { spans: [], state, continues: false };

    const { tokens, ruleStack } = this.tokenize(line, state.stack);
    const last = tokens.at(-1);
    const continues = last !== undefined && isComment(last) && this.startsInComment(ruleStack);
    return {
      spans: collectSpans(line, tokens, state.inComment, continues),
      state: { stack: ruleStack, inComment: continues },
      continues,
    };
  }

  /** Tells whether a line starting in this state is inside a comment. */
  private startsInComment(stack: StateStack): boolean {
    // An empty line has no content of its own, so its scopes come from the state alone.
    const first = this.tokenize('', stack).tokens[0];
    return first !== undefined && isComment(first);
  }

  /** Splits a line into tokens, and tries again if the time was not enough. */
  private tokenize(line: string, stack: StateStack): ITokenizeLineResult {
    let result = this.grammar.tokenizeLine(line, stack, LINE_TIME_LIMIT_MS);
    while (result.stoppedEarly && this.retriesLeft > 0) {
      this.retriesLeft--;
      result = this.grammar.tokenizeLine(line, stack, LINE_TIME_LIMIT_MS);
    }
    return result;
  }
}

/** Merges adjacent comment tokens into spans. */
function collectSpans(
  line: string,
  tokens: readonly IToken[],
  inComment: boolean,
  continues: boolean,
): CommentSpan[] {
  const groups: IToken[][] = [];
  let previousIsComment = false;
  for (const token of tokens) {
    const current = isComment(token);
    if (current && previousIsComment) groups.at(-1)?.push(token);
    else if (current) groups.push([token]);
    previousIsComment = current;
  }

  return groups.map((group, index) => {
    const continuation = group[0]?.startIndex === 0 && inComment;
    // Some grammars tag the indentation in front of a comment as part of it.
    const tokens = continuation ? group : group.slice(firstVisible(line, group));
    const start = tokens[0]?.startIndex ?? 0;
    // Grammars see a trailing newline, which can push the end past the line.
    const end = Math.min(tokens.at(-1)?.endIndex ?? start, line.length);

    const body = tokens.findIndex((token) => !isMarker(token));
    const markerEnd = continuation || body === 0 ? undefined : tokens[body - 1]?.endIndex;
    const closer = tokens.at(-1);
    const hasCloser = closer !== undefined && isMarker(closer) && (continuation || body > 0);
    return measureSpan(line, {
      start,
      end,
      markerEnd: markerEnd ?? (body === -1 ? end : undefined),
      closerStart: hasCloser ? closer.startIndex : undefined,
      continuation,
      continues: continues && index === groups.length - 1,
    });
  });
}

/** Returns the index of the first token that is not only whitespace. */
function firstVisible(line: string, tokens: readonly IToken[]): number {
  const index = tokens.findIndex(
    ({ startIndex, endIndex }) => line.slice(startIndex, endIndex).trim() !== '',
  );
  return Math.max(0, index);
}
