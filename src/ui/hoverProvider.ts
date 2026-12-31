import * as vscode from 'vscode';
import type { TranslationCache } from '../cache/translationCache';
import type { Session } from '../config/session';
import { isExcluded, readDocumentSettings } from '../config/settings';
import { readSelection } from '../extraction/selection';
import { describeOriginal } from '../protection/protect';
import { needsTranslation } from '../segmentation/language';
import { splitIntoSegments } from '../segmentation/segment';
import { Translator } from '../translation/translator';
import type { CommentFinder } from './commentFinder';
import { COMMANDS } from './commandIds';
import type { InlineDisplay } from './inlineDisplay';
import { joinBlocks, limitLength, parseDocumentation, toBlocks, type Block } from './documentation';
import type { DiagnosticHoverProvider } from './diagnosticHover';
import { createHover, toSignal, type HoverWriter } from './hoverContent';
import { renderSegment } from './markdown';
import { OtherHoverReader } from './otherHovers';

/** Text under the mouse pointer. */
interface HoverTarget {
  readonly range: vscode.Range | undefined;
  readonly blocks: readonly Block[];
}

/** Shows translations of comments, of selected text and of the hovers of other extensions. */
export class TranslationHoverProvider implements vscode.HoverProvider, vscode.Disposable {
  private registration: vscode.Disposable | undefined;

  constructor(
    private readonly selector: vscode.DocumentSelector,
    private readonly session: Session,
    private readonly cache: TranslationCache,
    private readonly finder: CommentFinder,
    private readonly display: Pick<InlineDisplay, 'hidesOriginal'>,
    private readonly otherHovers: OtherHoverReader,
    private readonly diagnostics: DiagnosticHoverProvider,
    private readonly writer: HoverWriter,
  ) {}

  /**
   * Starts to answer hovers. VS Code shows the provider that was registered last at the top,
   * so doing this again moves the translations above the hovers of other extensions.
   */
  register(): void {
    this.registration?.dispose();
    this.registration = vscode.Disposable.from(
      vscode.languages.registerHoverProvider(this.selector, this),
      // Comes last, so that it appears directly below the messages, which are always at the top.
      vscode.languages.registerHoverProvider(this.selector, this.diagnostics),
    );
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
    const cancellation = toSignal(token);
    try {
      const results = await this.writer.translate(blocks, translator, cancellation.signal);
      if (cancellation.signal.aborted) return undefined;
      const content = this.writer.render(results, { copySource: 'translation', isCut });
      if (content === undefined) return undefined;
      // The translation is visible already, so the original is what the user looks for.
      const original = this.display.hidesOriginal(document, position)
        ? `${renderOriginal(blocks)}\n\n---\n\n`
        : '';
      return createHover(original + content, target.range);
    } finally {
      cancellation.dispose();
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
