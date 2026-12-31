/** Scripts that identify a target language well enough to skip text already written in it. */
const SCRIPT_BY_LANGUAGE: Readonly<Record<string, RegExp>> = {
  ja: /[\p{Script=Hiragana}\p{Script=Katakana}]/u,
  'zh-hans': /\p{Script=Han}/u,
  'zh-hant': /\p{Script=Han}/u,
  ko: /\p{Script=Hangul}/u,
  ru: /\p{Script=Cyrillic}/u,
  uk: /\p{Script=Cyrillic}/u,
  th: /\p{Script=Thai}/u,
  ar: /\p{Script=Arabic}/u,
  he: /\p{Script=Hebrew}/u,
  el: /\p{Script=Greek}/u,
  hi: /\p{Script=Devanagari}/u,
};

/**
 * Share of words in the target script from which text counts as already translated.
 * Low, because native comments are full of English identifiers.
 */
const NATIVE_SHARE = 0.2;

/**
 * Tells whether text is worth sending. This is a local check, so it only skips clear cases:
 * a language that shares its script with others, such as French, cannot be recognized.
 */
export function needsTranslation(text: string, targetLanguage: string): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  // At least one real word is needed.
  if (!/\p{L}{2}/u.test(text)) return false;

  if (targetLanguage === 'en') {
    return letters.some((letter) => letter > '\u007f');
  }

  const script = SCRIPT_BY_LANGUAGE[targetLanguage];
  if (!script?.test(text)) return true;
  // Kana is unique to Japanese, whereas Han characters alone could also be Japanese.
  if (targetLanguage.startsWith('zh') && SCRIPT_BY_LANGUAGE['ja']?.test(text)) return true;

  const native =
    targetLanguage === 'ja' ? /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u : script;
  const nativeCount = letters.filter((letter) => native.test(letter)).length;
  return nativeCount / letters.length < NATIVE_SHARE;
}
