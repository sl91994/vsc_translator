import { describe, expect, it } from 'vitest';
import { decode, encode, type MarkupStyle } from '../../src/protection/markup';
import { hasTranslatableText, protect, restore, type Glossary } from '../../src/protection/protect';

/** Returns the protected terms of a text as the user would see them. */
function termsOf(text: string, glossary?: Glossary): string[] {
  return protect(text, glossary).flatMap((part) =>
    part.type === 'term' ? [part.term.display] : [],
  );
}

describe('protect', () => {
  it.each([
    ['Call `open file` or foo() first', ['`open file`', 'foo()']],
    [
      'See {@link Foo.bar} and https://example.com/a?b=1.',
      ['{@link Foo.bar}', 'https://example.com/a?b=1'],
    ],
    ['Set userName, max_size or MAX_SIZE', ['userName', 'max_size', 'MAX_SIZE']],
    ['The HttpClient and XMLParser classes', ['HttpClient', 'XMLParser']],
    ['Reads /etc/hosts and src/main.ts', ['/etc/hosts', 'src/main.ts']],
    ['Pass --force or -v to skip', ['--force', '-v']],
    ['Prints %s and $HOME, ${name}', ['%s', '$HOME', '${name}']],
    ['Uses std::vector<int> here', ['std::vector', '<int>']],
    ['TODO(alice): fix #123 in v1.2.3', ['TODO(alice)', '#123', 'v1.2.3']],
    ['A :rocket: start[^1], at 10:30:45', [':rocket:', '[^1]']],
    ['Edit package.json of process.env', ['package.json', 'process.env']],
    ['Returns _private and __init__', ['_private', '__init__']],
    [
      'Returns reverse(reverse(key, len) + 1, len) or a::b(1)',
      ['reverse(reverse(key, len) + 1, len)', 'a::b(1)'],
    ],
  ])('keeps the terms of "%s"', (text, expected) => {
    expect(termsOf(text)).toEqual(expected);
  });

  it.each([
    'The index of the count, e.g. the first one.',
    'Read and/or write the file(s), i.e. both.',
    'A well-known 50% rule - use it.',
    'Free the buffer(if there is one) and the class(es).',
    'This is 3 < 4 and 5 > 2.',
    'Hello World. It works with URLs!',
    'When you _do_ want 1.5 or 2.0 of them',
  ])('leaves the prose "%s" alone', (text) => {
    expect(termsOf(text)).toEqual([]);
  });

  it.each([
    ['key AKIAIOSFODNN7EXAMPLE here', 'AKIAIOSFODNN7EXAMPLE'],
    [
      'use ghp_abcdefghijklmnopqrstuvwxyz0123456789 now',
      'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    ],
    ['password = "hunter2!" for tests', 'hunter2!'],
    ['API_KEY: a1b2c3d4e5', 'a1b2c3d4e5'],
    ['connect to postgres://admin:s3cret@db.local/x now', 's3cret'],
    ['see https://wiki.internal.example/page?token=abc for details', 'internal'],
    ['mail alice@example.com about it', 'alice@example.com'],
    ['id 279a2e9d-83b3-c416-7e2d-f721593e42a0:fx is ours', '279a2e9d'],
    ['`token=abc123def456` in backticks', 'abc123def456'],
  ])('never sends the secret in "%s"', (text, secret) => {
    const parts = protect(text);
    for (const style of ['html', 'xml'] as const) {
      const sent = encode(parts, style);
      expect(sent).not.toContain(secret);
      const { parts: restored, missing } = restore(parts, decode(sent, style));
      expect(restored.map((part) => part.value).join('')).toBe(text);
      expect(missing).toEqual([]);
    }
  });

  it('keeps describing a password readable', () => {
    expect(termsOf('password: the password of the user')).toEqual([]);
  });

  it('applies the glossary to whole words, longest first', () => {
    const glossary = { race: '競争', 'race condition': '競合状態', middleware: null };
    expect(termsOf('A Race condition in middleware, not a race or trace', glossary)).toEqual([
      '競合状態',
      'middleware',
      '競争',
    ]);
  });

  it('accepts glossary terms with special characters', () => {
    expect(termsOf('Written in C++ (mostly)', { 'C++': null })).toEqual(['C++']);
  });

  it('recognizes text without anything to translate', () => {
    expect(hasTranslatableText(protect('https://example.com'))).toBe(false);
    expect(hasTranslatableText(protect('See https://example.com'))).toBe(true);
  });
});

describe('markup', () => {
  const styles: MarkupStyle[] = ['html', 'xml', 'brackets'];

  it.each(styles)('survives a round trip in %s', (style) => {
    const text = 'If a < b && c > d, call `x<y>` &amp; "stop" <b>now</b>';
    const parts = protect(text);
    const { parts: restored, missing } = restore(parts, decode(encode(parts, style), style));
    expect(restored.map((part) => part.value).join('')).toBe(text);
    expect(missing).toEqual([]);
  });

  it('restores terms that moved, and reports those that were lost', () => {
    const parts = protect('Call foo() before bar_baz ends');
    const answer = '<span class="notranslate">bar_baz</span> が終わる前に呼び出す';
    expect(restore(parts, decode(answer, 'html'))).toEqual({
      parts: [
        { value: 'bar_baz', isCode: true },
        { value: ' が終わる前に呼び出す', isCode: false },
      ],
      missing: ['foo()'],
    });
  });

  it('removes the gaps that services add after wide punctuation', () => {
    const parts = protect('Needs min_symbol, min_length');
    const answer =
      '<b>（</b><span class="notranslate">min_symbol</span>、 <span class="notranslate">min_length</span>）。 必要です, ok';
    const { parts: restored } = restore(parts, decode(answer, 'html'));
    expect(restored.map((part) => part.value).join('')).toBe(
      '（min_symbol、min_length）。必要です, ok',
    );
  });

  it('finds terms that a language model copied without the brackets', () => {
    const parts = protect('Pass foo_bar and see https://example.com/x or foo_bar_baz');
    const answer = 'foo_bar を渡し、⟦foo_bar_baz⟧ か URL1 を参照。⟧ URL10';
    const { parts: restored, missing } = restore(parts, decode(answer, 'brackets'));
    expect(restored.map((part) => part.value).join('')).toBe(
      'foo_bar を渡し、foo_bar_baz か https://example.com/x を参照。URL10',
    );
    expect(restored.filter(({ isCode }) => isCode)).toHaveLength(3);
    expect(missing).toEqual([]);
  });

  it('decodes entities once', () => {
    expect(decode('&amp;lt; &#39;a&#39; &#x3042;', 'html')).toEqual([
      { type: 'text', value: "&lt; 'a' あ" },
    ]);
  });
});
