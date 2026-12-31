/** Reason why a translation failed. */
export type FailureKind =
  /** The API key is missing, wrong or not allowed to translate. */
  | 'auth'
  /** The service reports that its allowance is used up. */
  | 'quota'
  /** The monthly limit of this extension is reached. */
  | 'budget'
  | 'rateLimited'
  | 'network'
  | 'server'
  | 'invalidRequest'
  /** The address or the model does not exist. */
  | 'notFound';

/**
 * Failure that the shared pipeline knows how to handle. Messages end up in the log, so they
 * must not contain keys, source text or translations.
 */
export class TranslationError extends Error {
  override readonly name = 'TranslationError';

  constructor(
    readonly kind: FailureKind,
    message: string,
    /** Delay requested by the service. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}
