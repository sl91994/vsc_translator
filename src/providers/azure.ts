import { expectTexts, postJson } from './http';
import type { ProviderDefinition } from './types';

/** Global endpoint of Azure AI Translator. */
const ENDPOINT = 'https://api.cognitive.microsofttranslator.com/translate';

/** Error code for a used up free tier, which shares its status with other failures. */
const QUOTA_EXCEEDED_CODE = 403001;

/** Language codes that differ from the ones used in this extension. */
const LANGUAGE_CODES: Readonly<Record<string, string>> = {
  'zh-hans': 'zh-Hans',
  'zh-hant': 'zh-Hant',
  'pt-br': 'pt',
};

/** Azure AI Translator, text translation API version 3. */
export const azure: ProviderDefinition = {
  id: 'azure',
  label: 'Azure Translator',
  needsRegion: true,
  isSelfHosted: false,
  signUpUrl: 'https://learn.microsoft.com/azure/ai-services/translator/create-translator-resource',

  create: ({ apiKey, region }, fetch) => ({
    id: 'azure',
    capabilities: {
      markup: 'html',
      maxItemsPerRequest: 100,
      maxCharsPerRequest: 30_000,
      monthlyCharLimit: 2_000_000,
    },
    async translate({ texts, targetLanguage, sourceLanguage }, signal) {
      const query = new URLSearchParams({
        'api-version': '3.0',
        to: LANGUAGE_CODES[targetLanguage] ?? targetLanguage,
        textType: 'html',
        ...(sourceLanguage
          ? { from: LANGUAGE_CODES[sourceLanguage] ?? sourceLanguage }
          : // Used when a text is too short to detect its language.
            { suggestedFrom: 'en' }),
      });
      const headers: Record<string, string> = { 'Ocp-Apim-Subscription-Key': apiKey };
      // Global resources have no region.
      if (region && region !== 'global') headers['Ocp-Apim-Subscription-Region'] = region;

      const answer = await postJson(
        fetch,
        `${ENDPOINT}?${query.toString()}`,
        { headers, body: texts.map((Text) => ({ Text })), signal },
        (status, body) =>
          status === 403 &&
          (body as { error?: { code?: unknown } } | undefined)?.error?.code === QUOTA_EXCEEDED_CODE
            ? 'quota'
            : undefined,
      );
      const items = Array.isArray(answer)
        ? (answer as ({ translations?: { text?: unknown }[] } | null)[])
        : [];
      return expectTexts(
        items.map((item) => item?.translations?.[0]?.text),
        texts.length,
      );
    },
  }),
};
