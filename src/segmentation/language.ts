/** Characters of Japanese. Kana alone would miss short texts such as "初期化". */
const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** A word. In Chinese and Japanese a single character can be one, such as "値" (value). */
const WORD = /\p{L}{2}|\p{Script=Han}/u;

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

/** Tells whether a text contains at least one real word. */
export function hasWord(text: string): boolean {
  return WORD.test(text);
}

/**
 * Tells whether the characters of a text show that it is written in a language. Languages that
 * share their script with English, such as French, are never recognized.
 */
export function isWrittenIn(text: string, language: string): boolean {
  if (language === 'ja') return JAPANESE.test(text);
  // Kana is unique to Japanese, whereas Han characters alone could also be Japanese.
  if (language.startsWith('zh') && SCRIPT_BY_LANGUAGE['ja']?.test(text)) return false;
  return SCRIPT_BY_LANGUAGE[language]?.test(text) ?? false;
}

/**
 * Tells whether text is worth sending. This is a local check, so it only skips clear cases:
 * a language that shares its script with others, such as French, cannot be recognized.
 *
 * @param ownLanguage Language in which the user writes, if that is what should be translated.
 */
export function needsTranslation(
  text: string,
  targetLanguage: string,
  ownLanguage?: string,
): boolean {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (!hasWord(text)) return false;

  if (targetLanguage === 'en') {
    if (letters.some((letter) => letter > '\u007f')) return true;
    // Nothing tells a French comment without accents from an English one.
    return ownLanguage !== undefined && ownLanguage !== 'en' && !SCRIPT_BY_LANGUAGE[ownLanguage];
  }

  const script = SCRIPT_BY_LANGUAGE[targetLanguage];
  if (!script?.test(text) || !isWrittenIn(text, targetLanguage)) return true;

  const native = targetLanguage === 'ja' ? JAPANESE : script;
  const nativeCount = letters.filter((letter) => native.test(letter)).length;
  return nativeCount / letters.length < NATIVE_SHARE;
}
