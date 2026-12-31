import type { MarkupStyle } from '../protection/markup';

/** Texts to translate in one request. */
export interface TranslateRequest {
  /** Texts with protected terms marked in the provider's markup style. */
  readonly texts: readonly string[];
  /** Lower-case language tag such as `ja` or `zh-hans`. */
  readonly targetLanguage: string;
}

/** Limits and traits the shared pipeline needs to drive a provider. */
export interface ProviderCapabilities {
  /** How protected terms are marked in the request text. */
  readonly markup: MarkupStyle;
  readonly maxItemsPerRequest: number;
  readonly maxCharsPerRequest: number;
  /** Free monthly allowance, or undefined when there is no quota. */
  readonly monthlyCharLimit?: number;
}

/** Adapter for a single translation backend. */
export interface TranslationProvider {
  readonly id: string;
  readonly capabilities: ProviderCapabilities;
  /**
   * Performs exactly one request and returns one answer per text, in the same order.
   * Must not retry, cache or throttle, and must fail with a `TranslationError`.
   */
  translate(request: TranslateRequest, signal: AbortSignal): Promise<string[]>;
}

/** Network access. Replaced in tests so that no real service is called. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** What a user has to enter to use a provider. */
export interface Credentials {
  readonly apiKey: string;
  /** Region of the resource. Only some services need it. */
  readonly region: string;
}

/** Entry in the list of available providers. */
export interface ProviderDefinition {
  readonly id: string;
  readonly label: string;
  readonly needsRegion: boolean;
  /** Page that explains how to get an API key. */
  readonly signUpUrl: string;
  create(credentials: Credentials, fetch: Fetch): TranslationProvider;
}
