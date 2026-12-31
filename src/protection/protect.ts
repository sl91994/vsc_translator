import { hasWord } from '../segmentation/language';
import { QUOTED_CODE, TERM_PATTERNS, UNQUOTED_NAMES, type TermKind } from './patterns';

/** Fixed translations by source term. `null` keeps the term as it is. */
export type Glossary = Readonly<Record<string, string | null>>;

/** Marks a text as the message of a compiler or similar tool, which contains pieces of code. */
export interface MessageContext {
  /** Names in the code that the message is about. Tools often do not mark them. */
  readonly names: readonly string[];
}

/** Piece of text prepared for a provider. */
export type SourcePart =
  | { readonly type: 'text'; readonly value: string }
  | { readonly type: 'term'; readonly term: Term };

/** Part of the text that must come back unchanged. */
interface Term {
  /** What the provider receives. Differs from the original for secrets and addresses. */
  readonly sent: string;
  /** What the user sees. Differs from the original for glossary terms. */
  readonly display: string;
  readonly isCode: boolean;
}

/** Piece of a finished translation. */
export interface RichPart {
  readonly value: string;
  readonly isCode: boolean;
}

/** Finished translation with the protected terms put back. */
export interface RestoredText {
  readonly parts: readonly RichPart[];
  /** Terms that the provider lost. The user should be told about them. */
  readonly missing: readonly string[];
}

/**
 * Spaces after punctuation that already includes a gap. Services add them in Japanese and
 * Chinese texts, mostly next to protected terms.
 */
const SPACE_AFTER_WIDE = /(?<=[、。，．！？：；（）「」『』【】])[ \t]+/g;

/** Names that are sent instead of terms, by the kind of the term. */
type Replacements = Partial<Record<TermKind, string>>;

/** Kinds of terms that are always replaced before sending. */
const REPLACEMENTS: Replacements = { secret: 'HIDDEN', url: 'URL' };

/**
 * In messages, code is replaced as well. It does not leave the machine then, and the same
 * problem with other names is found in the cache.
 */
const MESSAGE_REPLACEMENTS: Replacements = { ...REPLACEMENTS, code: 'CODE' };

/** Match of a protected term in the original text. */
interface Match {
  readonly start: number;
  readonly end: number;
  readonly kind: TermKind;
  readonly display?: string | undefined;
}

/**
 * Splits text into translatable parts and terms that must survive the translation.
 *
 * @param message Has to be given if the text is a message of a compiler or similar tool.
 */
export function protect(
  text: string,
  glossary: Glossary = {},
  message?: MessageContext,
): SourcePart[] {
  const replacements = message ? MESSAGE_REPLACEMENTS : REPLACEMENTS;
  const matches: Match[] = [];
  const add = (match: Match): void => {
    const overlaps = matches.some((other) => match.start < other.end && other.start < match.end);
    if (!overlaps && match.end > match.start) matches.push(match);
  };

  for (const { kind, pattern } of TERM_PATTERNS) {
    if (!REPLACEMENTS[kind]) continue;
    for (const [start, end] of findAll(text, pattern)) add({ start, end, kind });
  }
  const quoted = message ? findAll(text, QUOTED_CODE) : [];
  for (const [start, end] of quoted) {
    add({ start, end, kind: 'code', display: withBackticks(text.slice(start, end)) });
  }
  // The user's own terms take precedence over everything but hidden terms. Longer ones come
  // first, so that "race condition" wins over "race".
  const entries = Object.entries(glossary).sort(([a], [b]) => b.length - a.length);
  for (const [term, translation] of entries) {
    if (term.trim() === '') continue;
    const pattern = new RegExp(`(?<!\\w)${escapeRegExp(term.trim())}(?!\\w)`, 'gi');
    for (const [start, end] of findAll(text, pattern)) {
      add({ start, end, kind: 'text', display: translation ?? undefined });
    }
  }
  if (message) {
    // A tool that uses quotes does so for all names, so other words are ordinary ones.
    const names = quoted.length === 0 ? message.names.filter(Boolean).map(escapeRegExp) : [];
    const patterns = [...UNQUOTED_NAMES];
    if (names.length > 0) {
      patterns.push(new RegExp(`(?<![\\w$])(?:${names.join('|')})(?:\\{\\})?(?![\\w$])`, 'g'));
    }
    for (const pattern of patterns) {
      for (const [start, end] of findAll(text, pattern)) add({ start, end, kind: 'code' });
    }
  }
  for (const { kind, pattern } of TERM_PATTERNS) {
    if (REPLACEMENTS[kind]) continue;
    for (const [start, end] of findAll(text, pattern)) add({ start, end, kind });
  }

  matches.sort((a, b) => a.start - b.start);
  const parts: SourcePart[] = [];
  /** Names that are sent instead of terms. The same term always gets the same name. */
  const sentNames = new Map<string, string>();
  let position = 0;
  for (const { start, end, kind, display } of matches) {
    if (start > position) parts.push({ type: 'text', value: text.slice(position, start) });
    const original = text.slice(start, end);
    const replacement = replacements[kind];
    if (replacement && !sentNames.has(original)) {
      sentNames.set(original, `${replacement}${sentNames.size + 1}`);
    }
    parts.push({
      type: 'term',
      term: {
        sent: sentNames.get(original) ?? original,
        display: display ?? original,
        isCode: kind === 'code' || kind === 'url',
      },
    });
    position = end;
  }
  if (position < text.length) parts.push({ type: 'text', value: text.slice(position) });
  return parts;
}

/** Splits text that is shown without a translation, so that its terms still look like code. */
export function describeOriginal(text: string, message?: MessageContext): RichPart[] {
  return protect(text, {}, message).map((part) =>
    part.type === 'text'
      ? { value: part.value, isCode: false }
      : { value: part.term.display, isCode: part.term.isCode },
  );
}

/** Tells whether anything is left to translate once the terms are set aside. */
export function hasTranslatableText(parts: readonly SourcePart[]): boolean {
  return parts.some((part) => part.type === 'text' && hasWord(part.value));
}

/** Piece of a provider's answer, in which terms still have the form they were sent in. */
export interface AnswerPart {
  readonly type: 'text' | 'term';
  readonly value: string;
}

/** Puts the original terms back into an answer and reports those that were lost. */
export function restore(
  source: readonly SourcePart[],
  answer: readonly AnswerPart[],
): RestoredText {
  const terms = source.flatMap((part) => (part.type === 'term' ? [part.term] : []));
  const bySent = new Map(terms.map((term) => [term.sent, term]));
  const found = new Set<string>();

  const marked = new Set(
    answer.flatMap(({ type, value }) => (type === 'term' ? [value.trim()] : [])),
  );
  const unmarked = [...bySent.keys()].filter((sent) => !marked.has(sent));
  const parts = answer
    .flatMap((part) => findUnmarked(part, unmarked))
    .map(({ type, value }): RichPart => {
      const term = type === 'term' ? bySent.get(value.trim()) : undefined;
      if (!term) return { value: value.replace(SPACE_AFTER_WIDE, ''), isCode: false };
      found.add(term.sent);
      return { value: term.display, isCode: term.isCode };
    });
  const text = parts.map(({ value }) => value.toLowerCase()).join('');
  const missing = [...bySent.values()].filter(
    // Some services translate a term by themselves, and with luck as the user wants it.
    ({ sent, display }) =>
      !found.has(sent) && (display === sent || !text.includes(display.toLowerCase())),
  );
  return {
    parts: parts.filter((part) => part.value !== ''),
    missing: missing.map((term) => term.display),
  };
}

/** Finds terms that came back intact but without their markup, as language models do it. */
function findUnmarked(part: AnswerPart, terms: readonly string[]): AnswerPart[] {
  if (part.type === 'term' || terms.length === 0) return [part];
  const pattern = [...terms]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|');
  // Odd elements are the terms, since the pattern has one group.
  return part.value
    .split(new RegExp(`(?<![A-Za-z0-9_])(${pattern})(?![A-Za-z0-9_])`))
    .map((value, index): AnswerPart => ({ type: index % 2 === 1 ? 'term' : 'text', value }));
}

/** Replaces the quotes around code by backticks, unless the code contains some itself. */
function withBackticks(quoted: string): string {
  const code = quoted.slice(1, -1);
  return code.includes('`') ? code : `\`${code}\``;
}

/** Returns the ranges matched by a pattern, or by its first group if there is one. */
function findAll(text: string, pattern: RegExp): [start: number, end: number][] {
  return [...text.matchAll(pattern)].map((match) => {
    const value = match[1] ?? match[0];
    const start = match.index + match[0].lastIndexOf(value);
    return [start, start + value.length];
  });
}

/** Escapes text for literal use in a regular expression. */
function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
}
