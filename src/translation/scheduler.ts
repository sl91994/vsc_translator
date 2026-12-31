import type { Languages, TranslationProvider } from '../providers/types';
import { TranslationError } from './errors';
import { CircuitBreaker, TokenBucket } from './limits';
import type { UsageCounter } from './usage';

/** How long to collect texts before sending them together. */
const BATCH_WINDOW_MS = 50;

/** Requests per second, which is also the largest burst. */
const REQUESTS_PER_SECOND = 2;

/** Characters per minute. The free tier of Azure asks for no more than about 33,300. */
const CHARS_PER_MINUTE = 30_000;

/** Requests that may be running at the same time. */
const MAX_CONCURRENT_REQUESTS = 2;

/** Time after which a request counts as failed. */
const REQUEST_TIMEOUT_MS = 15_000;

/** Further attempts after a temporary failure. */
const MAX_RETRIES = 3;

/** Delay before the first retry. Doubles with each further one. */
const FIRST_RETRY_DELAY_MS = 1_000;

/** Longest delay requested by a service that is waited for. Longer ones fail at once. */
const MAX_RETRY_AFTER_MS = 10_000;

/** How long a failed text is not sent again. */
const FAILURE_MEMORY_MS = 60_000;

/**
 * Share of the monthly limit that texts may use up without the user pointing at them. The
 * rest is kept for hovers.
 */
export const BACKGROUND_SHARE = 0.9;

/** Failures that may go away by themselves. */
const TEMPORARY_FAILURES = new Set(['rateLimited', 'network', 'server']);

/** Text waiting for its answer, possibly on behalf of several callers. */
interface Job {
  readonly key: string;
  readonly text: string;
  readonly languages: Languages;
  readonly characters: number;
  readonly answer: Promise<string>;
  readonly resolve: (answer: string) => void;
  readonly reject: (error: unknown) => void;
  /** Callers that still want the answer. */
  waiting: number;
  /** Whether the user did not ask for this text in particular. */
  isBackground: boolean;
}

/**
 * The only path to a provider. Merges equal texts, sends them in batches, and enforces all
 * limits so that neither the service nor the user's allowance is strained.
 */
export class Scheduler {
  /** Jobs that are queued or being sent, by key. */
  private readonly jobs = new Map<string, Job>();
  private queue: Job[] = [];
  private readonly failures = new Map<string, { error: TranslationError; until: number }>();
  private readonly requests = new TokenBucket(REQUESTS_PER_SECOND, REQUESTS_PER_SECOND / 1000);
  private readonly characters = new TokenBucket(CHARS_PER_MINUTE, CHARS_PER_MINUTE / 60_000);
  private readonly breaker = new CircuitBreaker();
  private activeRequests = 0;
  /** Characters of running requests, which the usage counter does not include yet. */
  private activeCharacters = 0;
  private timer: NodeJS.Timeout | undefined;

  /**
   * @param store Keeps an answer. Called even if all callers gave up after it was sent.
   * @param monthlyCharLimit Overrides the allowance of the provider.
   */
  constructor(
    readonly provider: TranslationProvider,
    private readonly usage: UsageCounter,
    private readonly store: (key: string, answer: string) => Promise<void>,
    private readonly monthlyCharLimit = provider.capabilities.monthlyCharLimit ?? Infinity,
  ) {}

  /**
   * Translates a text. Calls with the same key share one request.
   *
   * @param key Identifies the text and everything that affects its translation.
   * @param signal Gives up waiting. The text is not sent if nobody else waits for it.
   * @param isBackground Lets all other texts go first, and stops before the limit is reached.
   */
  async submit(
    key: string,
    text: string,
    languages: Languages,
    signal: AbortSignal,
    isBackground = false,
  ): Promise<string> {
    signal.throwIfAborted();
    let job = this.jobs.get(key);
    if (!job) {
      const error = this.recentFailure(key) ?? this.breaker.check();
      if (error) throw error;
      job = this.createJob(key, text, languages, isBackground);
      this.jobs.set(key, job);
      this.queue.push(job);
      this.schedule(BATCH_WINDOW_MS);
    }
    job.isBackground &&= isBackground;
    return this.waitFor(job, signal);
  }

  /** Waits for a job, dropping it if the last caller gives up before it was sent. */
  private async waitFor(job: Job, signal: AbortSignal): Promise<string> {
    job.waiting++;
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        reject(signal.reason as Error);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      return await Promise.race([job.answer, aborted]);
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort);
      job.waiting--;
      if (job.waiting === 0 && this.queue.includes(job)) {
        this.queue = this.queue.filter((other) => other !== job);
        this.jobs.delete(job.key);
      }
    }
  }

  /** Creates a job that nobody waits for yet. */
  private createJob(key: string, text: string, languages: Languages, isBackground: boolean): Job {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    // Callers may all have given up, in which case nobody handles the failure.
    promise.catch(() => undefined);
    return {
      key,
      text,
      languages,
      characters: [...text].length,
      answer: promise,
      resolve,
      reject,
      waiting: 0,
      isBackground,
    };
  }

  /** Returns the error of a text that failed a short time ago. */
  private recentFailure(key: string): TranslationError | undefined {
    const failure = this.failures.get(key);
    if (failure && Date.now() < failure.until) return failure.error;
    this.failures.delete(key);
    return undefined;
  }

  /** Makes sure that the queue is looked at after a delay. */
  private schedule(delay: number): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.sendNext();
    }, delay);
  }

  /** Sends the next batch if the limits allow it, and otherwise tries again later. */
  private sendNext(): void {
    if (this.queue.length === 0 || this.activeRequests >= MAX_CONCURRENT_REQUESTS) return;
    const batch = this.nextBatch();
    const characters = sumCharacters(batch);
    const wait = Math.max(this.requests.waitFor(1), this.characters.waitFor(characters));
    if (wait > 0) {
      this.schedule(wait);
      return;
    }
    this.requests.take(1);
    this.characters.take(characters);
    this.queue = this.queue.filter((job) => !batch.includes(job));
    void this.send(batch, characters);
    if (this.queue.length > 0) this.schedule(0);
  }

  /** Selects the oldest jobs that fit into one request. Background jobs go last. */
  private nextBatch(): Job[] {
    const { maxItemsPerRequest, maxCharsPerRequest } = this.provider.capabilities;
    const first = this.queue.find((job) => !job.isBackground) ?? this.queue[0];
    const batch: Job[] = [];
    let characters = 0;
    for (const job of this.queue) {
      if (job.languages.targetLanguage !== first?.languages.targetLanguage) continue;
      if (job.languages.sourceLanguage !== first.languages.sourceLanguage) continue;
      // Kept apart, because different limits apply to them.
      if (job.isBackground !== first.isBackground) continue;
      characters += job.characters;
      if (batch.length > 0 && characters > maxCharsPerRequest) break;
      batch.push(job);
      if (batch.length === maxItemsPerRequest) break;
    }
    return batch;
  }

  /** Sends a batch and settles its jobs. Never rejects. */
  private async send(batch: readonly Job[], characters: number): Promise<void> {
    this.activeRequests++;
    this.activeCharacters += characters;
    try {
      const answers = await this.requestWithRetries(batch, characters);
      batch.forEach((job, index) => {
        const answer = answers[index] ?? '';
        void this.store(job.key, answer);
        job.resolve(answer);
      });
    } catch (error) {
      const failure =
        error instanceof TranslationError
          ? error
          : new TranslationError('server', 'unexpected failure');
      for (const job of batch) {
        // The limit for background jobs must not keep the user from pointing at the same text.
        if (!(failure.kind === 'budget' && job.isBackground)) {
          this.failures.set(job.key, { error: failure, until: Date.now() + FAILURE_MEMORY_MS });
        }
        job.reject(failure);
      }
    } finally {
      for (const job of batch) this.jobs.delete(job.key);
      this.activeRequests--;
      this.activeCharacters -= characters;
      this.schedule(0);
    }
  }

  /** Performs a request, repeating it after temporary failures. */
  private async requestWithRetries(batch: readonly Job[], characters: number): Promise<string[]> {
    const request = {
      texts: batch.map((job) => job.text),
      ...(batch[0]?.languages ?? { targetLanguage: '' }),
    };
    for (let attempt = 0; ; attempt++) {
      const blocked = this.breaker.check();
      if (blocked) throw blocked;
      const share = batch.every((job) => job.isBackground) ? BACKGROUND_SHARE : 1;
      const limit = this.monthlyCharLimit * share;
      if ((await this.usage.total()) + this.activeCharacters > limit) {
        throw new TranslationError('budget', 'monthly limit reached');
      }
      try {
        const answers = await this.provider.translate(
          request,
          AbortSignal.timeout(this.provider.capabilities.requestTimeoutMs ?? REQUEST_TIMEOUT_MS),
        );
        this.breaker.recordSuccess();
        await this.usage.record(characters);
        return answers;
      } catch (error) {
        if (!(error instanceof TranslationError)) throw error;
        const delay = error.retryAfterMs ?? FIRST_RETRY_DELAY_MS * 2 ** attempt;
        const canRetry =
          TEMPORARY_FAILURES.has(error.kind) &&
          attempt < MAX_RETRIES &&
          delay <= MAX_RETRY_AFTER_MS &&
          batch.some((job) => job.waiting > 0);
        // A delay that is waited for here must not block other texts for even longer.
        this.breaker.recordFailure(
          canRetry ? new TranslationError(error.kind, error.message) : error,
        );
        if (!canRetry) throw error;
        await sleep(delay);
        // Retries count towards the limits like any other request.
        for (;;) {
          const wait = Math.max(this.requests.waitFor(1), this.characters.waitFor(characters));
          if (wait === 0) break;
          await sleep(wait);
        }
        this.requests.take(1);
        this.characters.take(characters);
      }
    }
  }
}

/** Adds up the characters of several jobs. */
function sumCharacters(jobs: readonly Job[]): number {
  return jobs.reduce((sum, job) => sum + job.characters, 0);
}

/** Resolves after a delay. */
function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
