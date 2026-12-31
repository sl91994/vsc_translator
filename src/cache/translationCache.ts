import { join } from 'node:path';
import { AppendLog } from './appendLog';

/** Total size on disk from which the oldest entries are dropped. */
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

/** Entries are spread over one file per first digit of the key, so that few must be loaded. */
const SHARD_NAMES = [...'0123456789abcdef'];

/** Share of the size limit that is kept when dropping entries. */
const KEEP_RATIO = 0.75;

/** How old the last use must be before it is written again. Avoids a write per lookup. */
const TOUCH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** Cached answer. The names are short because they are repeated on every line on disk. */
interface Entry {
  /** Key. */
  readonly k: string;
  /** Answer of the provider, before the protected terms are restored. */
  readonly v: string;
  /** Time of the last use in milliseconds. */
  readonly t: number;
}

/** One file of the cache and its contents in memory. */
interface Shard {
  readonly log: AppendLog;
  readonly entries: Map<string, Entry>;
}

/**
 * Persistent cache of translations, shared by all windows. Keys must be hexadecimal hashes.
 * Failures of the disk are reported but never thrown, since the cache is only an optimization.
 */
export class TranslationCache {
  private readonly shards: ReadonlyMap<string, Shard>;
  private readonly maxShardBytes: number;

  constructor(
    directory: string,
    private readonly onError: (error: unknown) => void,
    maxTotalBytes = MAX_TOTAL_BYTES,
  ) {
    this.maxShardBytes = maxTotalBytes / SHARD_NAMES.length;
    this.shards = new Map(
      SHARD_NAMES.map((name) => [
        name,
        { log: new AppendLog(join(directory, `${name}.jsonl`)), entries: new Map<string, Entry>() },
      ]),
    );
  }

  /** Looks up an answer, including those stored by other windows in the meantime. */
  async get(key: string): Promise<string | undefined> {
    const shard = this.shardOf(key);
    if (!shard.entries.has(key)) await this.refresh(shard);
    const entry = shard.entries.get(key);
    if (!entry) return undefined;
    if (Date.now() - entry.t > TOUCH_AFTER_MS) await this.set(key, entry.v);
    return entry.v;
  }

  /** Stores an answer. */
  async set(key: string, value: string): Promise<void> {
    const shard = this.shardOf(key);
    const entry: Entry = { k: key, v: value, t: Date.now() };
    shard.entries.set(key, entry);
    try {
      await shard.log.append(JSON.stringify(entry));
      await this.refresh(shard);
      if (shard.log.size > this.maxShardBytes) await this.compact(shard);
    } catch (error) {
      this.onError(error);
    }
  }

  /** Deletes all entries. */
  async clear(): Promise<void> {
    for (const { log, entries } of this.shards.values()) {
      entries.clear();
      await log.delete();
    }
  }

  /** Loads what was added to the file since the last time. */
  private async refresh(shard: Shard): Promise<void> {
    try {
      const { lines, restarted } = await shard.log.readNew();
      if (restarted) shard.entries.clear();
      for (const line of lines) {
        const entry = parseEntry(line);
        if (entry) shard.entries.set(entry.k, entry);
      }
    } catch (error) {
      this.onError(error);
    }
  }

  /** Rewrites a file without duplicates and without the entries that were unused the longest. */
  private async compact(shard: Shard): Promise<void> {
    const kept: string[] = [];
    let bytes = 0;
    for (const entry of [...shard.entries.values()].sort((a, b) => b.t - a.t)) {
      const line = JSON.stringify(entry);
      bytes += Buffer.byteLength(line) + 1;
      if (bytes > this.maxShardBytes * KEEP_RATIO) break;
      kept.push(line);
    }
    await shard.log.replace(kept);
    await this.refresh(shard);
  }

  /** Returns the shard responsible for a key. */
  private shardOf(key: string): Shard {
    const shard = this.shards.get(key.charAt(0));
    if (!shard) throw new Error('cache keys must be hexadecimal');
    return shard;
  }
}

/** Parses a line, returning undefined if it is damaged. */
function parseEntry(line: string): Entry | undefined {
  try {
    const { k, v, t } = JSON.parse(line) as Partial<Entry>;
    return typeof k === 'string' && typeof v === 'string' && typeof t === 'number'
      ? { k, v, t }
      : undefined;
  } catch {
    return undefined;
  }
}
