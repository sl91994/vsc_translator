import * as vscode from 'vscode';
import type { TranslationCache } from '../cache/translationCache';
import type { Session } from '../config/session';
import { isExcluded, readDocumentSettings, readLineWidth } from '../config/settings';
import {
  reverseGlossary,
  selectParagraphs,
  splitIntoWords,
  type Paragraph,
} from '../conversion/paragraphs';
import { rewriteComment, type DiffLine, type RewrittenComment } from '../conversion/rewrite';
import type { CommentBlock } from '../extraction/types';
import { splitIntoSegments, type Segment } from '../segmentation/segment';
import { Translator } from '../translation/translator';
import type { CommentFinder } from './commentFinder';
import { COMMANDS } from './commandIds';
import { MAX_CHARACTERS, toBlocks } from './documentation';
import { linkToSetup, renderBlocks, type HoverWriter } from './hoverContent';
import { codeBlock, escapeMarkdown, inlineCode } from './markdown';

/** Identifies the widgets of this extension among those of others. */
const CONTROLLER_ID = 'vscTranslator';

/** Tells the keyboard shortcuts whether the cursor is in a comment with a suggestion. */
const CONTEXT_KEY = 'vscTranslator.suggestion';

/** Commands that the links in a widget may run. */
const LINKED_COMMANDS = [COMMANDS.accept, COMMANDS.acceptAll, COMMANDS.discard, COMMANDS.setup];

/** English version of a comment, which waits for the decision of the user. */
interface Suggestion {
  readonly id: number;
  readonly document: vscode.TextDocument;
  /** Where the comment starts at the moment. Follows edits in front of it. */
  offset: number;
  readonly original: string;
  /** Text to put in place of the original. Missing until it is known to be safe. */
  replacement?: string;
  readonly thread: vscode.CommentThread;
  /** Whether other comments were converted at the same time. */
  readonly hasSiblings: boolean;
  /** Stops the translation when the user is no longer interested. */
  readonly cancellation: AbortController;
}

/** What a widget shows. */
interface Content {
  readonly diff?: readonly DiffLine[] | undefined;
  /** Names of the original that the English text lacks. */
  readonly missing?: readonly string[];
  /** The English text in the language of the user again, as Markdown. */
  readonly meaning?: string | undefined;
  /** What is going on at the moment. */
  readonly progress?: string | undefined;
  readonly problem?: string | undefined;
  /** Reason why a translation failed. */
  readonly error?: unknown;
}

/**
 * Converts comments into English. Shows the outcome below the comment, and changes the document
 * only when the user accepts it.
 */
export class Converter implements vscode.Disposable {
  /** Only exists while there are suggestions, so that no trace of it is visible otherwise. */
  private controller: vscode.CommentController | undefined;
  private readonly suggestions = new Map<number, Suggestion>();
  private lastId = 0;
  /** State that the keyboard shortcuts were told last. */
  private context: string | undefined;
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly session: Session,
    private readonly cache: TranslationCache,
    private readonly finder: CommentFinder,
    private readonly writer: HoverWriter,
  ) {
    this.subscriptions = [
      vscode.workspace.onDidChangeTextDocument((event) => {
        this.followEdits(event);
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        for (const suggestion of this.suggestionsIn(document)) this.close(suggestion);
      }),
      vscode.window.onDidChangeTextEditorSelection(() => {
        this.updateContext();
      }),
      vscode.window.onDidChangeActiveTextEditor(() => {
        this.updateContext();
      }),
    ];
  }

  /** The widgets that are visible at the moment, for tests. */
  get threads(): readonly vscode.CommentThread[] {
    return [...this.suggestions.values()].map(({ thread }) => thread);
  }

  /** Suggests English versions of the comments at the cursor or in the selection. */
  async convert(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const { document } = editor;
    const { enabled, targetLanguage, glossary } = readDocumentSettings(document);
    const { scheduler } = this.session;
    if (!enabled) return inform(vscode.l10n.t('Translation is paused.'));
    if (isExcluded(document)) {
      return inform(vscode.l10n.t('This file is excluded from translation.'));
    }
    if (!scheduler) return offerSetup();

    const { version } = document;
    const translator = new Translator(scheduler, this.cache, 'en', reverseGlossary(glossary), {
      ownLanguage: targetLanguage,
    });
    const blocks = await this.commentsAt(editor);
    // Positions no longer fit if the user kept typing.
    if (document.version !== version) return this.convert();
    const comments = blocks
      .map((block) => ({
        block,
        paragraphs: selectParagraphs(block, (text) => translator.isTranslatable(text)),
      }))
      .filter(({ paragraphs }) => paragraphs.length > 0);
    if (comments.length === 0) {
      return inform(vscode.l10n.t('There is no comment here that can be converted into English.'));
    }

    let characters = 0;
    const accepted = comments.filter(({ paragraphs }) => {
      characters += paragraphs.reduce((sum, { text }) => sum + text.length, 0);
      return characters <= MAX_CHARACTERS;
    });
    if (accepted.length < comments.length) {
      inform(
        vscode.l10n.t(
          'Only {0} characters can be converted at once. Please repeat this for the remaining comments.',
          MAX_CHARACTERS.toLocaleString(),
        ),
      );
    }
    const back =
      targetLanguage === 'en'
        ? undefined
        : new Translator(scheduler, this.cache, targetLanguage, glossary);
    const work = accepted.map(({ block, paragraphs }) => {
      const suggestion = this.open(document, block, accepted.length > 1);
      return this.fill(suggestion, block, paragraphs, translator, back);
    });
    const hasChanges = await Promise.all(work);
    if (!hasChanges.some(Boolean)) {
      inform(vscode.l10n.t('There is no comment here that can be converted into English.'));
    }
  }

  /**
   * Replaces a comment with its suggestion.
   *
   * @param target Id or widget of the suggestion. By default, the one at the cursor.
   */
  async accept(target?: unknown): Promise<void> {
    const suggestion = this.find(target);
    if (suggestion) await this.apply([suggestion]);
  }

  /** Replaces all comments of a document that have a suggestion. */
  async acceptAll(target?: unknown): Promise<void> {
    const suggestion = this.find(target);
    if (suggestion) await this.apply(this.suggestionsIn(suggestion.document));
  }

  /** Removes a suggestion and leaves the comment as it is. */
  discard(target?: unknown): void {
    const suggestion = this.find(target);
    if (suggestion) this.close(suggestion);
  }

  dispose(): void {
    for (const suggestion of [...this.suggestions.values()]) this.close(suggestion);
    for (const subscription of this.subscriptions) subscription.dispose();
  }

  /** Returns the comments that a selection covers, or the one at or behind the cursor. */
  private async commentsAt({ document, selections }: vscode.TextEditor): Promise<CommentBlock[]> {
    const found = new Map<string, CommentBlock>();
    for (const selection of selections) {
      const { start, end } = selection;
      const blocks = await this.finder.blocksIn(document, start.line, end.line);
      const chosen = selection.isEmpty
        ? (blocks.find((block) => rangeOf(block).contains(start)) ?? blocks[0])
        : undefined;
      for (const block of blocks) {
        const range = rangeOf(block);
        const isCovered = range.start.isBefore(end) && start.isBefore(range.end);
        if (selection.isEmpty ? block === chosen : isCovered) {
          found.set(`${block.startLine}:${block.startColumn}`, block);
        }
      }
    }
    return [...found.values()];
  }

  /** Opens an empty widget below a comment. */
  private open(
    document: vscode.TextDocument,
    block: CommentBlock,
    hasSiblings: boolean,
  ): Suggestion {
    const range = rangeOf(block);
    const offset = document.offsetAt(range.start);
    for (const suggestion of this.suggestionsIn(document)) {
      if (suggestion.offset === offset) this.close(suggestion);
    }
    this.controller ??= vscode.comments.createCommentController(CONTROLLER_ID, 'VSC Translator');
    const thread = this.controller.createCommentThread(document.uri, range, []);
    thread.label = vscode.l10n.t('Conversion into English');
    thread.canReply = false;
    // Keeps VS Code from opening the list of all comments, see package.json.
    thread.state = vscode.CommentThreadState.Resolved;
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    const suggestion: Suggestion = {
      id: ++this.lastId,
      document,
      offset,
      original: document.getText(range),
      thread,
      hasSiblings,
      cancellation: new AbortController(),
    };
    this.suggestions.set(suggestion.id, suggestion);
    return suggestion;
  }

  /**
   * Translates a comment, and fills its widget step by step. Returns false if the comment turned
   * out to be in English already.
   */
  private async fill(
    suggestion: Suggestion,
    block: CommentBlock,
    paragraphs: readonly Paragraph[],
    translator: Translator,
    back: Translator | undefined,
  ): Promise<boolean> {
    const { document, cancellation } = suggestion;
    const { signal } = cancellation;
    const lines = Array.from(
      { length: block.endLine - block.startLine + 1 },
      (_, index) => document.lineAt(block.startLine + index).text,
    );
    this.show(suggestion, { progress: vscode.l10n.t('Translating into English…') });
    let content: Content = {};
    try {
      const translations = await Promise.all(
        paragraphs.map(({ text }) => translator.translate(text, signal)),
      );
      const converted = paragraphs.flatMap(({ segment }, index) => {
        const translation = translations[index];
        return translation ? [{ segment, words: splitIntoWords(translation.parts) }] : [];
      });
      if (converted.length === 0) {
        this.close(suggestion);
        return false;
      }
      const rewritten = rewriteComment(block, lines, converted, readLineWidth(document));
      const changed = rewritten && (await this.check(suggestion, rewritten));
      content = {
        diff: rewritten?.diff,
        missing: translations.flatMap((translation) => translation?.missing ?? []),
      };
      if (!changed) {
        const problem = vscode.l10n.t(
          'This text does not fit into the comment without affecting what is around it.',
        );
        this.show(suggestion, { ...content, problem });
        return true;
      }
      if (!back) {
        this.show(suggestion, content);
        return true;
      }
      this.show(suggestion, { ...content, progress: vscode.l10n.t('Translating back…') });

      // Exactly what the hover will show afterwards, which is then in the cache already.
      const results = await this.writer.translate(toBlocks(changed), back, signal);
      const failure = results
        .flatMap(({ outcomes }) => outcomes)
        .find(({ error }) => error !== undefined);
      this.show(suggestion, {
        ...content,
        ...(failure ? { error: failure.error } : { meaning: renderBlocks(results) }),
      });
    } catch (error) {
      this.show(suggestion, { ...content, error });
    }
    return true;
  }

  /**
   * Checks that a comment stays a comment, and prepares its replacement in that case. Returns
   * the paragraphs that changed.
   */
  private async check(
    suggestion: Suggestion,
    rewritten: RewrittenComment,
  ): Promise<Segment[] | undefined> {
    const { diff, text } = rewritten;
    const { document, cancellation } = suggestion;
    const { version } = document;
    const preview = await this.finder.preview(document, rangeAt(suggestion), text);
    // The outcome means nothing if the user edited another part of the document meanwhile.
    if (document.version !== version && !cancellation.signal.aborted) {
      return this.check(suggestion, rewritten);
    }
    if (!preview) return undefined;
    suggestion.replacement = text;
    const kinds = diff.filter(({ kind }) => kind !== 'removed').map(({ kind }) => kind);
    return splitIntoSegments(preview.lines).filter(({ source = [] }) =>
      source.some(({ line }) => {
        const place = preview.lines[line];
        return place && kinds[place.line - preview.startLine] === 'added';
      }),
    );
  }

  /** Changes documents. This is the only place that does so, and only the user gets here. */
  private async apply(suggestions: readonly Suggestion[]): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    const ready = suggestions.filter(({ replacement }) => replacement !== undefined);
    for (const suggestion of ready) {
      const { document, original, replacement = '' } = suggestion;
      const range = rangeAt(suggestion);
      if (document.getText(range) !== original) {
        this.close(suggestion);
        return inform(
          vscode.l10n.t('The comment has changed in the meantime. Please convert it again.'),
        );
      }
      const lineBreak = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      edit.replace(document.uri, range, replacement.replaceAll('\n', lineBreak));
    }
    if (ready.length === 0) return;
    if (await vscode.workspace.applyEdit(edit)) {
      for (const suggestion of ready) this.close(suggestion);
    } else {
      void vscode.window.showWarningMessage(vscode.l10n.t('The file could not be changed.'));
    }
  }

  /** Keeps track of comments while the document is edited, and gives up those that change. */
  private followEdits({ document, contentChanges }: vscode.TextDocumentChangeEvent): void {
    for (const suggestion of this.suggestionsIn(document)) {
      const start = suggestion.offset;
      const end = start + suggestion.original.length;
      for (const { rangeOffset, rangeLength, text } of contentChanges) {
        if (rangeOffset + rangeLength <= start) suggestion.offset += text.length - rangeLength;
        // A new line below the comment does not belong to it, but further words do.
        else if (rangeOffset < end || (rangeOffset === end && !/^\r?\n/.test(text))) {
          this.close(suggestion);
          break;
        }
      }
    }
    this.updateContext();
  }

  /** Finds the suggestion that a command refers to. */
  private find(target: unknown): Suggestion | undefined {
    if (typeof target === 'number') return this.suggestions.get(target);
    const all = [...this.suggestions.values()];
    // The buttons in the title of a widget pass the widget itself on.
    return all.find(({ thread }) => thread === target) ?? this.atCursor();
  }

  /** Returns the suggestion for the comment that the cursor is in. */
  private atCursor(): Suggestion | undefined {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return undefined;
    const { start, end } = editor.selection;
    return this.suggestionsIn(editor.document).find((suggestion) => {
      const range = rangeAt(suggestion);
      return start.line <= range.end.line && range.start.line <= end.line;
    });
  }

  /** Returns the suggestions for a document. */
  private suggestionsIn(document: vscode.TextDocument): Suggestion[] {
    return [...this.suggestions.values()].filter((suggestion) => suggestion.document === document);
  }

  /** Removes a suggestion together with its widget. */
  private close(suggestion: Suggestion): void {
    suggestion.cancellation.abort();
    suggestion.thread.dispose();
    this.suggestions.delete(suggestion.id);
    if (this.suggestions.size === 0) {
      this.controller?.dispose();
      this.controller = undefined;
    }
    this.updateContext();
  }

  /** Lets the keyboard shortcuts apply only where they have an effect. */
  private updateContext(): void {
    const suggestion = this.atCursor();
    const state = suggestion && (suggestion.replacement === undefined ? 'pending' : 'ready');
    if (state === this.context) return;
    this.context = state;
    void vscode.commands.executeCommand('setContext', CONTEXT_KEY, state);
  }

  /** Writes the content of a widget. */
  private show(suggestion: Suggestion, content: Content): void {
    const { id, thread, replacement, hasSiblings, cancellation } = suggestion;
    if (cancellation.signal.aborted) return;
    const { diff, missing = [], meaning, progress, error } = content;
    const problem = error === undefined ? content.problem : this.writer.explain(error);
    const link = (label: string, command: string): string =>
      `[${escapeMarkdown(label)}](command:${command}?${encodeURIComponent(JSON.stringify([id]))})`;
    const isReady = replacement !== undefined;
    const actions = [
      ...(isReady ? [link(vscode.l10n.t('Replace'), COMMANDS.accept)] : []),
      ...(isReady && hasSiblings ? [link(vscode.l10n.t('Replace all'), COMMANDS.acceptAll)] : []),
      link(isReady ? vscode.l10n.t('Discard') : vscode.l10n.t('Cancel'), COMMANDS.discard),
      ...linkToSetup(error),
      escapeMarkdown(this.session.definition?.label ?? ''),
    ];
    // The actions come first, because VS Code limits the height of the widget.
    const sections = [actions.join(' | ')];
    if (diff) sections.push(codeBlock(renderDiff(diff), 'diff'));
    if (missing.length > 0) {
      const label = escapeMarkdown(vscode.l10n.t('Missing in the English text'));
      sections.push(`⚠ ${label}: ${missing.map(inlineCode).join(', ')}`);
    }
    if (meaning !== undefined) {
      const label = escapeMarkdown(vscode.l10n.t('What the English text says'));
      sections.push(`**${label}**\n\n${meaning}`);
    }
    if (progress !== undefined) sections.push(`*${escapeMarkdown(progress)}*`);
    if (problem !== undefined) sections.push(`⚠ ${escapeMarkdown(problem)}`);

    const body = new vscode.MarkdownString(sections.join('\n\n'));
    body.isTrusted = { enabledCommands: LINKED_COMMANDS };
    thread.contextValue = isReady ? 'ready' : 'pending';
    thread.comments = [
      { body, mode: vscode.CommentMode.Preview, author: { name: 'VSC Translator' } },
    ];
    this.updateContext();
  }
}

/** Returns where the comment of a suggestion is now. */
function rangeAt({ document, offset, original }: Suggestion): vscode.Range {
  return new vscode.Range(
    document.positionAt(offset),
    document.positionAt(offset + original.length),
  );
}

/** Returns the range of a comment. */
function rangeOf(block: CommentBlock): vscode.Range {
  return new vscode.Range(block.startLine, block.startColumn, block.endLine, block.endColumn);
}

/** Writes a comparison in the usual notation, without the indentation that all lines share. */
function renderDiff(diff: readonly DiffLine[]): string {
  const indents = diff
    .filter(({ text }) => text.trim() !== '')
    .map(({ text }) => /^\s*/.exec(text)?.[0].length ?? 0);
  const shared = Math.min(...indents);
  const signs = { same: ' ', removed: '-', added: '+' };
  return diff.map(({ kind, text }) => `${signs[kind]} ${text.slice(shared)}`).join('\n');
}

/** Shows a message without waiting for the user. */
function inform(message: string): void {
  void vscode.window.showInformationMessage(message);
}

/** Points out that a service is needed first. */
function offerSetup(): void {
  const setUp = vscode.l10n.t('Set up translation');
  void vscode.window
    .showInformationMessage(vscode.l10n.t('Comments are not translated yet.'), setUp)
    .then((choice) => choice && vscode.commands.executeCommand(COMMANDS.setup));
}
