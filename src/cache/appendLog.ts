import { appendFile, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Lines added to a log since the last read. */
interface NewLines {
  readonly lines: readonly string[];
  /** Whether the file was replaced, so that everything read before is outdated. */
  readonly restarted: boolean;
}

/**
 * Text file that is only ever appended to, one record per line. Several windows can use the
 * same file at once, because small appends do not interleave and each reads what others added.
 */
export class AppendLog {
  private offset = 0;
  private inode = 0;
  /** Tail of the operation queue. Operations on one file must not overlap. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly path: string) {}

  /** Number of bytes read so far. */
  get size(): number {
    return this.offset;
  }

  /** Reads the lines that were added by any window since the last call. */
  readNew(): Promise<NewLines> {
    return this.enqueue(async () => {
      const file = await open(this.path, 'r').catch(ignoreMissing);
      if (!file) {
        const restarted = this.offset > 0;
        this.offset = 0;
        return { lines: [], restarted };
      }
      try {
        const { size, ino } = await file.stat();
        const restarted = this.offset > 0 && (ino !== this.inode || size < this.offset);
        if (restarted) this.offset = 0;
        this.inode = ino;
        if (size === this.offset) return { lines: [], restarted };

        const buffer = Buffer.alloc(size - this.offset);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, this.offset);
        // Another window may be in the middle of writing the last line. Leave it for later.
        const end = buffer.subarray(0, bytesRead).lastIndexOf('\n') + 1;
        this.offset += end;
        return { lines: buffer.toString('utf8', 0, end).split('\n').slice(0, -1), restarted };
      } finally {
        await file.close();
      }
    });
  }

  /** Adds one line, creating the file if needed. */
  append(line: string): Promise<void> {
    return this.enqueue(async () => {
      await mkdir(dirname(this.path), { recursive: true });
      await appendFile(this.path, `${line}\n`);
    });
  }

  /** Replaces the whole file. Lines appended by other windows at this moment may be lost. */
  replace(lines: readonly string[]): Promise<void> {
    return this.enqueue(async () => {
      const temporary = `${this.path}.${process.pid}.tmp`;
      await writeFile(temporary, lines.map((line) => `${line}\n`).join(''));
      await rename(temporary, this.path);
    });
  }

  /** Deletes the file. */
  delete(): Promise<void> {
    return this.enqueue(() => rm(this.path, { force: true }));
  }

  /** Runs an operation after all earlier ones have finished, whether or not they succeeded. */
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => undefined);
    return result;
  }
}

/** Treats a missing file as empty and passes on any other error. */
function ignoreMissing(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
