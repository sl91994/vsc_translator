import { describe, expect, it } from 'vitest';
import { encode } from '../../src/protection/markup';
import { describeOriginal, protect } from '../../src/protection/protect';
import { renderSegment } from '../../src/ui/markdown';
import { readCode, toOriginalText, toProblemBlock, type Problem } from '../../src/ui/problem';

/** Returns what a service receives for a message. */
function sent(message: string, ...names: string[]): string {
  return encode(protect(message, {}, { names }), 'brackets').replace(/⟦(.*?)⟧/g, '$1');
}

/** Creates a problem without notes. */
function problem(overrides: Partial<Problem>): Problem {
  return { message: '', related: [], ...overrides };
}

/** Lays out a problem without translating it. */
function render(item: Problem): string | undefined {
  const block = toProblemBlock(item);
  return block?.layout(
    block.segments.map((segment) =>
      renderSegment({ segment, parts: describeOriginal(segment.text, { names: [] }) }, block.links),
    ),
  );
}

describe('messages of real tools', () => {
  it.each([
    // TypeScript
    [
      `Type '"c"' is not assignable to type '"a" | "b"'.`,
      'Type CODE1 is not assignable to type CODE2.',
    ],
    [
      "The 'this' context of type 'void' is not assignable to method's 'this' of type 'Date'.",
      "The CODE1 context of type CODE2 is not assignable to method's CODE1 of type CODE3.",
    ],
    [
      "Type 'User' is missing the following properties from type 'Promise<User>': then, catch, [Symbol.toStringTag]",
      'Type CODE1 is missing the following properties from type CODE2: CODE3',
    ],
    [
      "Type 'A' is missing the following properties from type 'B': id, name, and 3 more.",
      'Type CODE1 is missing the following properties from type CODE2: CODE3, and 3 more.',
    ],
    [
      "Expression can't be used to index type '{ a: 1 }'.",
      "Expression can't be used to index type CODE1.",
    ],
    // Rust
    ['the `use` of `std::fmt`', 'the CODE1 of CODE2'],
    ["`'a` must outlive `'b`", 'CODE1 must outlive CODE2'],
    // C++
    [
      "No viable conversion to 'std::string' (aka 'basic_string<char>')",
      'No viable conversion to CODE1 (aka CODE2)',
    ],
    ['‘foo’ was not declared in this scope', 'CODE1 was not declared in this scope'],
    // ESLint
    [
      "React Hook useEffect has a missing dependency: 'count'. Either include it or remove the array.",
      'React Hook CODE1 has a missing dependency: CODE2. Either include it or remove the array.',
    ],
    // Paths must not leave the machine either.
    ["Cannot find module '/home/me/secret/x'", 'Cannot find module CODE1'],
  ])('hides the code in: %s', (message, expected) => {
    expect(sent(message)).toBe(expected);
  });

  it.each([
    ['undefined: total', ['total'], 'undefined: CODE1'],
    ['total declared and not used', ['total'], 'CODE1 declared and not used'],
    [
      's.Missing undefined (type Shape has no field)',
      ['Missing'],
      'CODE1 undefined (type CODE2 has no field)',
    ],
    [
      'cannot use Square{} as Shape value: Square does not implement Shape (missing method Area)',
      ['Square', 'Shape'],
      'cannot use CODE1 as CODE2 value: CODE3 does not implement CODE2 (missing method CODE4)',
    ],
    ["expected i32, found &'static str", [], 'expected i32, found CODE1'],
    // The quotes tell the name and the ordinary word apart.
    ['borrow of moved value: `value`', ['value'], 'borrow of moved value: CODE1'],
  ])('hides names without quotes in: %s', (message, names, expected) => {
    expect(sent(message, ...names)).toBe(expected);
  });

  it('sends the same text for the same problem with other names', () => {
    expect(sent("Cannot find name 'foo'.")).toBe(sent("Cannot find name 'bar'."));
  });
});

describe('readCode', () => {
  it('finds the code that rust-analyzer replaces by a label', () => {
    const label = 'Click for full compiler diagnostic';
    expect(
      readCode(
        label,
        'rust-analyzer-diagnostics-view:/1',
        '\u001b[1m\u001b[91merror[E0308]\u001b[0m\u001b[1m: mismatched types\u001b[0m\n',
      ),
    ).toEqual({ code: 'E0308', codeTarget: 'https://doc.rust-lang.org/error_codes/E0308.html' });
    expect(readCode(label, undefined, 'warning: unused variable\nerror[E0308]')).toEqual({});
  });

  it('keeps the code of other tools', () => {
    expect(readCode(2322, undefined, undefined)).toEqual({ code: '2322' });
    expect(readCode('no-var', 'https://eslint.org/no-var', 'error[E1]: x')).toEqual({
      code: 'no-var',
      codeTarget: 'https://eslint.org/no-var',
    });
    expect(readCode(undefined, undefined, undefined)).toEqual({});
  });
});

describe('toProblemBlock', () => {
  it('keeps the lines, the code and the notes', () => {
    const item = problem({
      message: 'mismatched types\n  expected `i32`, found `&str`\n\tString',
      source: 'rustc',
      code: 'E0308',
      codeTarget: 'https://doc.rust-lang.org/error-index.html#E0308',
      related: [
        { message: ' ', label: 'a.rs(1, 1)', target: 'file:///a.rs#L1,1' },
        {
          message: 'expected due to this',
          label: 'main.rs(9, 16)',
          target: 'file:///main.rs#L9,16',
        },
      ],
    });
    expect(render(item)).toBe(
      [
        'mismatched types  ',
        '\u00a0\u00a0expected `i32`, found `&str`  ',
        '\u00a0\u00a0\u00a0\u00a0`String` [rustc\\(E0308\\)](<https://doc.rust-lang.org/error-index.html#E0308>)',
        '',
        '- [main\\.rs\\(9, 16\\)](<file:///main.rs#L9,16>): expected due to this',
      ].join('\n'),
    );
    const block = toProblemBlock(item);
    expect(block?.statements).toEqual(['mismatched types', 'expected `i32`, found `&str`']);
    expect(toOriginalText(item)).toBe(
      'mismatched types\n  expected `i32`, found `&str`\n\tString rustc(E0308)',
    );
  });

  it('links addresses, but never commands', () => {
    const text = render(
      problem({
        message: 'visit https://example.com/lint. or [x](command:evil)',
        code: '1',
        codeTarget: 'command:evil',
      }),
    );
    expect(text).toContain('[`https://example.com/lint`](<https://example.com/lint>)');
    expect(text).not.toMatch(/\]\(<?command/);
    expect(text).toMatch(/\\\(1\\\)$/);
  });

  it('skips empty messages', () => {
    expect(toProblemBlock(problem({ message: ' \n ' }))).toBeUndefined();
  });
});
