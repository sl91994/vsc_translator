import { TranslationError } from './errors';

/** Limits how much may be used per unit of time, while allowing short bursts. */
export class TokenBucket {
  private available: number;
  private updatedAt = Date.now();

  constructor(
    private readonly capacity: number,
    private readonly refillPerMs: number,
  ) {
    this.available = capacity;
  }

  /** Returns how long to wait until the amount is available, or 0 if it already is. */
  waitFor(amount: number): number {
    const now = Date.now();
    this.available = Math.min(
      this.capacity,
      this.available + (now - this.updatedAt) * this.refillPerMs,
    );
    this.updatedAt = now;
    // More than the capacity never becomes available, so a full bucket has to do.
    const missing = Math.min(amount, this.capacity) - this.available;
    return missing <= 0 ? 0 : Math.ceil(missing / this.refillPerMs);
  }

  /** Uses up an amount. Call this only after `waitFor` returned 0. */
  take(amount: number): void {
    this.available -= Math.min(amount, this.capacity);
  }
}

/** Failures in a row after which sending is paused. */
const MAX_CONSECUTIVE_FAILURES = 5;

/** Length of that pause. */
const PAUSE_MS = 5 * 60 * 1000;

/** Stops sending while a service cannot be used, instead of failing again and again. */
export class CircuitBreaker {
  private consecutiveFailures = 0;
  private blocked: { readonly error: TranslationError; readonly until: number } | undefined;

  /** Returns the reason why nothing may be sent at the moment, if any. */
  check(): TranslationError | undefined {
    if (this.blocked && Date.now() >= this.blocked.until) this.blocked = undefined;
    return this.blocked?.error;
  }

  recordSuccess(): void {
    this.consecutiveFailures = 0;
  }

  recordFailure(error: TranslationError): void {
    this.consecutiveFailures++;
    let until = 0;
    if (error.kind === 'auth') {
      // Changing the key creates a new breaker.
      until = Infinity;
    } else if (error.kind === 'quota') {
      until = startOfNextMonth();
    } else if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      until = Date.now() + PAUSE_MS;
    }
    until = Math.max(until, Date.now() + (error.retryAfterMs ?? 0));
    if (until > Date.now()) this.blocked = { error, until };
  }
}

/** Returns the time at which monthly allowances start over. */
function startOfNextMonth(): number {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime();
}
