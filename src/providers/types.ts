import type { MarkupStyle } from '../protection/markup';

/** Languages of a translation, as lower-case tags such as `ja` or `zh-hans`. */
export interface Languages {
  readonly targetLanguage: string;
  /** Only given if it is certain. Otherwise the service has to detect it. */
  readonly sourceLanguage?: string | undefined;
}

/** Texts to translate in one request. */
export interface TranslateRequest extends Languages {
  /** Texts with protected terms marked in the provider's markup style. */
  readonly texts: readonly string[];
}

/** Limits and traits the shared pipeline needs to drive a provider. */
export interface ProviderCapabilities {
  /** How protected terms are marked in the request text. */
  readonly markup: MarkupStyle;
  readonly maxItemsPerRequest: number;
  readonly maxCharsPerRequest: number;
  /** Free monthly allowance, or undefined when there is no quota. */
  readonly monthlyCharLimit?: number;
  /** Time after which a request counts as failed, if the service needs longer than usual. */
  readonly requestTimeoutMs?: number;
}

/** Adapter for a single translation backend. */
export interface TranslationProvider {
  /** Names the service and everything else that changes its answers. Part of the cache key. */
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
  /** Address and model. Only services that the user runs or chooses need them. */
  readonly baseUrl: string;
  readonly model: string;
}

/** Entry in the list of available providers. */
export interface ProviderDefinition {
  readonly id: string;
  readonly label: string;
  readonly needsRegion: boolean;
  /** Whether the user chooses the address and model. An API key is optional then. */
  readonly isSelfHosted: boolean;
  /** Page that explains how to get an API key. */
  readonly signUpUrl: string;
  create(credentials: Credentials, fetch: Fetch): TranslationProvider;
}
