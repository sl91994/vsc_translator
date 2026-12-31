import { XML_TERM_TAG } from '../protection/markup';
import { expectTexts, postJson } from './http';
import type { ProviderDefinition } from './types';

/** Ending of keys that belong to the free plan, which has its own host. */
const FREE_KEY_SUFFIX = ':fx';

/** Status that DeepL uses for a used up allowance. */
const QUOTA_EXCEEDED_STATUS = 456;

/** DeepL requires a variant for some target languages. */
const LANGUAGE_CODES: Readonly<Record<string, string>> = { en: 'EN-US' };

/** DeepL API, version 2. */
export const deepl: ProviderDefinition = {
  id: 'deepl',
  label: 'DeepL',
  needsRegion: false,
  isSelfHosted: false,
  signUpUrl: 'https://developers.deepl.com/docs/getting-started/quickstart',

  create: ({ apiKey }, fetch) => ({
    id: 'deepl',
    capabilities: {
      markup: 'xml',
      maxItemsPerRequest: 50,
      // Keeps requests below 128 KiB even if every character takes three bytes.
      maxCharsPerRequest: 30_000,
      ...(apiKey.endsWith(FREE_KEY_SUFFIX) && { monthlyCharLimit: 500_000 }),
    },
    async translate({ texts, targetLanguage, sourceLanguage }, signal) {
      const host = apiKey.endsWith(FREE_KEY_SUFFIX) ? 'api-free.deepl.com' : 'api.deepl.com';
      const answer = await postJson(
        fetch,
        `https://${host}/v2/translate`,
        {
          headers: { Authorization: `DeepL-Auth-Key ${apiKey}` },
          body: {
            text: texts,
            target_lang: LANGUAGE_CODES[targetLanguage] ?? targetLanguage.toUpperCase(),
            // Has no variants, unlike the target.
            ...(sourceLanguage && { source_lang: sourceLanguage.split('-')[0]?.toUpperCase() }),
            tag_handling: 'xml',
            ignore_tags: [XML_TERM_TAG],
          },
          signal,
        },
        (status) => (status === QUOTA_EXCEEDED_STATUS ? 'quota' : undefined),
      );
      const items = (answer as { translations?: { text?: unknown }[] } | undefined)?.translations;
      return expectTexts(
        (Array.isArray(items) ? items : []).map((item) => item.text),
        texts.length,
      );
    },
  }),
};
