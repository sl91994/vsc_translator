import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PROVIDERS } from '../../src/providers/registry';
import { COMMANDS } from '../../src/ui/commandIds';

/** Fields of package.json that these tests rely on. */
interface Manifest {
  engines: { vscode: string };
  devDependencies: Record<string, string>;
  capabilities: { untrustedWorkspaces: { restrictedConfigurations: string[] } };
  contributes: {
    commands: { command: string }[];
    configuration: { properties: Record<string, { scope: string; enum?: string[] }> };
  };
}

const ROOT = new URL('../../', import.meta.url);

/** Reads a file of the project. */
function read(path: string): string {
  return readFileSync(new URL(path, ROOT), 'utf8');
}

const manifest = JSON.parse(read('package.json')) as Manifest;
const { properties } = manifest.contributes.configuration;

describe('extension manifest', () => {
  it('type-checks against the oldest supported VS Code', () => {
    // Newer typings would allow calling APIs that are missing in that version.
    expect(manifest.engines.vscode).toBe(`^${manifest.devDependencies['@types/vscode']}`);
  });

  it('declares every command and provider', () => {
    const declared = manifest.contributes.commands.map(({ command }) => command);
    expect(declared.sort()).toEqual(Object.values(COMMANDS).sort());
    expect(properties['vscTranslator.provider']?.enum).toEqual(PROVIDERS.map(({ id }) => id));
  });

  it('does not let a project choose where texts are sent', () => {
    for (const name of [
      'provider',
      'azure.region',
      'openai.baseUrl',
      'openai.model',
      'monthlyCharLimit',
    ]) {
      expect(properties[`vscTranslator.${name}`]?.scope).toBe('application');
    }
  });

  it('does not let an untrusted project start to send everything on the screen', () => {
    expect(manifest.capabilities.untrustedWorkspaces.restrictedConfigurations).toContain(
      'vscTranslator.displayMode',
    );
  });
});

describe('Japanese texts', () => {
  it('cover the whole user interface', () => {
    const used = globSync('src/**/*.ts', { cwd: ROOT }).flatMap((path) =>
      [...read(path).matchAll(/l10n\.t\(\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)")/g)].map(
        (match) => match[1] ?? match[2] ?? '',
      ),
    );
    const translated = JSON.parse(read('l10n/bundle.l10n.ja.json')) as Record<string, string>;
    expect(used.length).toBeGreaterThan(30);
    expect([...new Set(used)].sort()).toEqual(Object.keys(translated).sort());
  });

  it('cover the manifest', () => {
    const [english, japanese] = ['package.nls.json', 'package.nls.ja.json'].map(
      (path) => JSON.parse(read(path)) as Record<string, string>,
    );
    const placeholders = [...read('package.json').matchAll(/"%([\w.]+)%"/g)].map(
      (match) => match[1],
    );
    expect(Object.keys(english ?? {}).sort()).toEqual([...new Set(placeholders)].sort());
    expect(Object.keys(japanese ?? {})).toEqual(Object.keys(english ?? {}));
  });
});
