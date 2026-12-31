import { join } from 'node:path';
import { AppendLog } from '../cache/appendLog';

/** Counts the characters sent this month. */
export interface UsageCounter {
  total(): Promise<number>;
  record(characters: number): Promise<void>;
}

/**
 * Counter shared by all windows. Starts over with a new file every month. If the disk cannot be
 * used, it still counts the characters of this window.
 */
export class UsageTracker implements UsageCounter {
  private month = '';
  private log: AppendLog | undefined;
  private counted = 0;
  /** Characters that could not be written to the file. */
  private unsaved = 0;

  constructor(
    private readonly directory: string,
    private readonly providerId: string,
    private readonly onError: (error: unknown) => void,
  ) {}

  /** Returns the characters sent by all windows this month. */
  async total(): Promise<number> {
    try {
      const { lines, restarted } = await this.currentLog().readNew();
      if (restarted) this.counted = 0;
      for (const line of lines) this.counted += Number.parseInt(line, 10) || 0;
    } catch (error) {
      this.onError(error);
    }
    return this.counted + this.unsaved;
  }

  /** Adds the characters of one request. */
  async record(characters: number): Promise<void> {
    try {
      await this.currentLog().append(String(characters));
    } catch (error) {
      this.unsaved += characters;
      this.onError(error);
    }
  }

  /** Returns the file of the current month. */
  private currentLog(): AppendLog {
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    if (!this.log || month !== this.month) {
      this.month = month;
      this.counted = 0;
      this.unsaved = 0;
      this.log = new AppendLog(join(this.directory, `${this.providerId}-${month}.log`));
    }
    return this.log;
  }
}
