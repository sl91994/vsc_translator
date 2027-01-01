import { setTimeout as sleep } from 'node:timers/promises';
import * as vscode from 'vscode';
import type { TranslationCache } from '../cache/translationCache';
import type { Session } from '../config/session';
import {
  isExcluded,
  pinsLines,
  readDocumentSettings,
  wrapsLines,
  type DisplayMode,
} from '../config/settings';
import { isLicense } from '../segmentation/exclusions';
import type { Passage, Segment } from '../segmentation/segment';
import { TranslationError } from '../translation/errors';
import { Translator, type Translation } from '../translation/translator';
import { isBehindCode, rangeOf, textOf, type CommentFinder } from './commentFinder';
import { opensBlock } from './pinnedLines';
import { placeBeside, placeOver, type Placement } from './placement';
import { layOutRows, type RowText } from './rows';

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

/** Width of the scroll bar, which covers the end of wrapped lines otherwise. */
const SCROLL_BAR_PX = 16;

/**
 * Very wide space behind a text. It makes the surrounding element as wide as the editor, which
 * the width of the rows is based on, but takes up no row of its own.
 */
const FILLER = '\t';

/** Paragraph near the visible part of an editor. */
interface Paragraph {
  readonly passage: Passage;
  readonly segment: Segment;
  readonly isVisible: boolean;
  /** Whether the editor keeps the line at the top when it is scrolled away. */
  readonly isPinnable: boolean;
}

/** Translated paragraph and where it is drawn. */
interface Item {
  readonly comment: vscode.Range;
  readonly placements: readonly Placement[];
  readonly isPinnable: boolean;
}

/** Description of a translation that takes the place of the original. */
interface Drawing {
  readonly range: vscode.Range;
  /** CSS that hides the original. */
  readonly hiding: string;
  readonly before: vscode.ThemableDecorationAttachmentRenderOptions;
}

/** State of one visible editor. */
interface View {
  readonly editor: vscode.TextEditor;
  /** Styles of the lines that the editor may keep at the top, by what they look like. */
  pinned: Map<string, vscode.TextEditorDecorationType>;
  mode: DisplayMode;
  /** Whether the editor breaks long lines. */
  wraps: boolean;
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
 * Hides the original behind a translation. VS Code has no option for this, but passes the value
 * on as CSS. If that ever changes, the original simply stays visible.
 */
const HIDDEN = 'none; display: none;';

/**
 * The same for texts that fill whole rows. VS Code only shows a hover where it finds a part of
 * the original, so that is transparent here. It keeps its place, except behind the translation,
 * which belongs to an empty element in the first row.
 */
const TRANSPARENT = 'none; opacity: 0; :empty ~ & { font-size: 0; letter-spacing: 0; }';

/**
 * Shows translations directly in the editor, either over the comments or next to them. Only
 * draws, and never changes a document. Works on the visible part, and sends nothing while the
 * user scrolls.
 */
export class InlineDisplay implements vscode.Disposable {
  /** Styles for translations that take the place of the original, by how that is hidden. */
  private readonly over = new Map(
    [HIDDEN, TRANSPARENT].map((hiding) => [
      hiding,
      vscode.window.createTextEditorDecorationType({
        textDecoration: hiding,
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      }),
    ]),
  );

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
      ...this.over.values(),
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
        pinned: new Map(),
        mode: 'hover',
        wraps: false,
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
    view.wraps = wrapsLines(document);
    const paragraphs = await this.collect(view.editor, displayMode);
    const translator = new Translator(scheduler, this.cache, targetLanguage, glossary);
    const results = await Promise.all(
      paragraphs.map(({ segment }) => translator.lookUp(segment.text)),
    );
    // Edits plan another update by themselves.
    if (document.version !== version) return;

    /** Places a translation in the way that the user chose, or returns nothing to draw. */
    const place = (
      { passage, segment, isPinnable }: Paragraph,
      { parts, missing }: Translation,
    ): Item[] => {
      const comment = rangeOf(passage.block);
      if (displayMode === 'overlay') {
        // Nobody would notice that a name got lost if the original is hidden.
        if (missing.length > 0) return [];
        const placements = placeOver(passage, segment, parts, targetLanguage, view.wraps);
        return [{ comment, placements, isPinnable }];
      }
      const placements = placeBeside(
        passage,
        segment,
        parts,
        targetLanguage,
        (line) => document.lineAt(line).text,
        tabSizeOf(view.editor),
      );
      return [{ comment, placements, isPinnable }];
    };
    const items = paragraphs.flatMap((paragraph, index) => {
      const translation = results[index]?.translation;
      return translation ? place(paragraph, translation) : [];
    });
    this.show(view, displayMode, items, version);

    const unknown = paragraphs.filter(({ isVisible }, index) => isVisible && !results[index]);
    // Comments that are being written change with every key.
    const isWritten = ({ passage }: Paragraph): boolean =>
      hasCursorIn(view, rangeOf(passage.block));
    view.waiting = unknown.filter(isWritten).map(({ passage }) => rangeOf(passage.block));
    const finished = unknown.filter((paragraph) => !isWritten(paragraph));
    view.sending = new AbortController();
    void this.send(view, translator, finished, place, view.sending.signal);
  }

  /**
   * Finds the paragraphs in the visible part of an editor, and one screen around it. Includes
   * those that the editor keeps at the top.
   */
  private async collect(editor: vscode.TextEditor, mode: DisplayMode): Promise<Paragraph[]> {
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
    const passages = new Map<string, Passage>();
    const keyOf = ({ block }: Passage): string => `${block.startLine}:${block.startColumn}`;
    for (const { start, end } of areas) {
      for (const passage of await this.finder.passagesIn(document, start, end)) {
        passages.set(keyOf(passage), passage);
      }
    }
    const hasPins = mode === 'overlay' && pinsLines(document);
    const above = hasPins ? await this.finder.passagesAbove(document, first) : [];
    for (const passage of above) passages.set(keyOf(passage), passage);
    const pinned = new Set(above.map(keyOf));

    return [...passages.entries()].flatMap(([key, passage]) => {
      const { block, segments, isProse, level } = passage;
      const isPinnable =
        hasPins &&
        (pinned.has(key) ||
          level !== undefined ||
          (isBehindCode(document, passage) &&
            opensBlock(textOf(document, block.startLine), textOf(document, block.startLine + 1))));
      // The paragraphs of a document fill the editor, so that there is no space next to them.
      if (isProse && mode !== 'overlay') return [];
      // In a document, this is what the user wants to read.
      if (!isProse && isLicense(segments.map(({ text }) => text))) return [];
      return segments
        .filter(({ text, isCode }) => text.length <= MAX_CHARACTERS && !isCode)
        .map((segment) => ({
          passage,
          segment,
          isPinnable,
          isVisible:
            pinned.has(key) ||
            (segment.source ?? []).some((range) => {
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
    const { editor, mode, wraps } = view;
    const items = shownItems(view);
    const pinnable = new Set(
      items
        .filter(({ isPinnable }) => isPinnable)
        .flatMap(({ placements }) => placements.map(({ line }) => line)),
    );
    const drawings =
      mode !== 'overlay' ? [] : wraps ? drawRows(editor, items, pinnable) : drawOver(items);
    const isPinnable = ({ range }: Drawing): boolean => pinnable.has(range.start.line);
    for (const [hiding, style] of this.over) {
      editor.setDecorations(
        style,
        drawings
          .filter((drawing) => drawing.hiding === hiding && !isPinnable(drawing))
          .map(({ range, before }) => ({ range, renderOptions: { before } })),
      );
    }
    drawPinnable(view, drawings.filter(isPinnable));
    editor.setDecorations(this.beside, mode === 'inline' ? drawBeside(items) : []);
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

/** Describes translations that take the place of the original. */
function drawOver(items: readonly Item[]): Drawing[] {
  return items
    .flatMap(({ placements }) => placements)
    .map((placement) => ({
      range: new vscode.Range(placement.line, placement.start, placement.line, placement.end),
      hiding: HIDDEN,
      before: {
        contentText: placement.text,
        // Keeps the spaces that align the columns of a table.
        textDecoration: 'none; white-space: pre;',
        ...styleOf(placement),
      },
    }));
}

/** Describes the same for an editor that breaks long lines. */
function drawRows(
  editor: vscode.TextEditor,
  items: readonly Item[],
  pinned: ReadonlySet<number>,
): Drawing[] {
  const { document, visibleRanges } = editor;
  const rows = layOutRows(
    items.map(({ placements }) => placements),
    {
      lineText: (line) => textOf(document, line),
      tabSize: tabSizeOf(editor),
      top: visibleRanges[0]?.start ?? new vscode.Position(0, 0),
      pinned,
    },
  );
  return rows.map((row) => ({
    range: new vscode.Range(row.line, row.start, row.line, row.end),
    hiding: row.margin ? TRANSPARENT : HIDDEN,
    before: {
      contentText: row.margin ? row.text + FILLER : row.text,
      textDecoration: wrapInto(row),
      ...styleOf(row),
    },
  }));
}

/**
 * Draws translations on lines that the editor may keep at the top. It does not update what is
 * there, so a style that only loses its translation would leave an empty line behind. Each
 * translation therefore gets a style of its own, which disappears together with it.
 */
function drawPinnable(view: View, drawings: readonly Drawing[]): void {
  const groups = new Map<string, Drawing[]>();
  for (const drawing of drawings) {
    const key = JSON.stringify([drawing.hiding, drawing.before]);
    groups.set(key, [...(groups.get(key) ?? []), drawing]);
  }
  const styles = new Map<string, vscode.TextEditorDecorationType>();
  for (const [key, group] of groups) {
    const [{ hiding, before }] = group as [Drawing];
    const style =
      view.pinned.get(key) ??
      vscode.window.createTextEditorDecorationType({
        textDecoration: hiding,
        before,
        rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed,
      });
    styles.set(key, style);
    view.editor.setDecorations(
      style,
      group.map(({ range }) => range),
    );
  }
  for (const [key, style] of view.pinned) if (!styles.has(key)) style.dispose();
  view.pinned = styles;
}

/** Describes translations that follow the original. */
function drawBeside(items: readonly Item[]): vscode.DecorationOptions[] {
  return items
    .flatMap(({ placements }) => placements)
    .map(({ line, start, end, text, gap }) => ({
      range: new vscode.Range(line, start, line, end),
      renderOptions: { after: { contentText: text, margin: `0 0 0 ${gap}ch` } },
    }));
}

/**
 * Returns the style of a translation. It usually looks like the first word of the original,
 * which would be wrong if only that word is bold.
 */
function styleOf({
  isMixed,
}: Pick<Placement, 'isMixed'>): vscode.ThemableDecorationAttachmentRenderOptions {
  if (!isMixed) return {};
  return {
    color: new vscode.ThemeColor('editor.foreground'),
    fontWeight: 'normal',
    fontStyle: 'normal',
  };
}

/**
 * Lets a text continue in the next rows, like the original does. Passed on as CSS like the
 * property that hides the original. If that ever changes, the text leaves the screen instead.
 */
function wrapInto({ scale, margin }: RowText): string {
  const css = ['none', 'white-space: pre-wrap', `font-size: ${(scale * 100).toFixed(1)}%`];
  if (margin) {
    // The unit depends on the size of the letters.
    const [first, rest] = [margin.first, margin.rest].map((width) => (width / scale).toFixed(2));
    const width = `100% - ${rest}ch - ${SCROLL_BAR_PX}px`;
    css.push(
      'display: inline-block',
      'vertical-align: top',
      'tab-size: 9999px',
      `text-indent: ${first}ch`,
      `width: calc(${width})`,
      // Takes up no space, so that hovers appear where the text starts.
      `margin: 0 calc(${first}ch - (${width})) 0 -${first}ch`,
    );
  }
  return css.join('; ');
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

/** Returns the width of a tab in an editor. */
function tabSizeOf({ options }: vscode.TextEditor): number {
  return typeof options.tabSize === 'number' ? options.tabSize : DEFAULT_TAB_SIZE;
}

/** Stops all work for a view. */
function close(view: View): void {
  clearTimeout(view.timer);
  clearTimeout(view.drawTimer);
  for (const style of view.pinned.values()) style.dispose();
  view.sending.abort();
}
