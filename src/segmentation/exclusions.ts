/** Four words in a row, which code does not start with unless a call follows. */
const SENTENCE = /^\p{L}[\p{L}'-]*(?:,? [\p{L}'-]+){3,}(?=[\s.,:;!?]|$)/u;

/** Beginning of a Japanese or Chinese text. Code hardly ever starts like this. */
const IDEOGRAPHIC_START = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** Tag around the documentation of C# or F#, which is not code although it looks like it. */
const DOCUMENTATION_TAG =
  /^<(?:summary|remarks|returns|value|example|para|param|typeparam|exception|description)\b/;

/** Statements and other lines that are code in most languages. */
const CODE: readonly RegExp[] = [
  // Ends like a statement or block, and contains more than words.
  /[=(){}[\]].*[;{]$/,
  /^[)\]}]+[;,)]*$/,
  // A block on a single line, but not a tag such as {@link x}.
  /\{(?:\s.*)?\}[;,)]*$/,
  /^\}|^\{.*\}$/,
  // Declarations and imports.
  /^(?:export\s+|pub(?:\([a-z]+\))?\s+|async\s+)*(?:const|let|var|fn|func|def|class|function|struct|enum|type|static)\s+[\w$<>*&[\]]+\s*(?:[:=({<;]|$)/,
  /^(?:import|from|use|require|include|using|package)\s+[\w.*{}'"<>:/@-]+(?:\s+import\s.+|\s+from\s.+|\s+as\s+\w+|::.*)?;?$/,
  /^#\s*(?:include|define|ifdef|ifndef|endif|pragma)\b/,
  // Control flow with its condition in parentheses or a colon at the end.
  /^(?:\}?\s*else\s+)?(?:if|for|while|switch|catch)\s*\(.*\)\s*(?:\{|\S+\(.*\);?|return\b.*)?$/,
  /^(?:if|elif|for|while|with|except)\s.*[=(<>.\])].*:$/,
  /^return\s+[\w.$]*(?:[([{]|;$|[-+*/]\s)/,
  // Assignments and calls.
  /^(?:[\w$]+\s+)?[\w$.[\]"'>-]+\s*(?:[-+*/|&^%]|<<|>>|:)?=(?!=)\s*\S/,
  /^(?:await\s+)?[\w$]+(?:(?:\.|::|->)[\w$]+)*!?\(.*\)[;,)]*$/,
  /^<\/?[A-Za-z][\w.-]*(?:\s[^<>]*)?>(?:.*<\/[\w.-]+>)?$/,
];

/** Words that only license texts and copyright notices contain. */
const LICENSE =
  /\bcopyright\b|\(c\)\s*\d{4}|©|\bSPDX-License|\blicensed under\b|\bpermission is hereby granted\b|\ball rights reserved\b/i;

/** Tells whether a line starts like a sentence. */
export function isSentence(text: string): boolean {
  return SENTENCE.test(text) || IDEOGRAPHIC_START.test(text);
}

/** Tells whether a line is code that was turned off rather than text. */
export function isCommentedOutCode(text: string): boolean {
  if (isSentence(text) || DOCUMENTATION_TAG.test(text)) return false;
  return CODE.some((pattern) => pattern.test(text));
}

/** Tells whether a comment is a license or copyright notice. */
export function isLicense(texts: readonly string[]): boolean {
  return texts.some((text) => LICENSE.test(text));
}
