import * as vscode from 'vscode';
import { collectGrammars, loadCommentRules } from '../config/languageAssets';
import { describeError } from '../config/session';
import { CommentIndex } from '../extraction/commentIndex';
import { GrammarRegistry } from '../extraction/grammarRegistry';
import { GENERIC_RULES, MarkerAnalyzer } from '../extraction/markerAnalyzer';
import { TextMateAnalyzer } from '../extraction/textMateAnalyzer';
import type { CommentBlock, LineAnalyzer, LineSource } from '../extraction/types';
import { parseMarkdown } from '../segmentation/markdownDocument';
import { splitIntoSegments, type Passage } from '../segmentation/segment';
import { enclosingLines } from './pinnedLines';

/**
 * Names of Markdown files. Needed besides the language, since some have a language of their own,
 * such as the instructions for AI agents.
 */
const MARKDOWN_FILE = /\.(?:md|markdown)$/i;

/** Texts of a Markdown document in one of its versions. */
interface ParsedMarkdown {
  readonly version: number;
  readonly passages: readonly Passage[];
}

/** Finds comments in open documents of any language, and the text of Markdown documents. */
export class CommentFinder implements vscode.Disposable {
  private registry: GrammarRegistry;
  /** Indexes by document. They are dropped when the document is closed. */
  private indexes = new WeakMap<vscode.TextDocument, Promise<CommentIndex>>();
  /** Indexes that exist already and must be told about edits. */
  private loaded = new WeakMap<vscode.TextDocument, CommentIndex>();
  private readonly markdown = new WeakMap<vscode.TextDocument, ParsedMarkdown>();
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly wasmPath: string,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.registry = new GrammarRegistry(collectGrammars(), wasmPath);
    this.subscriptions = [
      vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        const firstLine = Math.min(...contentChanges.map((change) => change.range.start.line));
        this.loaded.get(document)?.invalidateFrom(firstLine);
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        // Also happens when the language of a document changes.
        this.indexes.delete(document);
        this.loaded.delete(document);
      }),
      vscode.extensions.onDidChange(() => {
        this.reset();
      }),
    ];
  }

  /** Returns the comment or the paragraph of a Markdown document at a position. */
  async passageAt(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<Passage | undefined> {
    const prose = this.proseOf(document).find(({ block }) => rangeOf(block).contains(position));
    if (prose) return prose;
    const index = await this.indexOf(document);
    const block = await index.blockAt(position.line, position.character);
    return block && { block, segments: splitIntoSegments(block.lines) };
  }

  /** Returns everything to read that touches a range of lines. */
  async passagesIn(
    document: vscode.TextDocument,
    firstLine: number,
    lastLine: number,
  ): Promise<Passage[]> {
    const prose = this.proseOf(document).filter(
      ({ block }) => block.startLine <= lastLine && firstLine <= block.endLine,
    );
    // Without a grammar, a heading of Markdown looks like a comment.
    const comments = (await this.blocksIn(document, firstLine, lastLine)).filter(
      (comment) => !prose.some(({ block }) => rangeOf(block).intersection(rangeOf(comment))),
    );
    return [
      ...prose,
      ...comments.map((block) => ({ block, segments: splitIntoSegments(block.lines) })),
    ];
  }

  /**
   * Returns what the editor may keep at the top although it is above the given line: headings of
   * the current section, and comments behind the beginning of a block of code.
   */
  async passagesAbove(document: vscode.TextDocument, line: number): Promise<Passage[]> {
    const headings: Passage[] = [];
    for (const passage of this.proseOf(document)) {
      const { block, level } = passage;
      if (block.startLine >= line) break;
      if (level === undefined) continue;
      while ((headings.at(-1)?.level ?? 0) >= level) headings.pop();
      headings.push(passage);
    }
    const lines = { count: document.lineCount, textOf: (index: number) => textOf(document, index) };
    const comments = await Promise.all(
      enclosingLines(lines, line).map(async (enclosing) =>
        (await this.passagesIn(document, enclosing, enclosing)).filter((passage) =>
          isBehindCode(document, passage),
        ),
      ),
    );
    return [...headings, ...comments.flat()];
  }

  /** Returns all comments that touch a range of lines. */
  async blocksIn(
    document: vscode.TextDocument,
    firstLine: number,
    lastLine: number,
  ): Promise<CommentBlock[]> {
    return (await this.indexOf(document)).blocksIn(firstLine, lastLine);
  }

  /**
   * Returns a comment as it would be after replacing it, without changing the document. Returns
   * undefined if the new text would end the comment too early, or let it run into the code.
   *
   * @param range Where the comment is now.
   */
  async preview(
    document: vscode.TextDocument,
    range: vscode.Range,
    replacement: string,
  ): Promise<CommentBlock | undefined> {
    const { start, end } = range;
    const after = document.lineAt(end.line).text.slice(end.character);
    const lines = (
      document.lineAt(start.line).text.slice(0, start.character) +
      replacement +
      after
    ).split('\n');
    const added = lines.length - (end.line - start.line + 1);
    const source: LineSource = {
      get lineCount() {
        return document.lineCount + added;
      },
      lineAt: (line) => {
        if (line < start.line) return document.lineAt(line).text;
        return lines[line - start.line] ?? document.lineAt(line - added).text;
      },
    };
    const index = (await this.indexOf(document)).copyFor(source, start.line);
    const block = await index.blockAt(start.line, start.character);
    const isIntact =
      block?.startLine === start.line &&
      block.startColumn === start.character &&
      block.endLine === start.line + lines.length - 1 &&
      block.endColumn === (lines.at(-1)?.length ?? 0) - after.length;
    return isIntact ? block : undefined;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
  }

  /** Returns the text of a Markdown document, and nothing for other documents. */
  private proseOf(document: vscode.TextDocument): readonly Passage[] {
    if (document.languageId !== 'markdown' && !MARKDOWN_FILE.test(document.uri.path)) return [];
    const { version } = document;
    let parsed = this.markdown.get(document);
    if (parsed?.version !== version) {
      const lines = Array.from({ length: document.lineCount }, (_, line) => document.lineAt(line));
      parsed = { version, passages: parseMarkdown(lines.map(({ text }) => text)) };
      this.markdown.set(document, parsed);
    }
    return parsed.passages;
  }

  /** Starts over with the grammars that are installed now. */
  private reset(): void {
    this.registry = new GrammarRegistry(collectGrammars(), this.wasmPath);
    this.indexes = new WeakMap();
    this.loaded = new WeakMap();
  }

  /** Returns the index of a document, which is created on first use. */
  private indexOf(document: vscode.TextDocument): Promise<CommentIndex> {
    let index = this.indexes.get(document);
    if (!index) {
      index = this.createIndex(document);
      this.indexes.set(document, index);
    }
    return index;
  }

  /** Creates the index of a document with the best analyzer for its language. */
  private async createIndex(document: vscode.TextDocument): Promise<CommentIndex> {
    const analyzer = await this.chooseAnalyzer(document.languageId);
    const source: LineSource = {
      get lineCount() {
        return document.lineCount;
      },
      lineAt: (line) => document.lineAt(line).text,
    };
    const index = new CommentIndex(source, analyzer);
    this.loaded.set(document, index);
    return index;
  }

  /** Prefers a grammar, then the configured markers, and finally common markers. */
  private async chooseAnalyzer(languageId: string): Promise<LineAnalyzer<unknown>> {
    try {
      const grammar = await this.registry.load(languageId);
      if (grammar) return new TextMateAnalyzer(grammar);
    } catch (error) {
      this.log.warn(`Grammar of ${languageId} could not be loaded: ${describeError(error)}`);
    }
    try {
      const rules = await loadCommentRules(languageId);
      if (rules) return new MarkerAnalyzer(rules);
    } catch (error) {
      this.log.warn(`Markers of ${languageId} could not be loaded: ${describeError(error)}`);
    }
    return new MarkerAnalyzer(GENERIC_RULES, true);
  }
}

/** Returns the range of a comment or paragraph. */
export function rangeOf(block: CommentBlock): vscode.Range {
  return new vscode.Range(block.startLine, block.startColumn, block.endLine, block.endColumn);
}

/** Returns a line of a document, or an empty text behind the end. */
export function textOf(document: vscode.TextDocument, line: number): string {
  return line < document.lineCount ? document.lineAt(line).text : '';
}

/** Tells whether a comment follows code on the same line. */
export function isBehindCode(document: vscode.TextDocument, { block, isProse }: Passage): boolean {
  const before = textOf(document, block.startLine).slice(0, block.startColumn);
  return !isProse && before.trim() !== '';
}
