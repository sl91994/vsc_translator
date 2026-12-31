import { createHash } from 'node:crypto';
import type { TranslationCache } from '../cache/translationCache';
import { decode, encode } from '../protection/markup';
import {
  describeOriginal,
  hasTranslatableText,
  protect,
  restore,
  type Glossary,
  type MessageContext,
  type RestoredText,
  type RichPart,
  type SourcePart,
} from '../protection/protect';
import type { Languages } from '../providers/types';
import { isWrittenIn, needsTranslation } from '../segmentation/language';
import type { Scheduler } from './scheduler';

/** Increase this when cached answers of older versions must not be used anymore. */
const CACHE_VERSION = 1;

/** Finished translation of one paragraph. */
export interface Translation extends RestoredText {
  readonly fromCache: boolean;
}

/** Paragraph in the form in which it is sent. */
interface PreparedText {
  readonly source: readonly SourcePart[];
  readonly encoded: string;
  readonly key: string;
  readonly languages: Languages;
}

/** What is known about the texts to translate. */
export interface TextOptions {
  /** Has to be given if the texts are messages of a compiler or similar tool. */
  readonly message?: MessageContext;
  /**
   * Has to be given if the texts were probably written by the user. This is the language in
   * which the user writes, and helps where a service would guess, as with "初期化処理", which
   * could be Chinese.
   */
  readonly ownLanguage?: string;
}

/** Translates paragraphs, using the cache whenever possible. */
export class Translator {
  constructor(
    private readonly scheduler: Scheduler,
    /** Only read here. Answers are stored by the scheduler. */
    private readonly cache: Pick<TranslationCache, 'get'>,
    private readonly targetLanguage: string,
    private readonly glossary: Glossary,
    private readonly options: TextOptions = {},
  ) {}

  /** Returns a text without translating it, but with its terms marked. */
  describe(text: string): RichPart[] {
    return describeOriginal(text, this.options.message);
  }

  /** Tells whether a text is worth translating at all. */
  isTranslatable(text: string): boolean {
    return this.prepare(text) !== undefined;
  }

  /**
   * Translates one paragraph. Returns undefined if there is nothing to translate, for example
   * because it is already written in the target language.
   *
   * @param isBackground See `Scheduler.submit`.
   */
  async translate(
    text: string,
    signal: AbortSignal,
    isBackground = false,
  ): Promise<Translation | undefined> {
    const prepared = this.prepare(text);
    if (!prepared) return undefined;
    const { key, encoded, languages } = prepared;
    const cached = await this.cache.get(key);
    const answer =
      cached ?? (await this.scheduler.submit(key, encoded, languages, signal, isBackground));
    return this.finish(prepared, answer, cached !== undefined);
  }

  /**
   * Looks a paragraph up without sending anything. Returns undefined if it would have to be
   * sent, and otherwise the same as `translate`.
   */
  async lookUp(text: string): Promise<{ translation: Translation | undefined } | undefined> {
    const prepared = this.prepare(text);
    if (!prepared) return { translation: undefined };
    const cached = await this.cache.get(prepared.key);
    return cached === undefined ? undefined : { translation: this.finish(prepared, cached, true) };
  }

  /** Protects a paragraph and computes its key. Returns undefined if nothing is left to send. */
  private prepare(text: string): PreparedText | undefined {
    const { targetLanguage } = this;
    const { message, ownLanguage } = this.options;
    const source = protect(text, this.glossary, message);
    if (!hasTranslatableText(source)) return undefined;
    // Code says nothing about the language, and messages often consist mostly of it.
    const prose = source.map((part) => (part.type === 'text' ? part.value : ' ')).join('');
    if (!needsTranslation(prose, targetLanguage, ownLanguage)) return undefined;
    const sourceLanguage = ownLanguage && isWrittenIn(prose, ownLanguage) ? ownLanguage : undefined;

    const { id, capabilities } = this.scheduler.provider;
    const encoded = encode(source, capabilities.markup);
    // The encoded text reflects how terms were protected, so a new glossary entry only
    // affects the texts that contain it. Secrets are already replaced at this point.
    const key = createHash('sha256')
      .update(
        JSON.stringify([
          CACHE_VERSION,
          id,
          targetLanguage,
          encoded,
          ...(sourceLanguage ? [sourceLanguage] : []),
        ]),
      )
      .digest('hex');
    return { source, encoded, key, languages: { targetLanguage, sourceLanguage } };
  }

  /** Puts the terms back into an answer. */
  private finish(
    { source, encoded }: PreparedText,
    answer: string,
    fromCache: boolean,
  ): Translation | undefined {
    // Services return text unchanged that is already in the target language.
    if (answer === encoded) return undefined;
    const { markup } = this.scheduler.provider.capabilities;
    return { ...restore(source, decode(answer, markup)), fromCache };
  }
}
