import { appendFile, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TranslationCache } from '../../src/cache/translationCache';
import { UsageTracker } from '../../src/translation/usage';

let directory: string;
const onError = vi.fn();

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'vsct-cache-'));
  onError.mockReset();
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(directory, { recursive: true, force: true });
});

describe('TranslationCache', () => {
  it('keeps answers across restarts', async () => {
    await new TranslationCache(directory, onError).set('a1', '訳\n文');
    const restarted = new TranslationCache(directory, onError);
    expect(await restarted.get('a1')).toBe('訳\n文');
    expect(await restarted.get('a2')).toBeUndefined();
    expect(onError).not.toHaveBeenCalled();
  });

  it('shares answers between windows', async () => {
    const [first, second] = [0, 1].map(() => new TranslationCache(directory, onError));
    await second?.get('a1');
    await first?.set('a1', 'one');
    expect(await second?.get('a1')).toBe('one');
    await second?.set('a2', 'two');
    expect(await first?.get('a2')).toBe('two');
  });

  it('skips damaged and unfinished lines', async () => {
    const cache = new TranslationCache(directory, onError);
    await cache.set('a1', 'one');
    await appendFile(join(directory, 'a.jsonl'), 'garbage\n{"k":"a2","v":"tw');
    const other = new TranslationCache(directory, onError);
    expect(await other.get('a2')).toBeUndefined();
    await appendFile(join(directory, 'a.jsonl'), 'o","t":1}\n');
    expect(await other.get('a2')).toBe('two');
    expect(await other.get('a1')).toBe('one');
  });

  it('drops the entries that were unused the longest when it is full', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 0 });
    const cache = new TranslationCache(directory, onError, 16 * 1000);
    for (let index = 0; index < 40; index++) {
      vi.setSystemTime(index);
      await cache.set(`a${index}`, 'x'.repeat(50));
    }
    expect((await stat(join(directory, 'a.jsonl'))).size).toBeLessThanOrEqual(1000);
    expect(await cache.get('a0')).toBeUndefined();
    expect(await cache.get('a39')).toBe('x'.repeat(50));
    // Windows that read the old file must notice the replacement.
    expect(await new TranslationCache(directory, onError).get('a39')).toBe('x'.repeat(50));
  });

  it('can be cleared, also for other windows', async () => {
    const [first, second] = [0, 1].map(() => new TranslationCache(directory, onError));
    await first?.set('a1', 'one');
    await second?.get('a1');
    await first?.clear();
    expect(await first?.get('a1')).toBeUndefined();
    expect(await readdir(directory)).toEqual([]);
  });

  it('works in memory when the disk is not available', async () => {
    const file = join(directory, 'file');
    await writeFile(file, '');
    const cache = new TranslationCache(file, onError);
    await cache.set('a1', 'one');
    expect(await cache.get('a1')).toBe('one');
    expect(onError).toHaveBeenCalled();
  });
});

describe('UsageTracker', () => {
  it('adds up all windows and starts over every month', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 31, 12) });
    const [first, second] = [0, 1].map(() => new UsageTracker(directory, 'azure', onError));
    await first?.record(100);
    await second?.record(20);
    expect(await first?.total()).toBe(120);
    expect(await second?.total()).toBe(120);

    vi.setSystemTime(new Date(2027, 0, 1, 0, 1));
    expect(await first?.total()).toBe(0);
  });

  it('keeps counting when the disk is not available', async () => {
    const file = join(directory, 'file');
    await writeFile(file, '');
    const usage = new UsageTracker(file, 'azure', onError);
    await usage.record(100);
    expect(await usage.total()).toBe(100);
  });
});
