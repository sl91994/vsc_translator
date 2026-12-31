import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslateRequest } from '../../src/providers/types';
import { TranslationError } from '../../src/translation/errors';
import { Scheduler } from '../../src/translation/scheduler';
import { Translator } from '../../src/translation/translator';

const never = new AbortController().signal;

/** Creates a scheduler with a fake provider that answers with upper-case text. */
function setUp(options: { maxItems?: number; limit?: number; used?: number } = {}) {
  let used = options.used ?? 0;
  const translate = vi.fn((request: TranslateRequest) =>
    Promise.resolve(request.texts.map((text) => text.toUpperCase())),
  );
  const stored = new Map<string, string>();
  const scheduler = new Scheduler(
    {
      id: 'fake',
      capabilities: {
        markup: 'html',
        maxItemsPerRequest: options.maxItems ?? 10,
        maxCharsPerRequest: 1000,
      },
      translate,
    },
    {
      total: () => Promise.resolve(used),
      record: (characters) => {
        used += characters;
        return Promise.resolve();
      },
    },
    (key, answer) => {
      stored.set(key, answer);
      return Promise.resolve();
    },
    options.limit,
  );
  const submit = (text: string, signal = never, isBackground = false): Promise<string> =>
    scheduler.submit(text, text, { targetLanguage: 'ja' }, signal, isBackground);
  return { scheduler, translate, stored, submit, used: () => used };
}

/** Turns a promise into its result or error, so that failures can be awaited later. */
function settle(promise: Promise<unknown>): Promise<unknown> {
  return promise.catch((error: unknown) => error);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Scheduler', () => {
  it('sends the same text once, no matter how many callers ask for it', async () => {
    const { submit, translate } = setUp();
    const answers = Promise.all(Array.from({ length: 10 }, () => submit('a')));
    await vi.runAllTimersAsync();
    expect(await answers).toEqual(Array(10).fill('A'));
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('sends different texts together', async () => {
    const { submit, translate, used } = setUp();
    const answers = Promise.all([submit('a'), submit('bb')]);
    await vi.runAllTimersAsync();
    expect(await answers).toEqual(['A', 'BB']);
    expect(translate.mock.calls.map(([request]) => request.texts)).toEqual([['a', 'bb']]);
    expect(used()).toBe(3);
  });

  it('never exceeds the request rate', async () => {
    const { submit, translate } = setUp({ maxItems: 1 });
    const times: number[] = [];
    translate.mockImplementation(({ texts }) => {
      times.push(Date.now());
      return Promise.resolve([...texts]);
    });
    const answers = Promise.all(Array.from({ length: 12 }, (_, index) => submit(`t${index}`)));
    await vi.runAllTimersAsync();
    await answers;
    expect(times).toHaveLength(12);
    // After a burst of two, there are at least 500 ms per request.
    times.slice(2).forEach((time, index) => {
      expect(time - (times[0] ?? 0)).toBeGreaterThanOrEqual((index + 1) * 500 - 1);
    });
  });

  it('never exceeds the character rate', async () => {
    const { submit, translate } = setUp({ maxItems: 1 });
    const start = Date.now();
    const answers = Promise.all(
      Array.from({ length: 40 }, (_, index) => submit(`${index}`.padEnd(1000, 'x'))),
    );
    await vi.runAllTimersAsync();
    await answers;
    expect(translate).toHaveBeenCalledTimes(40);
    // 30,000 characters are available at once and the other 10,000 take 20 seconds.
    expect(Date.now() - start).toBeGreaterThanOrEqual(19_900);
  });

  it('lets hovers go before texts that were sent automatically', async () => {
    const { submit, translate } = setUp({ maxItems: 1 });
    const background = ['a', 'b', 'c', 'd'].map((text) => submit(text, never, true));
    const hovers = [submit('hover'), submit('d')];
    await vi.runAllTimersAsync();
    await Promise.all([...background, ...hovers]);
    // Pointing at "d" moves it forward. It is older than the other hover and sent once.
    expect(translate.mock.calls.map(([{ texts }]) => texts[0])).toEqual([
      'd',
      'hover',
      'a',
      'b',
      'c',
    ]);
  });

  it('keeps the last part of the monthly limit for hovers', async () => {
    const { submit, translate } = setUp({ limit: 100, used: 90 });
    const automatic = settle(submit('text', never, true));
    await vi.runAllTimersAsync();
    expect(await automatic).toMatchObject({ kind: 'budget' });
    expect(translate).not.toHaveBeenCalled();
    // Pointing at the same text right afterwards still works.
    const hover = submit('text');
    await vi.runAllTimersAsync();
    expect(await hover).toBe('TEXT');
  });

  it('does not send texts that nobody waits for anymore', async () => {
    const { submit, translate } = setUp();
    const controller = new AbortController();
    const first = settle(submit('a', controller.signal));
    const kept = submit('b');
    controller.abort();
    await vi.runAllTimersAsync();
    expect(await first).toMatchObject({ name: 'AbortError' });
    expect(await kept).toBe('B');
    expect(translate.mock.calls.map(([request]) => request.texts)).toEqual([['b']]);
  });

  it('stores the answer even if the caller gives up after sending', async () => {
    const { submit, translate, stored } = setUp();
    translate.mockImplementation(
      ({ texts }) =>
        new Promise((resolve) =>
          setTimeout(() => {
            resolve([...texts]);
          }, 300),
        ),
    );
    const controller = new AbortController();
    const answer = settle(submit('a', controller.signal));
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.runAllTimersAsync();
    expect(await answer).toMatchObject({ name: 'AbortError' });
    expect(stored.get('a')).toBe('a');
  });

  it('retries temporary failures with growing delays', async () => {
    const { submit, translate } = setUp();
    const times: number[] = [];
    translate.mockImplementation(() => {
      times.push(Date.now());
      return Promise.reject(new TranslationError('server', 'busy'));
    });
    const answer = settle(submit('a'));
    await vi.runAllTimersAsync();
    expect(await answer).toMatchObject({ kind: 'server' });
    const delays = times.slice(1).map((time, index) => time - (times[index] ?? 0));
    expect(delays).toEqual([1000, 2000, 4000]);
  });

  it('waits as long as the service asks for', async () => {
    const { submit, translate } = setUp();
    translate.mockRejectedValueOnce(new TranslationError('rateLimited', 'slow down', 5000));
    const start = Date.now();
    const answer = submit('a');
    await vi.runAllTimersAsync();
    expect(await answer).toBe('A');
    expect(translate).toHaveBeenCalledTimes(2);
    expect(Date.now() - start).toBeGreaterThanOrEqual(5000);
  });

  it('sends nothing until a long delay has passed', async () => {
    const { submit, translate } = setUp();
    translate.mockRejectedValueOnce(new TranslationError('rateLimited', 'slow down', 60_000));
    const first = settle(submit('a'));
    await vi.advanceTimersByTimeAsync(100);
    expect(await first).toMatchObject({ kind: 'rateLimited' });
    await expect(submit('b')).rejects.toMatchObject({ kind: 'rateLimited' });
    await vi.advanceTimersByTimeAsync(60_000);
    const later = submit('b');
    await vi.runAllTimersAsync();
    expect(await later).toBe('B');
    expect(translate).toHaveBeenCalledTimes(2);
  });

  it.each(['auth', 'quota'] as const)('stops sending after the failure "%s"', async (kind) => {
    const { submit, translate } = setUp();
    translate.mockRejectedValue(new TranslationError(kind, 'no'));
    const first = settle(submit('a'));
    await vi.runAllTimersAsync();
    expect(await first).toMatchObject({ kind });
    await expect(submit('b')).rejects.toMatchObject({ kind });
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('pauses after five failures in a row', async () => {
    const { submit, translate } = setUp();
    translate.mockRejectedValue(new TranslationError('invalidRequest', 'no'));
    for (let index = 0; index < 8; index++) {
      const answer = settle(submit(`t${index}`));
      await vi.advanceTimersByTimeAsync(1000);
      await answer;
    }
    expect(translate).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const later = settle(submit('later'));
    await vi.advanceTimersByTimeAsync(1000);
    await later;
    expect(translate).toHaveBeenCalledTimes(6);
  });

  it('does not repeat a failed text at once', async () => {
    const { submit, translate } = setUp();
    translate.mockRejectedValueOnce(new TranslationError('invalidRequest', 'no'));
    const first = settle(submit('a'));
    await vi.advanceTimersByTimeAsync(100);
    await first;
    await expect(submit('a')).rejects.toMatchObject({ kind: 'invalidRequest' });
    expect(translate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    const second = submit('a');
    await vi.runAllTimersAsync();
    expect(await second).toBe('A');
  });

  it('stops before the monthly limit is exceeded', async () => {
    const { submit, translate } = setUp({ limit: 100, used: 95 });
    const fits = submit('12345');
    await vi.runAllTimersAsync();
    expect(await fits).toBe('12345');
    const tooMuch = settle(submit('6'));
    await vi.runAllTimersAsync();
    expect(await tooMuch).toMatchObject({ kind: 'budget' });
    expect(translate).toHaveBeenCalledTimes(1);
  });
});

describe('Translator', () => {
  /** Creates a translator whose cache is a map. */
  function setUpTranslator(glossary = {}) {
    const parts = setUp();
    const cache = { get: (key: string) => Promise.resolve(parts.stored.get(key)) };
    return { ...parts, translator: new Translator(parts.scheduler, cache, 'ja', glossary), cache };
  }

  it('asks the service only once for a text', async () => {
    const { translator, translate } = setUpTranslator();
    translate.mockResolvedValue(['<span class="notranslate">foo()</span> を呼ぶ']);
    const first = translator.translate('Call foo()', never);
    await vi.runAllTimersAsync();
    expect(await first).toEqual({
      parts: [
        { value: 'foo()', isCode: true },
        { value: ' を呼ぶ', isCode: false },
      ],
      missing: [],
      fromCache: false,
    });
    expect(await translator.translate('Call foo()', never)).toMatchObject({ fromCache: true });
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('names the language of the user if a text is written in it', async () => {
    const { scheduler, cache, translate } = setUpTranslator();
    const translator = new Translator(scheduler, cache, 'en', {}, { ownLanguage: 'ja' });
    const answers = ['初期化処理', '설정', '値'].map((text) => translator.translate(text, never));
    await vi.runAllTimersAsync();
    await Promise.all(answers);
    // Texts in different languages cannot share a request.
    expect(translate.mock.calls.map(([request]) => request)).toEqual([
      { texts: ['初期化処理', '値'], targetLanguage: 'en', sourceLanguage: 'ja' },
      { texts: ['설정'], targetLanguage: 'en', sourceLanguage: undefined },
    ]);
    expect(translator.isTranslatable('Already in English')).toBe(false);
  });

  it('cannot tell English from other languages with the same letters', () => {
    const { scheduler, cache } = setUpTranslator();
    const translator = new Translator(scheduler, cache, 'en', {}, { ownLanguage: 'fr' });
    expect(translator.isTranslatable('Ouvre la porte')).toBe(true);
  });

  it('neither sends nor stores secrets', async () => {
    const { translator, translate, stored } = setUpTranslator();
    const answer = translator.translate('Log in with password=hunter2! first', never);
    await vi.runAllTimersAsync();
    await answer;
    expect(JSON.stringify(translate.mock.calls)).not.toContain('hunter2');
    expect(JSON.stringify([...stored])).not.toMatch(/hunter2/i);
  });

  it('shows a changed glossary without asking the service again', async () => {
    const { translator, scheduler, cache, translate } = setUpTranslator({ middleware: 'A' });
    translate.mockResolvedValue(['この <span class="notranslate">middleware</span>']);
    const first = translator.translate('This middleware', never);
    await vi.runAllTimersAsync();
    await first;
    const changed = new Translator(scheduler, cache, 'ja', { middleware: 'ミドルウェア' });
    expect((await changed.translate('This middleware', never))?.parts.at(-1)?.value).toBe(
      'ミドルウェア',
    );
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('finds the same problem with other names in the cache', async () => {
    const { scheduler, cache, translate } = setUpTranslator();
    const translator = new Translator(scheduler, cache, 'ja', {}, { message: { names: [] } });
    translate.mockResolvedValue(['名前 <span class="notranslate">CODE1</span> がありません']);
    const first = translator.translate("Cannot find name 'secretPlan'.", never);
    await vi.runAllTimersAsync();
    await first;
    expect(JSON.stringify(translate.mock.calls)).not.toContain('secretPlan');
    expect(await translator.translate("Cannot find name 'other'.", never)).toMatchObject({
      fromCache: true,
      parts: [{ value: '名前 ' }, { value: '`other`', isCode: true }, { value: ' がありません' }],
    });
    expect(translate).toHaveBeenCalledTimes(1);
  });

  it('judges the language of a message without its code', () => {
    const { scheduler, cache } = setUpTranslator();
    const translator = new Translator(scheduler, cache, 'ja', {}, { message: { names: [] } });
    const type = 'dict[str, SomeVeryLongTypeName | AnotherVeryLongTypeName]';
    expect(translator.isTranslatable(`型 "${type}" が不明です`)).toBe(false);
    expect(translator.isTranslatable(`Type "${type}" is unknown`)).toBe(true);
  });

  it.each(['既に日本語です', 'https://example.com', '12345'])(
    'does not send "%s"',
    async (text) => {
      const { translator, translate } = setUpTranslator();
      expect(await translator.translate(text, never)).toBeUndefined();
      expect(translate).not.toHaveBeenCalled();
    },
  );
});
