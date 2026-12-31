import * as vscode from 'vscode';

/** Longest content that is read. VS Code itself does not show more than this either. */
const MAX_LENGTH = 100_000;

/** Icons such as `$(git-commit)`, which are used in interfaces but not in documentation. */
const ICON = /\$\([a-z][\w-]*(?:~\w+)?\)/;

/** Links that run a command. */
const COMMAND_LINK = /\[[^\]]*\]\(command:[^)]*\)/g;

/** Most words around command links in a row of buttons, such as "Go to" of rust-analyzer. */
const MAX_BUTTON_WORDS = 2;

/** Hover of another extension. */
export interface OtherHover {
  readonly range: vscode.Range | undefined;
  /** Markdown with descriptions. Buttons and other controls are left out. */
  readonly contents: readonly string[];
}

/** Reads what other extensions, such as language servers, show at a position. */
export class OtherHoverReader {
  /** Positions that are being read. */
  private readonly active = new Set<string>();

  /**
   * Tells whether a position is being read. VS Code then asks this extension as well, and an
   * answer would start an endless loop.
   */
  isReading(document: vscode.TextDocument, position: vscode.Position): boolean {
    return this.active.has(keyOf(document, position));
  }

  /** Asks all other extensions for their hovers. */
  async read(document: vscode.TextDocument, position: vscode.Position): Promise<OtherHover[]> {
    const key = keyOf(document, position);
    this.active.add(key);
    try {
      const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
        'vscode.executeHoverProvider',
        document.uri,
        position,
      );
      return hovers.map((hover) => ({ range: hover.range, contents: readContents(hover) }));
    } finally {
      this.active.delete(key);
    }
  }
}

/** Identifies a position in a document. */
function keyOf(document: vscode.TextDocument, position: vscode.Position): string {
  return `${document.uri.toString()}#${position.line}:${position.character}`;
}

/** Returns the contents of a hover that may describe code. */
function readContents(hover: vscode.Hover): string[] {
  return hover.contents.flatMap((content) => {
    if (typeof content === 'string') return [content];
    // The command always returns Markdown, but the deprecated form is still part of the type.
    if (!(content instanceof vscode.MarkdownString)) return [];
    const { value, supportThemeIcons } = content;
    if (value.trim() === '' || value.length > MAX_LENGTH || isButtonRow(content)) return [];
    // Skip interfaces such as commit details, which may name people.
    return supportThemeIcons && ICON.test(value) ? [] : [value];
  });
}

/** Tells whether a content only offers commands, such as "Run | Debug". */
function isButtonRow({ value, isTrusted }: vscode.MarkdownString): boolean {
  const others = value.replace(COMMAND_LINK, ' ');
  return (
    isTrusted === true &&
    others !== value &&
    (others.match(/\p{L}+/gu)?.length ?? 0) <= MAX_BUTTON_WORDS
  );
}
