import { TranslationError, type FailureKind } from '../translation/errors';
import type { Fetch } from './types';

/** Chooses the failure kind for a status, or returns undefined to use the default. */
type Classify = (status: number, body: unknown) => FailureKind | undefined;

/** Sends JSON and returns the parsed answer. All failures become a `TranslationError`. */
export async function postJson(
  fetch: Fetch,
  url: string,
  init: { headers: Record<string, string>; body: unknown; signal: AbortSignal },
  classify: Classify,
): Promise<unknown> {
  let response: Response;
  let body: unknown;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...init.headers },
      body: JSON.stringify(init.body),
      signal: init.signal,
      // A redirect could carry the API key to another host.
      redirect: 'error',
    });
    body = await response.json().catch(() => undefined);
  } catch (error) {
    // The cause holds the reason, such as ENOTFOUND, whereas the message is always the same.
    const cause = (error as { cause?: { code?: unknown } }).cause?.code;
    const reason = typeof cause === 'string' ? cause : error instanceof Error ? error.name : '';
    throw new TranslationError('network', `request failed (${reason})`);
  }
  if (response.ok) return body;

  const { status, headers } = response;
  throw new TranslationError(
    classify(status, body) ?? classifyStatus(status),
    `service answered with status ${status}`,
    parseRetryAfter(headers.get('retry-after')),
  );
}

/** Maps a status to the kind that most services mean by it. */
function classifyStatus(status: number): FailureKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return 'rateLimited';
  if (status === 408 || status >= 500) return 'server';
  return 'invalidRequest';
}

/** Parses a `Retry-After` header, which holds either seconds or a date. */
function parseRetryAfter(value: string | null): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  const milliseconds = Number.isNaN(seconds) ? Date.parse(value) - Date.now() : seconds * 1000;
  return Number.isNaN(milliseconds) ? undefined : Math.max(0, milliseconds);
}

/** Checks that an answer holds one string per text. */
export function expectTexts(texts: readonly unknown[], expected: number): string[] {
  const valid = texts.filter((text) => typeof text === 'string');
  if (valid.length !== expected || texts.length !== expected) {
    throw new TranslationError('server', 'service answered in an unexpected format');
  }
  return valid;
}
