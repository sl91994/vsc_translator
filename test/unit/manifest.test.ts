import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Fields of package.json that these tests rely on. */
interface Manifest {
  engines: { vscode: string };
  devDependencies: Record<string, string>;
}

const manifest = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as Manifest;

describe('extension manifest', () => {
  it('type-checks against the oldest supported VS Code', () => {
    // Newer typings would allow calling APIs that are missing in that version.
    expect(manifest.engines.vscode).toBe(`^${manifest.devDependencies['@types/vscode']}`);
  });
});
