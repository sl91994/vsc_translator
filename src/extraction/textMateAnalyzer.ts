import { INITIAL, type IGrammar, type IToken, type StateStack } from 'vscode-textmate';
import { measureSpan } from './markers';
import type { CommentSpan, LineAnalyzer, LineResult } from './types';

/** Longer lines are almost always generated code. VS Code uses the same limit. */
const MAX_LINE_LENGTH = 20_000;

/** Upper bound for one line, so that a badly behaved grammar cannot freeze the host. */
const LINE_TIME_LIMIT_MS = 200;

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

  constructor(private readonly grammar: IGrammar) {}

  analyze(line: string, state: State): LineResult<State> {
    if (line.length > MAX_LINE_LENGTH) return { spans: [], state, continues: false };

    const { tokens, ruleStack } = this.grammar.tokenizeLine(line, state.stack, LINE_TIME_LIMIT_MS);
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
    const first = this.grammar.tokenizeLine('', stack, LINE_TIME_LIMIT_MS).tokens[0];
    return first !== undefined && isComment(first);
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
