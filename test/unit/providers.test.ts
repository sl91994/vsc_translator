import { describe, expect, it, vi } from 'vitest';
import { azure } from '../../src/providers/azure';
import { deepl } from '../../src/providers/deepl';
import type { Fetch } from '../../src/providers/types';
import { resolveTargetLanguage } from '../../src/translation/languages';

const { signal } = new AbortController();
const request = { texts: ['a', 'b'], targetLanguage: 'ja' };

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
    const provider = azure.create({ apiKey: 'key', region: 'japaneast' }, fetch);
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
    const provider = azure.create(
      { apiKey: 'key', region: '' },
      respond(status, { error: { code } }),
    );
    await expect(provider.translate(request, signal)).rejects.toMatchObject({ kind });
  });

  it.each([[null], [{}], [[]], [[{ translations: [] }, null]]])(
    'rejects the malformed answer %j',
    async (body) => {
      const provider = azure.create({ apiKey: 'key', region: '' }, respond(200, body));
      await expect(provider.translate(request, signal)).rejects.toMatchObject({ kind: 'server' });
    },
  );
});

describe('DeepL', () => {
  const answer = { translations: [{ text: 'A' }, { text: 'B' }] };

  it.each([
    ['key:fx', 'https://api-free.deepl.com/v2/translate', 500_000],
    ['key', 'https://api.deepl.com/v2/translate', undefined],
  ])('chooses the host for the key "%s"', async (apiKey, expected, limit) => {
    const fetch = respond(200, answer);
    const provider = deepl.create({ apiKey, region: '' }, fetch);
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
    const provider = deepl.create({ apiKey: 'key', region: '' }, respond(status, {}));
    await expect(provider.translate(request, signal)).rejects.toMatchObject({ kind });
  });
});

describe('failures', () => {
  it('reads the delay requested by the service', async () => {
    const provider = deepl.create(
      { apiKey: 'key', region: '' },
      respond(429, {}, { 'Retry-After': '7' }),
    );
    await expect(provider.translate(request, signal)).rejects.toMatchObject({ retryAfterMs: 7000 });
  });

  it('never puts the key or the text into a message', async () => {
    const fetch: Fetch = () =>
      Promise.reject(new TypeError('fetch failed: my-key', { cause: { code: 'ENOTFOUND' } }));
    const provider = azure.create({ apiKey: 'my-key', region: '' }, fetch);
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
