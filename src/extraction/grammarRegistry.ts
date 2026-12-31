import { readFile } from 'node:fs/promises';
import { createOnigScanner, createOnigString, loadWASM } from 'vscode-oniguruma';
import { parseRawGrammar, Registry, type IGrammar, type IOnigLib } from 'vscode-textmate';

/** A TextMate grammar contributed by an installed extension. */
export interface GrammarSource {
  readonly scopeName: string;
  /** Absolute path of the JSON or plist file. */
  readonly path: string;
  /** Language identifier, absent for grammars that are only embedded in others. */
  readonly language?: string | undefined;
  /** Scopes of the grammars that this one extends. */
  readonly injectTo?: readonly string[] | undefined;
}

let onigLib: Promise<IOnigLib> | undefined;

/** Loads the regular expression engine. WebAssembly can only be initialized once per process. */
function loadOnigLib(wasmPath: string): Promise<IOnigLib> {
  onigLib ??= readFile(wasmPath)
    .then((wasm) => loadWASM(wasm))
    .then(() => ({ createOnigScanner, createOnigString }));
  return onigLib;
}

/** Loads grammars on demand and resolves references between them. */
export class GrammarRegistry {
  private readonly registry: Registry;
  private readonly scopeByLanguage = new Map<string, string>();

  constructor(sources: readonly GrammarSource[], wasmPath: string) {
    const sourceByScope = new Map<string, GrammarSource>();
    const injections = new Map<string, string[]>();
    for (const source of sources) {
      sourceByScope.set(source.scopeName, source);
      if (source.language !== undefined) {
        this.scopeByLanguage.set(source.language, source.scopeName);
      }
      for (const target of source.injectTo ?? []) {
        injections.set(target, [...(injections.get(target) ?? []), source.scopeName]);
      }
    }

    this.registry = new Registry({
      onigLib: loadOnigLib(wasmPath),
      loadGrammar: async (scopeName) => {
        const path = sourceByScope.get(scopeName)?.path;
        return path === undefined ? null : parseRawGrammar(await readFile(path, 'utf8'), path);
      },
      getInjections: (scopeName) => injections.get(scopeName),
    });
  }

  /** Returns the grammar of a language, or undefined if none is installed. */
  async load(languageId: string): Promise<IGrammar | undefined> {
    const scopeName = this.scopeByLanguage.get(languageId);
    if (scopeName === undefined) return undefined;
    return (await this.registry.loadGrammar(scopeName)) ?? undefined;
  }
}
