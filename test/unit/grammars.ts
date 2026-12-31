import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { grammars } from 'tm-grammars';
import { GrammarRegistry, type GrammarSource } from '../../src/extraction/grammarRegistry';

/** Registry with the grammars of the `tm-grammars` package, independent of any editor. */
export const testRegistry = new GrammarRegistry(
  grammars.map((info): GrammarSource => ({
    scopeName: info.scopeName,
    language: info.name,
    path: fileURLToPath(import.meta.resolve(`tm-grammars/grammars/${info.name}.json`)),
  })),
  createRequire(import.meta.url).resolve('vscode-oniguruma/release/onig.wasm'),
);
