/** Languages offered during setup, each named in itself. */
export const TARGET_LANGUAGES: readonly { readonly id: string; readonly name: string }[] = [
  { id: 'ja', name: '日本語' },
  { id: 'zh-hans', name: '简体中文' },
  { id: 'zh-hant', name: '繁體中文' },
  { id: 'ko', name: '한국어' },
  { id: 'es', name: 'Español' },
  { id: 'pt-br', name: 'Português (Brasil)' },
  { id: 'fr', name: 'Français' },
  { id: 'de', name: 'Deutsch' },
  { id: 'it', name: 'Italiano' },
  { id: 'pl', name: 'Polski' },
  { id: 'ru', name: 'Русский' },
  { id: 'uk', name: 'Українська' },
  { id: 'tr', name: 'Türkçe' },
  { id: 'vi', name: 'Tiếng Việt' },
  { id: 'id', name: 'Bahasa Indonesia' },
  { id: 'th', name: 'ไทย' },
  { id: 'en', name: 'English' },
];

/** Display languages of VS Code whose names differ from the ones used here. */
const BY_LOCALE: Readonly<Record<string, string>> = { 'zh-cn': 'zh-hans', 'zh-tw': 'zh-hant' };

/** Setting that follows the display language of VS Code. */
export const AUTO_LANGUAGE = 'auto';

/** Determines the target language from the setting and the display language. */
export function resolveTargetLanguage(setting: string, locale: string): string {
  const value = setting === AUTO_LANGUAGE || setting === '' ? locale : setting;
  const normalized = value.toLowerCase();
  const known = BY_LOCALE[normalized] ?? normalized;
  if (TARGET_LANGUAGES.some(({ id }) => id === known)) return known;
  // Regional variants such as "en-US" fall back to their base language.
  const base = known.split('-')[0] ?? known;
  return TARGET_LANGUAGES.some(({ id }) => id === base) ? base : known;
}
