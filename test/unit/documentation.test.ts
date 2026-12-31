import { describe, expect, it } from 'vitest';
import { describeOriginal, hasTranslatableText, protect } from '../../src/protection/protect';
import { joinBlocks, limitLength, parseDocumentation, toBlocks } from '../../src/ui/documentation';
import { renderSegment } from '../../src/ui/markdown';

/** Renders a hover, with «» around everything that would be sent to a service. */
function render(markdown: string): string {
  return joinBlocks(
    parseDocumentation(markdown).map((block) => {
      const texts = block.segments.map((segment) => {
        const original = describeOriginal(segment.text);
        const isSent = hasTranslatableText(protect(segment.text));
        const mark = (value: string): { value: string; isCode: boolean } => ({
          value,
          isCode: false,
        });
        const parts = isSent ? [mark('«'), ...original, mark('»')] : original;
        return renderSegment({ segment, parts }, block.links);
      });
      return [block, block.layout(texts)];
    }),
  );
}

// The samples have the form that the language servers really use.
describe('parseDocumentation', () => {
  it('does not send the value of a string in the code', () => {
    expect(render('value of literal: ` my secret text `')).not.toContain('«');
    expect(render('value of literal (truncated up to newline): ` a b `')).not.toContain('«');
  });

  it('keeps the structure of a rust-analyzer hover', () => {
    const hover = [
      '\n```rust\nsample::Client\n```\n\n```rust\nstruct Client {\n    host: String,\n}\n```\n\n---\n',
      'size = 24 (0x18), align = 0x8, needs Drop\n\n---\n',
      '`T` = `String`\n\n---\n',
      'A client for the *remote* service, see [`Vec`](https://doc.rust-lang.org/a.html#b) and\n[`get`].\n',
      '# Examples\n',
      '```rust\nlet client = Client::new("host");\n\nclient.send();\n```\n',
      '* Keeps connections\n  open.\n* Retries [`MAX`](https://docs.rs/x) times.\n',
      '[`get`]: str::get',
    ].join('\n');
    expect(render(hover)).toBe(
      [
        '```rust\nsample::Client\n```',
        '```rust\nstruct Client {\n    host: String,\n}\n```',
        '---',
        'size \\= 24 \\(0x18\\), align \\= 0x8, needs Drop'.replaceAll('\\=', '='),
        '---',
        '`T` = `String`',
        '---',
        '«A client for the remote service, see [`Vec`](<https://doc.rust-lang.org/a.html#b>) and `get`\\.»',
        '# «Examples»',
        '```rust\nlet client = Client::new("host");\n\nclient.send();\n```',
        '- «Keeps connections open\\.»\n- «Retries [`MAX`](<https://docs.rs/x>) times\\.»',
      ].join('\n\n'),
    );
  });

  it('reads the tags of the TypeScript extension', () => {
    const hover = [
      'Opens a host. See [close](command:_typescript.openJsDocLink?%5B%5D "Open").\n',
      '*@param* `host` — Name of the host.  \n',
      '*@throws* — When the host is empty.  \n',
      '*@example*  \n```ts\nconnect();\n```',
    ].join('\n');
    expect(render(hover)).toBe(
      [
        '«Opens a host\\. See close\\.»',
        '`@param host` «Name of the host\\.»',
        '`@throws` «When the host is empty\\.»',
        '```ts\nconnect();\n```',
      ].join('\n\n'),
    );
  });

  it('reads docstrings in which Pyright breaks every line', () => {
    const hover = [
      'Args:  \n&nbsp;&nbsp;&nbsp;&nbsp;host: Name of the host,  ',
      '&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;without the scheme.  ',
      '&nbsp;&nbsp;&nbsp;&nbsp;retries (int): How often to try.\n',
      'Parameters\n----------\nx : ndarray  \n&nbsp;&nbsp;&nbsp;&nbsp;First array.\n',
      'First line.  \nSecond line.',
    ].join('\n');
    expect(render(hover)).toBe(
      [
        '«Args\\:»',
        '`host:` «Name of the host, without the scheme\\.»',
        '`retries (int):` «How often to try\\.»',
        '## «Parameters»',
        '`x : ndarray` «First array\\.»',
        '«First line\\.»',
        '«Second line\\.»',
      ].join('\n\n'),
    );
  });

  it('keeps links that only lead to other pages', () => {
    expect(render('[`main.Client` on pkg.go.dev](https://pkg.go.dev/x)')).toBe(
      '[main\\.Client on pkg\\.go\\.dev](<https://pkg.go.dev/x>)',
    );
    expect(render('It uses [SplitN](file:///a.go#3,1).')).toBe(
      '«It uses [`SplitN`](<file:///a.go#3,1>)\\.»',
    );
    // Two targets for the same code cannot be told apart in the translation.
    expect(render('Either [`new`](https://a.com) or [`new`](https://b.com).')).toBe(
      '«Either `new` or `new`\\.»',
    );
  });

  it('keeps nested lists, quotes and tables', () => {
    expect(render('1. First\n2. Second\n   - Inner\n\n     ```\n     a\n\n     b\n     ```')).toBe(
      '1. «First»\n2. «Second»\n   - «Inner»\n\n     ```\n     a\n\n     b\n     ```',
    );
    expect(render('> Quoted text\n>\n> ```\n> a\n>\n> b\n> ```')).toBe(
      '> «Quoted text»\n\n> ```\n> a\n>\n> b\n> ```',
    );
    expect(render('| Name | Use |\n|-|-|\n| `a\\|b` | Some text |')).toBe(
      '| «Name» | «Use» |\n| - | - |\n| `a\\|b` | «Some text» |',
    );
  });

  it('never passes on commands, images or HTML', () => {
    expect(render('[Run this](command:vscTranslator.clearCache)')).toBe('Run this');
    expect(render('Use [`x`](command:evil) and [`y`](javascript:evil) here')).toBe(
      '«Use `x` and `y` here»',
    );
    expect(render('Some ![icon](https://e.com/x.png) text')).toBe('«Some text»');
    expect(render('<div onclick="x">Block text</div>')).toBe('«Block text»');
    expect(render('A &lt;img src=x&gt; tag')).toBe('«A `<img src=x>` tag»');
  });

  it('cannot be tricked into closing a code block early', () => {
    expect(render('````md\n```\n[x](command:evil)\n```\n````')).toBe(
      '````md\n```\n[x](command:evil)\n```\n````',
    );
  });
});

describe('limitLength', () => {
  /** Creates one block per length. */
  const blocksOf = (...lengths: number[]): ReturnType<typeof toBlocks> =>
    toBlocks(lengths.map((length) => ({ text: 'a'.repeat(length) })));

  it.each([
    [[2000, 3000], 2, false],
    [[2000, 3000, 1], 2, true],
    [[5001, 10], 0, true],
  ])('cuts blocks with %j characters', (lengths, count, isCut) => {
    const result = limitLength(blocksOf(...lengths));
    expect(result.blocks).toHaveLength(count);
    expect(result.isCut).toBe(isCut);
  });
});
