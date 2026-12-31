import * as vscode from 'vscode';

/** Name shown in the Output panel. */
const OUTPUT_CHANNEL_NAME = 'VSC Translator';

/** Called by VS Code once the extension is activated. Wires up all components. */
export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME, { log: true });
  context.subscriptions.push(log);
  log.info('Extension activated.');
}
