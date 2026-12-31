import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'jsonc-parser';
import * as vscode from 'vscode';
import type { GrammarSource } from '../extraction/grammarRegistry';
import type { CommentRules } from '../extraction/markerAnalyzer';

/** The parts of an extension's package.json that describe languages. */
interface LanguageManifest {
  readonly contributes?: {
    readonly grammars?: readonly {
      readonly language?: string;
      readonly scopeName: string;
      readonly path: string;
      readonly injectTo?: readonly string[];
    }[];
    readonly languages?: readonly { readonly id: string; readonly configuration?: string }[];
  };
}

/** The part of a language-configuration.json that describes comments. */
interface LanguageConfiguration {
  readonly comments?: {
    readonly lineComment?: string | { readonly comment?: string } | null;
    readonly blockComment?: readonly [string, string] | null;
  };
}

/** Lists the grammars of all installed extensions. */
export function collectGrammars(): GrammarSource[] {
  return vscode.extensions.all.flatMap((extension) => {
    const { contributes } = extension.packageJSON as LanguageManifest;
    return (contributes?.grammars ?? []).map((grammar) => ({
      scopeName: grammar.scopeName,
      path: join(extension.extensionPath, grammar.path),
      language: grammar.language,
      injectTo: grammar.injectTo,
    }));
  });
}

/** Reads the comment markers of a language from the extension that defines it. */
export async function loadCommentRules(languageId: string): Promise<CommentRules | undefined> {
  for (const extension of vscode.extensions.all) {
    const { contributes } = extension.packageJSON as LanguageManifest;
    for (const { id, configuration } of contributes?.languages ?? []) {
      if (id !== languageId || configuration === undefined) continue;
      const content = await readFile(join(extension.extensionPath, configuration), 'utf8');
      const { comments } = (parse(content) ?? {}) as LanguageConfiguration;
      const line = comments?.lineComment;
      const marker = typeof line === 'string' ? line : line?.comment;
      const block = comments?.blockComment;
      if (marker || block) {
        return { line: marker ? [marker.trim()] : [], block: block ? [block] : [] };
      }
    }
  }
  return undefined;
}
