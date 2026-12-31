import { createHash } from 'node:crypto';
import type { TranslationCache } from '../cache/translationCache';
import { decode, encode } from '../protection/markup';
import {
  hasTranslatableText,
  protect,
  restore,
  type Glossary,
  type RestoredText,
} from '../protection/protect';
import { needsTranslation } from '../segmentation/language';
import type { Scheduler } from './scheduler';

/** Increase this when cached answers of older versions must not be used anymore. */
const CACHE_VERSION = 1;

/** Finished translation of one paragraph. */
export interface Translation extends RestoredText {
  readonly fromCache: boolean;
}

/** Translates paragraphs, using the cache whenever possible. */
export class Translator {
  constructor(
    private readonly scheduler: Scheduler,
    /** Only read here. Answers are stored by the scheduler. */
    private readonly cache: Pick<TranslationCache, 'get'>,
    private readonly targetLanguage: string,
    private readonly glossary: Glossary,
  ) {}

  /**
   * Translates one paragraph. Returns undefined if there is nothing to translate, for example
   * because it is already written in the target language.
   */
  async translate(text: string, signal: AbortSignal): Promise<Translation | undefined> {
    if (!needsTranslation(text, this.targetLanguage)) return undefined;
    const source = protect(text, this.glossary);
    if (!hasTranslatableText(source)) return undefined;

    const { id, capabilities } = this.scheduler.provider;
    const encoded = encode(source, capabilities.markup);
    // The encoded text reflects how terms were protected, so a new glossary entry only
    // affects the texts that contain it. Secrets are already replaced at this point.
    const key = createHash('sha256')
      .update(JSON.stringify([CACHE_VERSION, id, this.targetLanguage, encoded]))
      .digest('hex');

    const cached = await this.cache.get(key);
    const answer =
      cached ?? (await this.scheduler.submit(key, encoded, this.targetLanguage, signal));
    // Services return text unchanged that is already in the target language.
    if (answer === encoded) return undefined;
    return {
      ...restore(source, decode(answer, capabilities.markup)),
      fromCache: cached !== undefined,
    };
  }
}
