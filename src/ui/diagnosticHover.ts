import * as vscode from 'vscode';
import type { TranslationCache } from '../cache/translationCache';
import type { Session } from '../config/session';
import { isExcluded, readDocumentSettings } from '../config/settings';
import { Translator } from '../translation/translator';
import { limitLength } from './documentation';
import { createHover, toSignal, type HoverWriter } from './hoverContent';
import type { OtherHoverReader } from './otherHovers';
import {
  readCode,
  toOriginalText,
  toProblemBlock,
  type Problem,
  type ProblemBlock,
} from './problem';

/** Longest line of code in which names are looked up. Longer ones are generated. */
const MAX_LINE_LENGTH = 1_000;

/** Problem together with what is needed to translate it. */
interface Item {
  readonly problem: Problem;
  readonly block: ProblemBlock;
  readonly translator: Translator;
}

/** Shows translations of the errors and warnings at a position, below the original messages. */
export class DiagnosticHoverProvider implements vscode.HoverProvider {
  constructor(
    private readonly session: Session,
    private readonly cache: TranslationCache,
    private readonly otherHovers: OtherHoverReader,
    private readonly writer: HoverWriter,
  ) {}

  async provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
    token: vscode.CancellationToken,
  ): Promise<vscode.Hover | undefined> {
    if (this.otherHovers.isReading(document, position)) return undefined;
    const { enabled, diagnostics, targetLanguage, glossary } = readDocumentSettings(document);
    const { scheduler } = this.session;
    if (!enabled || !diagnostics || !scheduler || isExcluded(document)) return undefined;

    const found = findDiagnostics(document, position);
    const items = found.flatMap((diagnostic): Item[] => {
      const problem = toProblem(diagnostic);
      const block = toProblemBlock(problem);
      if (!block) return [];
      const names = namesAt(document, diagnostic.range);
      const translator = new Translator(scheduler, this.cache, targetLanguage, glossary, {
        message: { names },
      });
      return [{ problem, block, translator }];
    });
    const { blocks, isCut } = limitLength(items.map(({ block }) => block));
    const shown = items
      .slice(0, blocks.length)
      // The notes alone make no sense, for example if the message is in the right language.
      .filter(({ block, translator }) =>
        block.statements.some((text) => translator.isTranslatable(text)),
      );
    if (shown.length === 0 || token.isCancellationRequested) return undefined;

    const cancellation = toSignal(token);
    try {
      const results = await Promise.all(
        shown.map(({ block, translator }) =>
          this.writer.translate([block], translator, cancellation.signal),
        ),
      );
      if (cancellation.signal.aborted) return undefined;
      const original = shown.map(({ problem }) => toOriginalText(problem)).join('\n\n');
      const content = this.writer.render(results.flat(), {
        copySource: 'problem',
        isCut,
        links: [
          this.writer.linkToCopy(vscode.l10n.t('Copy original'), 'originalProblem', original),
        ],
      });
      return content === undefined ? undefined : createHover(content, found[0]?.range);
    } finally {
      cancellation.dispose();
    }
  }
}

/**
 * Returns the problems at a position, with the most severe ones first. The same message may be
 * reported for a macro call and for the exact place in it. Only the latter is kept then, since
 * it has the helpful notes.
 */
function findDiagnostics(
  document: vscode.TextDocument,
  position: vscode.Position,
): vscode.Diagnostic[] {
  /** Returns the number of characters in a range. */
  const lengthOf = ({ start, end }: vscode.Range): number =>
    document.offsetAt(end) - document.offsetAt(start);
  const found = vscode.languages
    .getDiagnostics(document.uri)
    .filter(({ range }) => isMarkedAt(document, range, position))
    .sort((a, b) => a.severity - b.severity || lengthOf(a.range) - lengthOf(b.range));
  const unique = new Map<string, vscode.Diagnostic>();
  for (const diagnostic of found) {
    const key = toOriginalText(toProblem(diagnostic));
    if (!unique.has(key)) unique.set(key, diagnostic);
  }
  return [...unique.values()];
}

/** Tells whether VS Code shows a problem when the user points at a position. */
function isMarkedAt(
  document: vscode.TextDocument,
  range: vscode.Range,
  position: vscode.Position,
): boolean {
  // VS Code underlines the whole word if the range is empty.
  const marked = range.isEmpty ? (document.getWordRangeAtPosition(range.start) ?? range) : range;
  return marked.contains(position) && (marked.isEmpty || position.isBefore(marked.end));
}

/** Converts a diagnostic of VS Code. */
function toProblem(diagnostic: vscode.Diagnostic): Problem {
  const { message, source, code, relatedInformation } = diagnostic;
  const { value, target } = typeof code === 'object' ? code : { value: code, target: undefined };
  // Not part of the API, but language clients keep what their server has sent.
  const { data } = diagnostic as { data?: { rendered?: unknown } | null };
  const output = typeof data?.rendered === 'string' ? data.rendered : undefined;
  return {
    message,
    source,
    ...readCode(value, target?.toString(), output),
    related: (relatedInformation ?? []).map(({ message: note, location: { uri, range } }) => {
      const line = range.start.line + 1;
      const column = range.start.character + 1;
      return {
        message: note,
        label: `${uri.path.split('/').at(-1) ?? ''}(${line}, ${column})`,
        target: uri.with({ fragment: `L${line},${column}` }).toString(),
      };
    }),
  };
}

/** Returns the names in the code of a problem: the marked one, and the types on its line. */
function namesAt(document: vscode.TextDocument, range: vscode.Range): string[] {
  const line = document.lineAt(Math.min(range.start.line, document.lineCount - 1)).text;
  if (line.length > MAX_LINE_LENGTH) return [];
  const marked = range.isSingleLine ? document.getText(range) : '';
  const names: string[] = line.match(/(?<![\w$])[A-Z][\w$]*/g) ?? [];
  if (/^[A-Za-z_$][\w$]*$/.test(marked)) names.push(marked);
  return [...new Set(names)];
}
