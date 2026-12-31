import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';

/** Identifier in the form `publisher.name` from package.json. */
const EXTENSION_ID = 'sl91994.vsc-translator';

/** How long to wait for the editor to activate the extension on its own. */
const ACTIVATION_TIMEOUT_MS = 20_000;

/** Entry point called inside the extension host. Rejecting marks the run as failed. */
export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, `${EXTENSION_ID} is not installed`);

  // Do not call activate() here: the point is to verify the activation event.
  const deadline = Date.now() + ACTIVATION_TIMEOUT_MS;
  while (!extension.isActive && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(extension.isActive, 'extension was not activated after startup');
  console.log(`[integration] ${EXTENSION_ID} activated on VS Code ${vscode.version}`);
}
