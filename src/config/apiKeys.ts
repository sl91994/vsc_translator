import type * as vscode from 'vscode';

/** Prefix of the entries in the secret storage. */
const PREFIX = 'vscTranslator.apiKey.';

/** Keeps API keys in the secret storage of VS Code, never in settings or files. */
export class ApiKeys {
  /** Fires when a key was changed in any window. */
  readonly onDidChange: vscode.SecretStorage['onDidChange'];

  constructor(private readonly secrets: vscode.SecretStorage) {
    this.onDidChange = secrets.onDidChange;
  }

  async get(providerId: string): Promise<string | undefined> {
    return this.secrets.get(PREFIX + providerId);
  }

  async set(providerId: string, apiKey: string): Promise<void> {
    await this.secrets.store(PREFIX + providerId, apiKey);
  }

  async delete(providerId: string): Promise<void> {
    await this.secrets.delete(PREFIX + providerId);
  }
}
