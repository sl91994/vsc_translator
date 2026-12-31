import * as vscode from 'vscode';
import { collectGrammars, loadCommentRules } from '../config/languageAssets';
import { describeError } from '../config/session';
import { CommentIndex } from '../extraction/commentIndex';
import { GrammarRegistry } from '../extraction/grammarRegistry';
import { GENERIC_RULES, MarkerAnalyzer } from '../extraction/markerAnalyzer';
import { TextMateAnalyzer } from '../extraction/textMateAnalyzer';
import type { CommentBlock, LineAnalyzer, LineSource } from '../extraction/types';

/** Finds comments in open documents of any language. */
export class CommentFinder implements vscode.Disposable {
  private registry: GrammarRegistry;
  /** Indexes by document. They are dropped when the document is closed. */
  private indexes = new WeakMap<vscode.TextDocument, Promise<CommentIndex>>();
  /** Indexes that exist already and must be told about edits. */
  private loaded = new WeakMap<vscode.TextDocument, CommentIndex>();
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

  /** Returns the comment at a position. */
  async blockAt(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<CommentBlock | undefined> {
    return (await this.indexOf(document)).blockAt(position.line, position.character);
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
