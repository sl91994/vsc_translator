// Launches an editor with the extension loaded and runs the bundled integration tests in it.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runTests } from '@vscode/test-electron';

const vscodeExecutablePath = process.env.VSCODE_EXECUTABLE;
if (!vscodeExecutablePath) {
  console.error('VSCODE_EXECUTABLE is not set. Run this inside `nix develop .#integration`.');
  process.exit(1);
}

// When started from a VS Code terminal, these would make the new editor talk to the running one.
for (const name of Object.keys(process.env)) {
  if (name.startsWith('VSCODE_') || name === 'ELECTRON_RUN_AS_NODE') delete process.env[name];
}

// A throwaway profile keeps the user's own settings and extensions out of the test.
const profile = await mkdtemp(join(tmpdir(), 'vsct-'));
try {
  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath: resolve('.'),
    extensionTestsPath: resolve('out/integration/index.js'),
    launchArgs: [
      `--user-data-dir=${join(profile, 'data')}`,
      `--extensions-dir=${join(profile, 'extensions')}`,
      '--disable-workspace-trust',
      // There is no system keyring on a CI machine.
      '--use-inmemory-secretstorage',
    ],
  });
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await rm(profile, { recursive: true, force: true });
}
