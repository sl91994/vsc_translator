import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['dist/', 'out/', 'coverage/', 'test/fixtures/']),
  js.configs.recommended,
  {
    files: ['**/*.ts', '**/*.mts'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: { parserOptions: { projectService: true } },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly' } },
  },
  {
    // Only the outer layers may touch the editor API, so that everything else can be
    // unit tested without launching VS Code (see "アーキテクチャ" in DESIGN.md).
    files: ['src/**/*.ts'],
    ignores: ['src/extension.ts', 'src/ui/**', 'src/config/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        { name: 'vscode', message: 'Only extension.ts, ui/ and config/ may import vscode.' },
      ],
    },
  },
);
