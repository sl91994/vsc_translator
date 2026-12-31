import * as vscode from 'vscode';
import { describeError, type Session } from '../config/session';
import type { RichPart } from '../protection/protect';
import type { Segment } from '../segmentation/segment';
import { TranslationError } from '../translation/errors';
import type { Translation, Translator } from '../translation/translator';
import { COMMANDS } from './commandIds';
import { joinBlocks, type Block } from './documentation';
import {
  escapeMarkdown,
  inlineCode,
  renderSegment,
  toPlainText,
  type RenderedSegment,
} from './markdown';
import { describeFailure } from './messages';

/** Texts that the links in a hover can copy. Two hovers may be visible at the same time. */
const COPY_SOURCES = ['translation', 'problem', 'originalProblem'] as const;

/** Name of a text that can be copied. */
export type CopySource = (typeof COPY_SOURCES)[number];

/** Paragraph with the outcome of its translation. */
interface Outcome {
  readonly segment: Segment;
  /** Either the translation or the original. */
  readonly parts: readonly RichPart[];
  readonly translation?: Translation | undefined;
  readonly error?: unknown;
}

/** Block with the outcomes of its paragraphs. */
export interface BlockOutcome {
  readonly block: Block;
  readonly outcomes: readonly Outcome[];
}

/** What a hover shows besides the translated blocks. */
interface HoverOptions {
  /** Under which name the translation can be copied. */
  readonly copySource: CopySource;
  /** Whether the end of the text was left out. */
  readonly isCut: boolean;
  /** Further links for the last line. */
  readonly links?: readonly string[];
}

/** Translates the blocks of a hover and writes its content. */
export class HoverWriter {
  /** Plain texts of the hovers shown last, for the copy command. */
  private readonly copyable = new Map<CopySource, string>();

  constructor(
    private readonly session: Session,
    private readonly log: vscode.LogOutputChannel,
  ) {}

  /** Returns a text of the hover shown last. */
  textFor(source: CopySource): string {
    return this.copyable.get(source) ?? '';
  }

  /** Remembers a text, and returns a link that copies it. */
  linkToCopy(label: string, source: CopySource, text: string): string {
    this.copyable.set(source, text);
    const parameters = encodeURIComponent(JSON.stringify([source]));
    return `[${escapeMarkdown(label)}](command:${COMMANDS.copy}?${parameters})`;
  }

  /** Translates blocks. Failures are kept, so that the other paragraphs still show up. */
  async translate(
    blocks: readonly Block[],
    translator: Translator,
    signal: AbortSignal,
  ): Promise<BlockOutcome[]> {
    const translateSegment = async (segment: Segment): Promise<Outcome> => {
      const original = translator.describe(segment.text);
      try {
        const translation = await translator.translate(segment.text, signal);
        return { segment, parts: translation?.parts ?? original, translation };
      } catch (error) {
        return { segment, parts: original, error };
      }
    };
    return Promise.all(
      blocks.map(async (block) => ({
        block,
        outcomes: await Promise.all(block.segments.map(translateSegment)),
      })),
    );
  }

  /** Builds the content of a hover, or returns undefined if there is nothing to show. */
  render(
    results: readonly BlockOutcome[],
    { copySource, isCut, links = [] }: HoverOptions,
  ): string | undefined {
    const outcomes = results.flatMap((result) => result.outcomes);
    const translations = outcomes.flatMap(({ translation }) => translation ?? []);
    const failure = outcomes.find(({ error }) => error !== undefined);
    if (translations.length === 0 && !failure) return undefined;

    const sections: string[] = [];
    const footer = [escapeMarkdown(this.session.definition?.label ?? '')];
    if (translations.length > 0) {
      sections.push(
        joinBlocks(
          results.map(({ block, outcomes: own }) => [
            block,
            block.layout(own.map((outcome) => renderSegment(outcome, block.links))),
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
      if (translations.every(({ fromCache }) => fromCache)) {
        footer[0] += ` (${escapeMarkdown(vscode.l10n.t('cached'))})`;
      }
      footer.push(
        this.linkToCopy(
          vscode.l10n.t('Copy'),
          copySource,
          toPlainText(outcomes satisfies readonly RenderedSegment[]),
        ),
        ...links,
        `[${vscode.l10n.t('Add term')}](command:${COMMANDS.addTerm})`,
      );
    }
    if (failure) {
      const { error } = failure;
      this.log.warn(
        `Translation failed: ${error instanceof TranslationError ? `${error.kind}, ${error.message}` : describeError(error)}`,
      );
      sections.push(`⚠ ${escapeMarkdown(describeFailure(error))}`);
      if (error instanceof TranslationError && error.kind === 'auth') {
        footer.push(`[${vscode.l10n.t('Set up translation')}](command:${COMMANDS.setup})`);
      }
    }
    sections.push(`---\n\n${footer.join(' | ')}`);
    return sections.join('\n\n');
  }
}

/** Tells whether the argument of a command names a text that can be copied. */
export function isCopySource(value: unknown): value is CopySource {
  return COPY_SOURCES.some((source) => source === value);
}

/** Creates a hover whose links may run the commands of this extension, and no others. */
export function createHover(value: string, range: vscode.Range | undefined): vscode.Hover {
  const markdown = new vscode.MarkdownString(value);
  markdown.isTrusted = { enabledCommands: Object.values(COMMANDS) };
  return new vscode.Hover(markdown, range);
}

/** Creates a signal that follows the token of VS Code. Has to be disposed of afterwards. */
export function toSignal(token: vscode.CancellationToken): {
  readonly signal: AbortSignal;
  dispose(): void;
} {
  const controller = new AbortController();
  const subscription = token.onCancellationRequested(() => {
    controller.abort();
  });
  return {
    signal: controller.signal,
    dispose: () => {
      subscription.dispose();
    },
  };
}
