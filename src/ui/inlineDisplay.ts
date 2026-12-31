import { setTimeout as sleep } from 'node:timers/promises';
import * as vscode from 'vscode';
import type { TranslationCache } from '../cache/translationCache';
import type { Session } from '../config/session';
import { isExcluded, readDocumentSettings, type DisplayMode } from '../config/settings';
import type { CommentBlock } from '../extraction/types';
import { isLicense } from '../segmentation/exclusions';
import { splitIntoSegments, type Segment } from '../segmentation/segment';
import { TranslationError } from '../translation/errors';
import { Translator, type Translation } from '../translation/translator';
import type { CommentFinder } from './commentFinder';
import { placeBeside, placeOver, type Placement } from './placement';

/** Shortest time between two updates while scrolling. */
const SCROLL_DELAY_MS = 60;

/** How long typing has to pause before the translations are placed again. */
const EDIT_DELAY_MS = 200;

/** How long the view has to rest before anything is sent. */
const SEND_DELAY_MS = 300;

/** How long to collect answers before drawing them together. */
const DRAW_DELAY_MS = 30;

/** Longest paragraph that is translated without being asked for. */
const MAX_CHARACTERS = 5_000;

/** Tab size that is assumed until the editor reports one. */
const DEFAULT_TAB_SIZE = 4;

/** Paragraph of a comment near the visible part of an editor. */
interface Paragraph {
  readonly block: CommentBlock;
  readonly segment: Segment;
  readonly isVisible: boolean;
}

/** Translated paragraph and where it is drawn. */
interface Item {
  readonly comment: vscode.Range;
  readonly placements: readonly Placement[];
}

/** State of one visible editor. */
interface View {
  readonly editor: vscode.TextEditor;
  mode: DisplayMode;
  items: Item[];
  /** Version of the document that the items belong to. */
  version: number;
  /** Cancels what has not been sent yet. */
  sending: AbortController;
  timer: NodeJS.Timeout | undefined;
  drawTimer: NodeJS.Timeout | undefined;
  isUpdating: boolean;
  needsUpdate: boolean;
  /** Whether the user placed the cursor. Until then it is just at the start of the file. */
  hasCursor: boolean;
  /** Comments that show the original because the cursor is in them. */
  revealed: string;
  /** Comments that are not sent yet because the cursor is in them. */
  waiting: vscode.Range[];
}

/**
 * Shows translations directly in the editor, either over the comments or next to them. Only
 * draws, and never changes a document. Works on the visible part, and sends nothing while the
 * user scrolls.
 */
export class InlineDisplay implements vscode.Disposable {
  /**
   * Hides the original and draws the translation in its place. VS Code has no option for this,
   * but passes the value on as CSS. If that ever changes, the original simply stays visible.
   */
  private readonly over = vscode.window.createTextEditorDecorationType({
    textDecoration: 'none; display: none;',
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });

  private readonly beside = vscode.window.createTextEditorDecorationType({
    after: { color: new vscode.ThemeColor('editorCodeLens.foreground') },
    rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
  });

  private readonly views = new Map<vscode.TextEditor, View>();
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly subscriptions: vscode.Disposable[];

  /** Fires after `isSuspended` or `failure` changed. */
  readonly onDidChange = this.changed.event;

  /** Whether the user switched back to the originals for now. */
  isSuspended = false;

  /** Reason why the last text could not be translated. */
  failure: TranslationError | undefined;

  constructor(
    private readonly selector: vscode.DocumentSelector,
    private readonly session: Session,
    private readonly cache: TranslationCache,
    private readonly finder: CommentFinder,
  ) {
    this.subscriptions = [
      this.over,
      this.beside,
      this.changed,
      vscode.window.onDidChangeVisibleTextEditors(() => {
        this.syncViews();
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges(({ textEditor }) => {
        this.schedule(this.views.get(textEditor), SCROLL_DELAY_MS);
      }),
      vscode.workspace.onDidChangeTextDocument(({ document, contentChanges }) => {
        if (contentChanges.length === 0) return;
        for (const view of this.views.values()) {
          if (view.editor.document === document) this.schedule(view, EDIT_DELAY_MS, true);
        }
      }),
      vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => {
        this.moveCursor(this.views.get(textEditor));
      }),
      session.onDidChange(() => {
        this.setFailure(undefined);
        this.refresh();
      }),
    ];
    this.syncViews();
  }

  /** Switches between the translations and the originals without changing the settings. */
  toggle(): void {
    this.isSuspended = !this.isSuspended;
    this.refresh();
    this.changed.fire();
  }

  /** Brings all editors up to date. */
  refresh(): void {
    for (const view of this.views.values()) this.schedule(view, 0);
  }

  /** Returns what is drawn in an editor at the moment. */
  placementsIn(editor: vscode.TextEditor): Placement[] {
    const view = this.views.get(editor);
    return view ? shownItems(view).flatMap(({ placements }) => placements) : [];
  }

  /** Tells whether a translation covers the comment at a position. */
  hidesOriginal(document: vscode.TextDocument, position: vscode.Position): boolean {
    return [...this.views.values()].some(
      (view) =>
        view.mode === 'overlay' &&
        view.editor.document === document &&
        shownItems(view).some(({ comment }) => comment.contains(position)),
    );
  }

  dispose(): void {
    for (const view of this.views.values()) close(view);
    this.views.clear();
    for (const subscription of this.subscriptions) subscription.dispose();
  }

  /** Follows the editors that are visible. */
  private syncViews(): void {
    const editors = new Set(vscode.window.visibleTextEditors);
    for (const [editor, view] of this.views) {
      if (editors.has(editor)) continue;
      close(view);
      this.views.delete(editor);
    }
    for (const editor of editors) {
      if (this.views.has(editor) || !vscode.languages.match(this.selector, editor.document)) {
        continue;
      }
      const view: View = {
        editor,
        mode: 'hover',
        items: [],
        version: -1,
        sending: new AbortController(),
        timer: undefined,
        drawTimer: undefined,
        isUpdating: false,
        needsUpdate: false,
        hasCursor: false,
        revealed: '',
        waiting: [],
      };
      this.views.set(editor, view);
      this.schedule(view, 0);
    }
  }

  /** Plans an update, unless one is planned already. With `restart`, waits for a pause. */
  private schedule(view: View | undefined, delay: number, restart = false): void {
    if (!view) return;
    if (restart) clearTimeout(view.timer);
    else if (view.timer) return;
    view.timer = setTimeout(() => {
      view.timer = undefined;
      void this.update(view);
    }, delay);
  }

  /** Updates a view. Updates never overlap, and the last one always sees the final state. */
  private async update(view: View): Promise<void> {
    view.needsUpdate = true;
    if (view.isUpdating) return;
    view.isUpdating = true;
    try {
      while (view.needsUpdate && this.views.has(view.editor)) {
        view.needsUpdate = false;
        await this.updateOnce(view);
      }
    } finally {
      view.isUpdating = false;
    }
  }

  /** Shows everything that is known already, and starts to translate the rest. */
  private async updateOnce(view: View): Promise<void> {
    view.sending.abort();
    const { document } = view.editor;
    const { enabled, displayMode, targetLanguage, glossary } = readDocumentSettings(document);
    const { scheduler } = this.session;
    const isActive = enabled && !this.isSuspended && displayMode !== 'hover';
    if (!isActive || !scheduler || isExcluded(document)) {
      view.waiting = [];
      this.show(view, 'hover', [], document.version);
      return;
    }

    const { version } = document;
    const paragraphs = await this.collect(view.editor);
    const translator = new Translator(scheduler, this.cache, targetLanguage, glossary);
    const results = await Promise.all(
      paragraphs.map(({ segment }) => translator.lookUp(segment.text)),
    );
    // Edits plan another update by themselves.
    if (document.version !== version) return;

    /** Places a translation in the way that the user chose, or returns nothing to draw. */
    const place = ({ block, segment }: Paragraph, { parts, missing }: Translation): Item[] => {
      const comment = rangeOf(block);
      if (displayMode === 'overlay') {
        // Nobody would notice that a name got lost if the original is hidden.
        if (missing.length > 0) return [];
        return [{ comment, placements: placeOver(block, segment, parts, targetLanguage) }];
      }
      const placements = placeBeside(
        block,
        segment,
        parts,
        targetLanguage,
        (line) => document.lineAt(line).text,
        tabSizeOf(view.editor),
      );
      return [{ comment, placements }];
    };
    const items = paragraphs.flatMap((paragraph, index) => {
      const translation = results[index]?.translation;
      return translation ? place(paragraph, translation) : [];
    });
    this.show(view, displayMode, items, version);

    const unknown = paragraphs.filter(({ isVisible }, index) => isVisible && !results[index]);
    // Comments that are being written change with every key.
    const isWritten = ({ block }: Paragraph): boolean => hasCursorIn(view, rangeOf(block));
    view.waiting = unknown.filter(isWritten).map(({ block }) => rangeOf(block));
    const finished = unknown.filter((paragraph) => !isWritten(paragraph));
    view.sending = new AbortController();
    void this.send(view, translator, finished, place, view.sending.signal);
  }

  /** Finds the paragraphs in the visible part of an editor, and one screen around it. */
  private async collect(editor: vscode.TextEditor): Promise<Paragraph[]> {
    const { document, visibleRanges } = editor;
    const first = visibleRanges[0]?.start.line ?? 0;
    const last = visibleRanges.at(-1)?.end.line ?? 0;
    // Folded parts are not visible, so the ranges may be far apart.
    const height = visibleRanges.reduce(
      (sum, { start, end }) => sum + end.line - start.line + 1,
      0,
    );
    const areas = [
      { start: Math.max(0, first - height), end: first - 1 },
      ...visibleRanges.map(({ start, end }) => ({ start: start.line, end: end.line })),
      { start: last + 1, end: Math.min(document.lineCount - 1, last + height) },
    ];
    const blocks = new Map<string, CommentBlock>();
    for (const { start, end } of areas) {
      for (const block of await this.finder.blocksIn(document, start, end)) {
        blocks.set(`${block.startLine}:${block.startColumn}`, block);
      }
    }
    return [...blocks.values()].flatMap((block) => {
      const segments = splitIntoSegments(block.lines);
      if (isLicense(segments.map(({ text }) => text))) return [];
      return segments
        .filter(({ text, isCode }) => text.length <= MAX_CHARACTERS && !isCode)
        .map((segment) => ({
          block,
          segment,
          isVisible: (segment.source ?? []).some((range) => {
            const line = block.lines[range.line]?.line ?? -1;
            return visibleRanges.some(({ start, end }) => start.line <= line && line <= end.line);
          }),
        }));
    });
  }

  /** Translates paragraphs once the view has come to rest, and draws the answers. */
  private async send(
    view: View,
    translator: Translator,
    paragraphs: readonly Paragraph[],
    place: (paragraph: Paragraph, translation: Translation) => Item[],
    signal: AbortSignal,
  ): Promise<void> {
    if (paragraphs.length === 0) return;
    await sleep(SEND_DELAY_MS, undefined, { signal }).catch(() => undefined);
    if (signal.aborted) return;
    await Promise.all(
      paragraphs.map(async (paragraph) => {
        try {
          const translation = await translator.translate(paragraph.segment.text, signal, true);
          this.setFailure(undefined);
          if (!translation || signal.aborted) return;
          view.items.push(...place(paragraph, translation));
          view.drawTimer ??= setTimeout(() => {
            view.drawTimer = undefined;
            this.draw(view);
          }, DRAW_DELAY_MS);
        } catch (error) {
          if (!signal.aborted && error instanceof TranslationError) this.setFailure(error);
        }
      }),
    );
  }

  /** Replaces what a view shows. */
  private show(view: View, mode: DisplayMode, items: Item[], version: number): void {
    const wasEmpty = view.items.length === 0 && view.mode === mode;
    view.mode = mode;
    view.items = items;
    view.version = version;
    if (!wasEmpty || items.length > 0) this.draw(view);
  }

  /** Draws the items of a view. */
  private draw(view: View): void {
    // The items no longer fit after an edit. VS Code moves what is drawn until the next update.
    if (view.version !== view.editor.document.version) return;
    view.revealed = revealedComments(view);
    const options = shownItems(view)
      .flatMap(({ placements }) => placements)
      .map(({ line, start, end, text, gap }): vscode.DecorationOptions => {
        const range = new vscode.Range(line, start, line, end);
        return view.mode === 'overlay'
          ? { range, renderOptions: { before: { contentText: text } } }
          : {
              range,
              renderOptions: { after: { contentText: text, margin: `0 0 0 ${gap}ch` } },
            };
      });
    view.editor.setDecorations(this.over, view.mode === 'overlay' ? options : []);
    view.editor.setDecorations(this.beside, view.mode === 'inline' ? options : []);
  }

  /**
   * Shows the original of the comment that the cursor is in, and hides it again afterwards.
   * Comments that were written in the meantime are translated once the cursor has left them.
   */
  private moveCursor(view: View | undefined): void {
    if (!view) return;
    view.hasCursor = true;
    if (view.mode !== 'hover' && revealedComments(view) !== view.revealed) this.draw(view);
    if (view.waiting.some((comment) => !hasCursorIn(view, comment))) {
      this.schedule(view, EDIT_DELAY_MS);
    }
  }

  /** Remembers why translating failed, or that it works again. */
  private setFailure(failure: TranslationError | undefined): void {
    if (this.failure?.kind === failure?.kind) return;
    this.failure = failure;
    this.changed.fire();
  }
}

/** Returns the items to draw. A comment with the cursor in it shows its original instead. */
function shownItems(view: View): Item[] {
  return view.items.filter(({ comment }) => view.mode !== 'overlay' || !hasCursorIn(view, comment));
}

/** Identifies the comments that the cursor is in. */
function revealedComments(view: View): string {
  return view.items
    .filter(({ comment }) => hasCursorIn(view, comment))
    .map(({ comment }) => `${comment.start.line}:${comment.start.character}`)
    .join();
}

/** Tells whether the cursor or a selection touches a comment. */
function hasCursorIn({ editor, hasCursor }: View, comment: vscode.Range): boolean {
  return hasCursor && editor.selections.some((selection) => selection.intersection(comment));
}

/** Returns the range of a comment. */
function rangeOf(block: CommentBlock): vscode.Range {
  return new vscode.Range(block.startLine, block.startColumn, block.endLine, block.endColumn);
}

/** Returns the width of a tab in an editor. */
function tabSizeOf({ options }: vscode.TextEditor): number {
  return typeof options.tabSize === 'number' ? options.tabSize : DEFAULT_TAB_SIZE;
}

/** Stops all work for a view. */
function close(view: View): void {
  clearTimeout(view.timer);
  clearTimeout(view.drawTimer);
  view.sending.abort();
}
