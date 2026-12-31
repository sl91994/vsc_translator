/** Characters that take up two columns in the fonts of editors. */
const WIDE =
  /[\p{Script=Han}\p{Script=Hangul}\u3000-\u30ff\u31f0-\u31ff\uff01-\uff60\uffe0-\uffe6\p{Emoji_Presentation}]/u;

/** Characters that are drawn on top of the previous one. */
const COMBINING = /\p{M}|[\u200b-\u200d]/u;

/** Returns how many columns a text takes up. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) width += COMBINING.test(char) ? 0 : WIDE.test(char) ? 2 : 1;
  return width;
}
