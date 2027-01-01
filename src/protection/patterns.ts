/** How a protected part of the text is treated. */
export type TermKind =
  /** Shown as code. */
  | 'code'
  /** Shown as plain text. */
  | 'text'
  /** Replaced before sending, because it must never leave the machine. */
  | 'secret'
  /** Replaced before sending as well, since addresses can reveal internal systems. */
  | 'url';

/** Pattern of text that must not be translated. */
interface TermPattern {
  readonly kind: TermKind;
  /** Must have the `g` flag. If a group is captured, only that group is protected. */
  readonly pattern: RegExp;
}

/**
 * Credentials and personal data. Being too broad is harmless here, because the original
 * is restored locally. Only the translation of the surrounding text may suffer a little.
 */
const SECRETS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]+-----.*?(?:-----END [A-Z ]+-----|$)/g,
  // Provider-specific keys: AWS, GitHub, OpenAI and similar, Slack, Google, JWT, DeepL.
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,})/g,
  /\b[sr]k[-_][A-Za-z0-9_-]{16,}/g,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[\w-]{30,}/g,
  /\beyJ[\w-]{8,}\.[\w-]+(?:\.[\w-]+)?/g,
  /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?::fx)?/gi,
  // URLs with credentials.
  /\b[a-z][\w+.-]*:\/\/[^\s/:@]*:[^\s/@]+@\S+/gi,
  // Values assigned to a name that suggests a secret. Plain words are left alone, so that
  // "password: the password of the user" stays readable.
  /(?:passw(?:or)?d|passphrase|secret|token|credential|api[_-]?key|access[_-]?key)["']?\s*[:=]\s*["']?((?=[^\s"']*[\d!@#$%^&*+/=])[^\s"']{6,})/gi,
  // Long random strings.
  /(?<![\w/+-])(?=[\w/+-]*\d)(?=[\w/+-]*[A-Za-z])[\w/+-]{40,}={0,2}/g,
  /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
];

/** Web addresses. They come first, so that an address is always replaced as a whole. */
const URL = /\b(?:https?|wss?|ftp):\/\/[^\s<>"'`)\]]*[^\s<>"'`)\].,;:!?]/g;

/** Code and other technical notation, from the most to the least specific. */
const CODE: readonly RegExp[] = [
  /``[^`]+``|`[^`]+`/g,
  // Inline documentation tags such as {@link Foo} and :class:`Foo`.
  /\{@\w+[^}]*\}/g,
  /:[a-z]+:`[^`]+`/g,
  /<\/?[A-Za-z][^<>]*>/g,
  // Calls with arguments such as foo(bar(a), b + 1), but neither "file(s)" nor remarks in
  // parentheses, which have two words in a row.
  /(?<![\w$])(?!TODO|FIXME|XXX|HACK)[\w$]+(?:(?:\.|::|->|#)[\w$]+)*\((?!e?s\))(?![^()]*\p{L}{2} +\p{L}{2})(?:[^()]|\((?:[^()]|\([^()]*\))*\))+\)/gu,
  // Calls such as foo() and Foo::bar().
  /(?<![\w$])[\w$]+(?:(?:\.|::|->|#)[\w$]+)*\(\)/g,
  /(?<![\w$])[\w$]+(?:(?:::|->)[\w$]+)+/g,
  // Paths, either anchored or ending in a file name.
  /(?<![\w/.~])(?:~|\.{1,2})?\/[\w.@-]+(?:\/[\w.@-]+)*\/?(?<![.,])/g,
  /(?<![\w/])[\w.@-]+(?:\/[\w.@-]+)*\/[\w@-]+\.[A-Za-z]\w*/g,
  // Dotted names and file names. Parts need two characters, which excludes "e.g.".
  /(?<![\w$.])[\w$]{2,}(?:\.[A-Za-z_$][\w$]+)+(?![\w$])/g,
  // Command line options, variables and format specifiers.
  /(?<![\w`-])--?[A-Za-z][\w-]*(?:=[^\s,;)]+)?/g,
  /\$\{[^}]*\}|\$[A-Za-z_]\w*/g,
  /%(?:\(\w+\))?[-+#0]*\d*(?:\.\d+)?(?:l{0,2}[diufxXcsp]|q|v|w)\b/g,
  /(?<!\w)@[A-Za-z][\w-]*(?:\/[\w-]+)?/g,
  // Identifiers, but neither `_emphasis_` nor "URLs": camelCase, PascalCase, snake_case and UPPER_CASE.
  /\b[a-z][a-z0-9]*(?:[A-Z][A-Za-z0-9]*)+\b/g,
  /\b(?:[A-Z][a-z0-9]+){2,}[A-Z]*\b|\b[A-Z]{2,}[a-z0-9]{2,}[A-Za-z0-9]*\b/g,
  /(?<!\w)_*[A-Za-z][A-Za-z0-9]*(?:_+[A-Za-z0-9]+)+_*(?!\w)|(?<!\w)(?!_[A-Za-z0-9]+_(?!\w))_+[A-Za-z]\w*/g,
];

/** Notation that is kept but reads as normal text. */
const TEXT: readonly RegExp[] = [
  /\b(?:TODO|FIXME|XXX|HACK)\b(?:\([^)]*\))?/g,
  /(?<![\w&])#\d+\b/g,
  // Footnotes such as [^1] and emoji such as :rocket: in Markdown.
  /\[\^[\w-]+\]/g,
  /(?<![\w:]):[a-z][\w+-]*:(?![\w:])/g,
  /\b(?:RFC|CVE|ISO|PEP)[- ]?\d[\d-]*\b/g,
  /\b(?:v\d+(?:\.\d+)*|\d+(?:\.\d+){2,})(?:-[\w.]+)?\b/g,
];

/**
 * Quoted code in the messages of compilers and linters. Apostrophes as in "can't" are not
 * quotes. Backticks are matched here as well, so that a quote inside of them is left alone.
 */
export const QUOTED_CODE =
  /`[^`\n]+`|(?<![\p{L}\d_])'[^'\n]+'(?![\p{L}\d_])|(?<![\p{L}\d_])"[^"\n]+"(?![\p{L}\d_])|‘[^’\n]+’|“[^”\n]+”/gu;

/** Names in messages that stand there without quotes, which Go in particular does. */
export const UNQUOTED_NAMES: readonly RegExp[] = [
  // Names after a colon at the end, as in "undefined: count" and "missing properties: id, name".
  /(?<=:\s)[\w$.[\]]+(?:, [\w$.[\]]+)*(?=$|,? and \d+ more\b)/g,
  // Members of short names, as in "s.Missing undefined".
  /(?<![\w$.])[\w$]+(?:\.[A-Za-z_$][\w$]+)+(?![\w$])/g,
  // References as in "expected i32, found &'static str".
  /(?<![\w&])&(?:'\w+ )?(?:mut )?[\w$:<>[\]]+/g,
  // Capitalized words within a sentence, as in "missing method Area".
  /(?<=(?:^|[\s(])\p{Ll}[\p{Ll}\d]*,?\s\(?)\p{Lu}[\w$]*(?:\{\})?(?![\w$])/gu,
];

/** All patterns. When matches overlap, the earlier pattern wins. */
export const TERM_PATTERNS: readonly TermPattern[] = [
  { kind: 'url', pattern: URL },
  ...SECRETS.map((pattern): TermPattern => ({ kind: 'secret', pattern })),
  ...CODE.map((pattern): TermPattern => ({ kind: 'code', pattern })),
  ...TEXT.map((pattern): TermPattern => ({ kind: 'text', pattern })),
];
