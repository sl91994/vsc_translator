import * as vscode from 'vscode';
import type { TranslationCache } from '../cache/translationCache';
import { describeError, type Session } from '../config/session';
import { isExcluded, readDocumentSettings } from '../config/settings';
import { needsTranslation } from '../segmentation/language';
import { splitIntoSegments, type Segment } from '../segmentation/segment';
import { TranslationError } from '../translation/errors';
import { Translator, type Translation } from '../translation/translator';
import type { CommentFinder } from './commentFinder';
import { COMMANDS } from './commandIds';
import { escapeMarkdown, inlineCode, renderSegments, toPlainText } from './markdown';
import { describeFailure } from './messages';

/** Characters of one comment that are translated at most. The rest is cut. */
const MAX_CHARACTERS = 5_000;

/** Markers in front of selected lines, removed if every line has one. */
const SELECTED_MARKER = /^\s*(?:\/\/+[!/]?|\/\*+|\*(?!\*)|#+|--+|;+|%+|<!--)\s?/;

/** Text under the mouse pointer. */
interface HoverTarget {
  readonly range: vscode.Range;
  readonly segments: readonly Segment[];
}

/** Paragraph with the outcome of its translation. */
interface Outcome {
  readonly segment: Segment;
  readonly translation?: Translation | undefined;
  readonly error?: unknown;
}

/** Shows translations when the user points at a comment or a selection. */
export class TranslationHoverProvider implements vscode.HoverProvider {
  /** Plain text of the translation shown last, for the copy command. */
  lastTranslation = '';

  constructor(
    private readonly session: Session,
    private readonly cache: TranslationCache,
    private readonly finder: CommentFinder,
    private readonly log: vscode.LogOutputChannel,
  ) {}

  async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
  ): Promise<vscode.Hover | undefined> {
    const { enabled, targetLanguage, glossary } = readDocumentSettings(document);
    if (!enabled || isExcluded(document)) return undefined;

    const target = selectionAt(document, position) ?? (await this.commentAt(document, position));
    if (!target || token.isCancellationRequested) return undefined;
    if (!target.segments.some(({ text }) => needsTranslation(text, targetLanguage))) {
      return undefined;
    }

    const { scheduler } = this.session;
    if (!scheduler) {
      const text = vscode.l10n.t('Set up translation');
      return new vscode.Hover(trusted(`[${text}](command:${COMMANDS.setup})`), target.range);
    }

    const { segments, isCut } = limitLength(target.segments);
    const translator = new Translator(scheduler, this.cache, targetLanguage, glossary);
    const controller = new AbortController();
    const subscription = token.onCancellationRequested(() => {
      controller.abort();
    });
    try {
      const outcomes = await Promise.all(
        segments.map(async (segment): Promise<Outcome> => {
          try {
            return {
              segment,
              translation: await translator.translate(segment.text, controller.signal),
            };
          } catch (error) {
            return { segment, error };
          }
        }),
      );
      if (controller.signal.aborted) return undefined;
      const content = this.render(outcomes, isCut);
      return content && new vscode.Hover(content, target.range);
    } finally {
      subscription.dispose();
    }
  }

  /** Returns the comment at a position. */
  private async commentAt(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): Promise<HoverTarget | undefined> {
    const block = await this.finder.blockAt(document, position);
    return (
      block && {
        range: new vscode.Range(block.startLine, block.startColumn, block.endLine, block.endColumn),
        segments: splitIntoSegments(block.lines),
      }
    );
  }

  /** Builds the content of the hover, or returns undefined if there is nothing to show. */
  private render(outcomes: readonly Outcome[], isCut: boolean): vscode.MarkdownString | undefined {
    const translations = outcomes.flatMap(({ translation }) => translation ?? []);
    const failure = outcomes.find(({ error }) => error !== undefined);
    if (translations.length === 0 && !failure) return undefined;

    const sections: string[] = [];
    if (translations.length > 0) {
      const items = outcomes.map(({ segment, translation }) => ({
        segment,
        parts: translation?.parts ?? [{ value: segment.text, isCode: false }],
      }));
      this.lastTranslation = toPlainText(items);
      sections.push(renderSegments(items));
      const missing = translations.flatMap((translation) => translation.missing);
      if (missing.length > 0) {
        const terms = missing.map(inlineCode).join(', ');
        sections.push(`${escapeMarkdown(vscode.l10n.t('Terms in the original'))}: ${terms}`);
      }
      if (isCut) {
        sections.push(escapeMarkdown(vscode.l10n.t('The comment is too long. The rest was cut.')));
      }
    }
    if (failure) {
      const { error } = failure;
      this.log.warn(
        `Translation failed: ${error instanceof TranslationError ? `${error.kind}, ${error.message}` : describeError(error)}`,
      );
      sections.push(`⚠ ${escapeMarkdown(describeFailure(error))}`);
    }
    sections.push(`---\n\n${this.renderFooter(translations, failure?.error)}`);
    return trusted(sections.join('\n\n'));
  }

  /** Builds the line with the name of the service and the links. */
  private renderFooter(translations: readonly Translation[], error: unknown): string {
    const items = [escapeMarkdown(this.session.definition?.label ?? '')];
    if (translations.length > 0) {
      if (translations.every(({ fromCache }) => fromCache)) {
        items[0] += ` (${escapeMarkdown(vscode.l10n.t('cached'))})`;
      }
      items.push(`[${vscode.l10n.t('Copy')}](command:${COMMANDS.copy})`);
      items.push(`[${vscode.l10n.t('Add term')}](command:${COMMANDS.addTerm})`);
    }
    if (error instanceof TranslationError && error.kind === 'auth') {
      items.push(`[${vscode.l10n.t('Set up translation')}](command:${COMMANDS.setup})`);
    }
    return items.join(' | ');
  }
}

/** Returns the selected text if the position is inside the selection. */
function selectionAt(
  document: vscode.TextDocument,
  position: vscode.Position,
): HoverTarget | undefined {
  const editor = vscode.window.activeTextEditor;
  if (editor?.document !== document) return undefined;
  const range = editor.selections.find(
    (selection) => !selection.isEmpty && selection.contains(position),
  );
  if (!range) return undefined;

  const lines = document.getText(range).split(/\r?\n/);
  const isMarked = lines.every((line) => line.trim() === '' || SELECTED_MARKER.test(line));
  return {
    range,
    segments: splitIntoSegments(
      lines.map((line) => ({
        text: isMarked ? line.replace(SELECTED_MARKER, '').replace(/\*\/\s*$/, '') : line,
        continuation: false,
      })),
    ),
  };
}

/** Drops paragraphs from the point where a comment gets too long. */
function limitLength(segments: readonly Segment[]): {
  segments: readonly Segment[];
  isCut: boolean;
} {
  let characters = 0;
  const cut = segments.findIndex(({ text }) => (characters += text.length) > MAX_CHARACTERS);
  return cut === -1
    ? { segments, isCut: false }
    : { segments: segments.slice(0, cut), isCut: true };
}

/** Creates Markdown whose links may run the commands of this extension, and no others. */
function trusted(value: string): vscode.MarkdownString {
  const markdown = new vscode.MarkdownString(value);
  markdown.isTrusted = { enabledCommands: Object.values(COMMANDS) };
  return markdown;
}
