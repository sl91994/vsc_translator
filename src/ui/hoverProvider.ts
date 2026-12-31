import * as vscode from 'vscode';
import type { TranslationCache } from '../cache/translationCache';
import { describeError, type Session } from '../config/session';
import { isExcluded, readDocumentSettings } from '../config/settings';
import { readSelection } from '../extraction/selection';
import { describeOriginal } from '../protection/protect';
import { needsTranslation } from '../segmentation/language';
import { splitIntoSegments, type Segment } from '../segmentation/segment';
import { TranslationError } from '../translation/errors';
import { Translator, type Translation } from '../translation/translator';
import type { CommentFinder } from './commentFinder';
import { COMMANDS } from './commandIds';
import type { InlineDisplay } from './inlineDisplay';
import { joinBlocks, limitLength, parseDocumentation, toBlocks, type Block } from './documentation';
import {
  escapeMarkdown,
  inlineCode,
  renderSegment,
  toPlainText,
  type RenderedSegment,
} from './markdown';
import { describeFailure } from './messages';
import { OtherHoverReader } from './otherHovers';

/** Text under the mouse pointer. */
interface HoverTarget {
  readonly range: vscode.Range | undefined;
  readonly blocks: readonly Block[];
}

/** Paragraph with the outcome of its translation. */
interface Outcome {
  readonly segment: Segment;
  readonly translation?: Translation | undefined;
  readonly error?: unknown;
}

/** Block with the outcomes of its paragraphs. */
interface BlockOutcome {
  readonly block: Block;
  readonly outcomes: readonly Outcome[];
}

/** Shows translations of comments, of selected text and of the hovers of other extensions. */
export class TranslationHoverProvider implements vscode.HoverProvider, vscode.Disposable {
  /** Plain text of the translation shown last, for the copy command. */
  lastTranslation = '';

  private readonly otherHovers = new OtherHoverReader();
  private registration: vscode.Disposable | undefined;

  constructor(
    private readonly selector: vscode.DocumentSelector,
    private readonly session: Session,
    private readonly cache: TranslationCache,
    private readonly finder: CommentFinder,
    private readonly display: Pick<InlineDisplay, 'hidesOriginal'>,
    private readonly log: vscode.LogOutputChannel,
  ) {}

  /**
   * Starts to answer hovers. VS Code shows the provider that was registered last at the top,
   * so doing this again moves the translations above the hovers of other extensions.
   */
  register(): void {
    this.registration?.dispose();
    this.registration = vscode.languages.registerHoverProvider(this.selector, this);
  }

  dispose(): void {
    this.registration?.dispose();
  }

  async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
  ): Promise<vscode.Hover | undefined> {
    if (this.otherHovers.isReading(document, position)) return undefined;

    const settings = readDocumentSettings(document);
    if (!settings.enabled || isExcluded(document)) return undefined;
    const isUseful = ({ segments }: Block): boolean =>
      segments.some(({ text }) => needsTranslation(text, settings.targetLanguage));

    let target =
      (await selectionAt(document, position)) ?? (await this.commentAt(document, position));
    // Without a service there is no point in asking the other extensions.
    if (!target && settings.documentation && this.session.scheduler) {
      target = await this.documentationAt(document, position, isUseful);
    }
    if (!target?.blocks.some(isUseful) || token.isCancellationRequested) return undefined;

    const { scheduler } = this.session;
    if (!scheduler) {
      const text = vscode.l10n.t('Set up translation');
      return createHover(`[${text}](command:${COMMANDS.setup})`, target.range);
    }

    const { blocks, isCut } = limitLength(target.blocks);
    const translator = new Translator(
      scheduler,
      this.cache,
      settings.targetLanguage,
      settings.glossary,
    );
    const controller = new AbortController();
    const subscription = token.onCancellationRequested(() => {
      controller.abort();
    });
    /** Translates a paragraph. Failures are kept, so that the other paragraphs still show up. */
    const translate = async (segment: Segment): Promise<Outcome> => {
      try {
        return {
          segment,
          translation: await translator.translate(segment.text, controller.signal),
        };
      } catch (error) {
        return { segment, error };
      }
    };
    try {
      const results = await Promise.all(
        blocks.map(async (block) => ({
          block,
          outcomes: await Promise.all(block.segments.map(translate)),
        })),
      );
      if (controller.signal.aborted) return undefined;
      const content = this.render(results, isCut);
      if (content === undefined) return undefined;
      // The translation is visible already, so the original is what the user looks for.
      const original = this.display.hidesOriginal(document, position)
        ? `${renderOriginal(blocks)}\n\n---\n\n`
        : '';
      return createHover(original + content, target.range);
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
        blocks: toBlocks(splitIntoSegments(block.lines)),
      }
    );
  }

  /** Returns the descriptions that other extensions show at a position. */
  private async documentationAt(
    document: vscode.TextDocument,
    position: vscode.Position,
    isUseful: (block: Block) => boolean,
  ): Promise<HoverTarget | undefined> {
    const documents = (await this.otherHovers.read(document, position))
      .map(({ range, contents }) => ({ range, blocks: contents.flatMap(parseDocumentation) }))
      .filter(({ blocks }) => blocks.some(isUseful));
    if (!documents[0]) return undefined;
    // Language servers start late and may restart, and the order cannot be queried. This is
    // cheap, does not affect the current hover, and takes effect with the next one.
    this.register();
    return { range: documents[0].range, blocks: documents.flatMap(({ blocks }) => blocks) };
  }

  /** Builds the content of the hover, or returns undefined if there is nothing to show. */
  private render(results: readonly BlockOutcome[], isCut: boolean): string | undefined {
    const outcomes = results.flatMap((result) => result.outcomes);
    const translations = outcomes.flatMap(({ translation }) => translation ?? []);
    const failure = outcomes.find(({ error }) => error !== undefined);
    if (translations.length === 0 && !failure) return undefined;

    const sections: string[] = [];
    if (translations.length > 0) {
      const toRendered = ({ segment, translation }: Outcome): RenderedSegment => ({
        segment,
        parts: translation?.parts ?? describeOriginal(segment.text),
      });
      this.lastTranslation = toPlainText(outcomes.map(toRendered));
      sections.push(
        joinBlocks(
          results.map(({ block, outcomes: own }) => [
            block,
            block.layout(own.map((outcome) => renderSegment(toRendered(outcome), block.links))),
          ]),
        ),
      );
      const missing = translations.flatMap((translation) => translation.missing);
      if (missing.length > 0) {
        const terms = missing.map(inlineCode).join(', ');
        sections.push(`${escapeMarkdown(vscode.l10n.t('Terms in the original'))}: ${terms}`);
      }
      if (isCut) {
        sections.push(escapeMarkdown(vscode.l10n.t('The text is too long. The rest was cut.')));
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
    return sections.join('\n\n');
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
async function selectionAt(
  document: vscode.TextDocument,
  position: vscode.Position,
): Promise<HoverTarget | undefined> {
  const editor = vscode.window.activeTextEditor;
  if (editor?.document !== document) return undefined;
  const range = editor.selections.find(
    (selection) => !selection.isEmpty && selection.contains(position),
  );
  if (!range) return undefined;
  const lines = await readSelection(document.getText(range));
  return { range, blocks: toBlocks(splitIntoSegments(lines)) };
}

/** Renders blocks without translating them. */
function renderOriginal(blocks: readonly Block[]): string {
  return joinBlocks(
    blocks.map((block) => [
      block,
      block.layout(
        block.segments.map((segment) =>
          renderSegment({ segment, parts: describeOriginal(segment.text) }, block.links),
        ),
      ),
    ]),
  );
}

/** Creates a hover whose links may run the commands of this extension, and no others. */
function createHover(value: string, range: vscode.Range | undefined): vscode.Hover {
  const markdown = new vscode.MarkdownString(value);
  markdown.isTrusted = { enabledCommands: Object.values(COMMANDS) };
  return new vscode.Hover(markdown, range);
}
