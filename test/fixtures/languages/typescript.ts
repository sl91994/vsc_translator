const url = 'https://example.com/a';
const s = '/* not a comment */';

/**
 * Acquire the lock before touching the cache.
 * Otherwise writers may race.
 */
export function f(): void {}
