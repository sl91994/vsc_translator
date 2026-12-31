/** Instructions for tools. They look like comments but are not written for people. */
const DIRECTIVES: readonly RegExp[] = [
  /^(?:eslint|tslint|jshint|jslint|stylelint|biome|oxlint|prettier|deno|dprint|cspell|rubocop|shellcheck|nosonar|nolint|nosec|lint)(?:[-:](?:\S)|\s+(?:disable|enable|ignore)\b|$)/i,
  /^@ts-(?:ignore|expect-error|nocheck|check)\b/,
  /^(?:istanbul|c8|v8|node:coverage)\s+ignore\b/,
  /^(?:noqa|noinspection|pylint|flake8|ruff|mypy|pyright|isort|yapf|fmt|type)\s*:\s*\S/i,
  /^(?:noqa|NOLINT(?:NEXTLINE|BEGIN|END)?)\b(?!\s+\w+\s+\w+\s+\w+)/,
  /^clang-format\s+(?:on|off)\b/,
  /^#?(?:end)?region\b/i,
  /^!\s*\//,
  /^-\*-.*-\*-$/,
  /^(?:vim?|ex)\s*:\s*\S/,
  /^(?:coding|encoding)\s*[:=]/,
  /^go:[a-z]+\b/,
  /^\+build\b/,
  /^[#@]\s*sourceMappingURL=/,
  /^[#@]__\w+__$/,
  /^<(?:reference|amd-module)\b/,
  /^webpack\w+\s*:/,
  /^@(?:jsx|jest-environment|vitest-environment|flow|format|generated)\b/,
];

/** Tells whether a comment line is an instruction for a tool such as a linter. */
export function isDirective(text: string): boolean {
  return DIRECTIVES.some((pattern) => pattern.test(text));
}
