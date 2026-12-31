import * as vscode from 'vscode';
import type { TranslationCache } from '../cache/translationCache';
import { findProvider } from '../providers/registry';
import type { Credentials, Fetch, ProviderDefinition } from '../providers/types';
import { Scheduler } from '../translation/scheduler';
import { UsageTracker } from '../translation/usage';
import type { ApiKeys } from './apiKeys';
import { readServiceSettings, SECTION } from './settings';

/** Characters sent this month and how many are allowed. */
export interface Usage {
  readonly used: number;
  readonly limit: number | undefined;
}

/** Holds the connection to the service that is currently selected. */
export class Session implements vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  private readonly subscriptions: vscode.Disposable[];
  private current:
    { scheduler: Scheduler; usage: UsageTracker; limit: number | undefined } | undefined;
  /** Settings that `current` was created with, to recognize changes. */
  private fingerprint = '';

  /** Fires after the service or its settings changed. */
  readonly onDidChange = this.changed.event;

  constructor(
    private readonly apiKeys: ApiKeys,
    private readonly cache: TranslationCache,
    private readonly usageDirectory: string,
    private readonly fetch: Fetch,
    private readonly log: vscode.LogOutputChannel,
  ) {
    this.subscriptions = [
      this.changed,
      apiKeys.onDidChange(() => this.reload()),
      vscode.workspace.onDidChangeConfiguration((event) =>
        event.affectsConfiguration(SECTION) ? this.reload() : undefined,
      ),
    ];
  }

  /** Path to the service, or undefined while no API key is set. */
  get scheduler(): Scheduler | undefined {
    return this.current?.scheduler;
  }

  /** The selected service, even if it is not set up yet. */
  get definition(): ProviderDefinition | undefined {
    return findProvider(readServiceSettings().providerId);
  }

  /** Applies the current settings. Limits and queues are kept if the service did not change. */
  async reload(): Promise<void> {
    const { region, monthlyCharLimit } = readServiceSettings();
    const { definition } = this;
    const apiKey = definition && (await this.apiKeys.get(definition.id));
    const fingerprint = JSON.stringify([definition?.id, apiKey, region, monthlyCharLimit]);
    if (fingerprint !== this.fingerprint) {
      this.fingerprint = fingerprint;
      this.current =
        definition && apiKey
          ? this.connect(definition, { apiKey, region }, monthlyCharLimit)
          : undefined;
      this.log.info(
        this.current ? `Using ${definition?.id ?? ''}.` : 'No translation service is set up.',
      );
    }
    this.changed.fire();
  }

  /** Sends a short text to check credentials. Fails with a `TranslationError`. */
  async verify(
    definition: ProviderDefinition,
    credentials: Credentials,
    targetLanguage: string,
  ): Promise<string> {
    const { scheduler } = this.connect(definition, credentials, undefined);
    const text = targetLanguage === 'en' ? 'Bonjour le monde' : 'Hello, world!';
    return scheduler.submit('verify', text, targetLanguage, AbortSignal.timeout(20_000));
  }

  /** Returns the usage of the selected service. */
  async usage(): Promise<Usage | undefined> {
    return this.current && { used: await this.current.usage.total(), limit: this.current.limit };
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
  }

  /** Creates everything that is needed to use a service. */
  private connect(
    definition: ProviderDefinition,
    credentials: Credentials,
    monthlyCharLimit: number | undefined,
  ): NonNullable<Session['current']> {
    const provider = definition.create(credentials, this.fetch);
    const usage = new UsageTracker(this.usageDirectory, definition.id, (error) => {
      this.log.warn(`Usage could not be saved: ${describeError(error)}`);
    });
    const limit = monthlyCharLimit ?? provider.capabilities.monthlyCharLimit;
    const store = (key: string, answer: string): Promise<void> =>
      key === 'verify' ? Promise.resolve() : this.cache.set(key, answer);
    return { scheduler: new Scheduler(provider, usage, store, limit), usage, limit };
  }
}

/** Describes an error of the file system without revealing file contents. */
export function describeError(error: unknown): string {
  const { code } = error as NodeJS.ErrnoException;
  return code ?? (error instanceof Error ? error.name : 'unknown error');
}
