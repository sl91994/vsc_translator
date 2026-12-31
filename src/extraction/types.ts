/** Part of one line that belongs to a comment. Offsets are UTF-16 columns. */
export interface CommentSpan {
  /** Where the comment starts, including its marker such as `//`. */
  readonly start: number;
  readonly end: number;
  /** Where the text without markers starts and ends. */
  readonly contentStart: number;
  readonly contentEnd: number;
  /** Opening marker such as `//`, or an empty string when continuing from the previous line. */
  readonly marker: string;
}

/** Outcome of analyzing one line. */
export interface LineResult<State> {
  readonly spans: readonly CommentSpan[];
  /** State to pass in when analyzing the next line. */
  readonly state: State;
  /** Whether the last comment is still open at the end of the line. */
  readonly continues: boolean;
}

/** Finds comments line by line. Implementations must be pure so that results can be cached. */
export interface LineAnalyzer<State> {
  readonly initialState: State;
  analyze(line: string, state: State): LineResult<State>;
}

/** Read access to a document. Lines are read again after every edit. */
export interface LineSource {
  readonly lineCount: number;
  lineAt(line: number): string;
}

/** One line of a comment with its markers removed. */
export interface CommentLine {
  readonly text: string;
  /** True when the comment was opened on an earlier line, as inside a block comment. */
  readonly continuation: boolean;
  /** True when the line must not be joined with the one before, as after a forced line break. */
  readonly separate?: boolean;
}

/** A comment that reads as one unit, possibly made of several consecutive line comments. */
export interface CommentBlock {
  readonly startLine: number;
  readonly startColumn: number;
  readonly endLine: number;
  readonly endColumn: number;
  readonly lines: readonly BlockLine[];
}

/** One line of a comment together with its place in the document. */
export interface BlockLine extends CommentLine {
  readonly line: number;
  /** Column at which the text without markers starts. */
  readonly column: number;
}
