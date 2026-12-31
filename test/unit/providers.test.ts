import { describe, expect, it, vi } from 'vitest';
import { azure } from '../../src/providers/azure';
import { deepl } from '../../src/providers/deepl';
import { listModels, openai } from '../../src/providers/openai';
import type { Credentials, Fetch } from '../../src/providers/types';
import { resolveTargetLanguage } from '../../src/translation/languages';

const { signal } = new AbortController();
const request = { texts: ['a', 'b'], targetLanguage: 'ja' };

/** Creates credentials, with an API key of `key` unless something else is given. */
function credentials(overrides: Partial<Credentials> = {}): Credentials {
  return { apiKey: 'key', region: '', baseUrl: '', model: '', ...overrides };
}

/** Creates a fake network that always gives the same answer. */
function respond(status: number, body: unknown, headers: Record<string, string> = {}) {
  return vi.fn<Fetch>(() =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers })),
  );
}

describe('Azure', () => {
  const answer = ['A', 'B'].map((text) => ({ translations: [{ text, to: 'ja' }] }));

  it('sends the documented request', async () => {
    const fetch = respond(200, answer);
    const provider = azure.create(credentials({ region: 'japaneast' }), fetch);
    expect(await provider.translate(request, signal)).toEqual(['A', 'B']);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(
      'https://api.cognitive.microsofttranslator.com/translate?api-version=3.0&to=ja&textType=html&suggestedFrom=en',
    );
    expect(init?.headers).toEqual({
      'Content-Type': 'application/json',
      'Ocp-Apim-Subscription-Key': 'key',
      'Ocp-Apim-Subscription-Region': 'japaneast',
    });
    expect(init?.body).toBe('[{"Text":"a"},{"Text":"b"}]');
  });

  it.each([
    [401, 401000, 'auth'],
    [403, 403000, 'auth'],
    [403, 403001, 'quota'],
    [429, 429000, 'rateLimited'],
    [503, 503000, 'server'],
    [400, 400036, 'invalidRequest'],
  ])('maps status %i with code %i to "%s"', async (status, code, kind) => {
    const provider = azure.create(credentials(), respond(status, { error: { code } }));
    await expect(provider.translate(request, signal)).rejects.toMatchObject({ kind });
  });

  it.each([[null], [{}], [[]], [[{ translations: [] }, null]]])(
    'rejects the malformed answer %j',
    async (body) => {
      const provider = azure.create(credentials(), respond(200, body));
      await expect(provider.translate(request, signal)).rejects.toMatchObject({ kind: 'server' });
    },
  );
});

describe('a known source language', () => {
  const known = { texts: ['a'], targetLanguage: 'en', sourceLanguage: 'zh-hans' };

  it('is passed on to the services', async () => {
    const azureFetch = respond(200, [{ translations: [{ text: 'A' }] }]);
    await azure.create(credentials(), azureFetch).translate(known, signal);
    expect(azureFetch.mock.calls[0]?.[0]).toMatch(/&to=en&textType=html&from=zh-Hans$/);

    const deeplFetch = respond(200, { translations: [{ text: 'A' }] });
    await deepl.create(credentials(), deeplFetch).translate(known, signal);
    expect(JSON.parse(deeplFetch.mock.calls[0]?.[1].body as string)).toMatchObject({
      source_lang: 'ZH',
      target_lang: 'EN-US',
    });
  });
});

describe('DeepL', () => {
  const answer = { translations: [{ text: 'A' }, { text: 'B' }] };

  it.each([
    ['key:fx', 'https://api-free.deepl.com/v2/translate', 500_000],
    ['key', 'https://api.deepl.com/v2/translate', undefined],
  ])('chooses the host for the key "%s"', async (apiKey, expected, limit) => {
    const fetch = respond(200, answer);
    const provider = deepl.create(credentials({ apiKey }), fetch);
    expect(await provider.translate(request, signal)).toEqual(['A', 'B']);
    expect(provider.capabilities.monthlyCharLimit).toBe(limit);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe(expected);
    expect(init?.headers).toMatchObject({ Authorization: `DeepL-Auth-Key ${apiKey}` });
    expect(JSON.parse(init?.body as string)).toEqual({
      text: ['a', 'b'],
      target_lang: 'JA',
      tag_handling: 'xml',
      ignore_tags: ['x'],
    });
  });

  it.each([
    [403, 'auth'],
    [456, 'quota'],
    [429, 'rateLimited'],
  ])('maps status %i to "%s"', async (status, kind) => {
    const provider = deepl.create(credentials(), respond(status, {}));
    await expect(provider.translate(request, signal)).rejects.toMatchObject({ kind });
  });
});

describe('OpenAI-compatible', () => {
  const local = credentials({ apiKey: '', baseUrl: 'http://localhost:1/v1/', model: 'small' });
  const single = { texts: ['Call ⟦`foo`⟧'], targetLanguage: 'zh-hans' };
  /** Creates the answer of a model. */
  const answer = (content: unknown): unknown => ({ choices: [{ message: { content } }] });

  it('sends the text apart from the instructions', async () => {
    const fetch = respond(200, answer(' 調用 ⟦`foo`⟧\n'));
    const provider = openai.create(local, fetch);
    expect(await provider.translate(single, signal)).toEqual(['調用 ⟦`foo`⟧']);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('http://localhost:1/v1/chat/completions');
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json' });
    const body = JSON.parse(init?.body as string) as {
      model: string;
      messages: { role: string; content: string }[];
    };
    expect(body).toMatchObject({ model: 'small', temperature: 0, stream: false });
    expect(body.messages.map(({ role }) => role)).toEqual(['system', 'user']);
    expect(body.messages[0]?.content).toMatch(/into Simplified Chinese:$/);
    // Models made for translation would translate anything else in this message as well.
    expect(body.messages[1]?.content).toBe('Call ⟦`foo`⟧');
  });

  it('only sends a key if there is one', async () => {
    const fetch = respond(200, answer('x'));
    await openai.create({ ...local, apiKey: 'secret' }, fetch).translate(single, signal);
    expect(fetch.mock.calls[0]?.[1].headers).toMatchObject({ Authorization: 'Bearer secret' });
  });

  it('keeps the translations of different models apart', () => {
    const idOf = (model: string): string => openai.create({ ...local, model }, respond(200, {})).id;
    expect(idOf('a')).not.toBe(idOf('b'));
  });

  it('removes the reasoning of a model', async () => {
    const provider = openai.create(local, respond(200, answer('<think>\nHm.\n</think>\n\n訳')));
    expect(await provider.translate(single, signal)).toEqual(['訳']);
  });

  it.each([[answer('')], [answer(null)], [{}], [null]])('rejects the answer %j', async (body) => {
    const provider = openai.create(local, respond(200, body));
    await expect(provider.translate(single, signal)).rejects.toMatchObject({ kind: 'server' });
  });

  it('reports a missing model', async () => {
    const provider = openai.create(local, respond(404, { error: { message: 'model not found' } }));
    await expect(provider.translate(single, signal)).rejects.toMatchObject({ kind: 'notFound' });
  });

  it('lists the models, or nothing if that fails', async () => {
    expect(
      await listModels(local, respond(200, { data: [{ id: 'a' }, {}, { id: 'b' }] }), signal),
    ).toEqual(['a', 'b']);
    expect(await listModels(local, respond(500, 'x'), signal)).toEqual([]);
    expect(await listModels(local, () => Promise.reject(new Error('refused')), signal)).toEqual([]);
  });
});

describe('failures', () => {
  it('reads the delay requested by the service', async () => {
    const provider = deepl.create(credentials(), respond(429, {}, { 'Retry-After': '7' }));
    await expect(provider.translate(request, signal)).rejects.toMatchObject({ retryAfterMs: 7000 });
  });

  it('never puts the key or the text into a message', async () => {
    const fetch: Fetch = () =>
      Promise.reject(new TypeError('fetch failed: my-key', { cause: { code: 'ENOTFOUND' } }));
    const provider = azure.create(credentials({ apiKey: 'my-key' }), fetch);
    await expect(provider.translate(request, signal)).rejects.toMatchObject({
      kind: 'network',
      message: 'request failed (ENOTFOUND)',
    });
  });
});

describe('resolveTargetLanguage', () => {
  it.each([
    ['auto', 'ja', 'ja'],
    ['auto', 'zh-cn', 'zh-hans'],
    ['auto', 'zh-tw', 'zh-hant'],
    ['auto', 'en-US', 'en'],
    ['auto', 'pt-br', 'pt-br'],
    ['fr', 'ja', 'fr'],
    ['sv', 'ja', 'sv'],
  ])('%s with display language %s → %s', (setting, locale, expected) => {
    expect(resolveTargetLanguage(setting, locale)).toBe(expected);
  });
});
