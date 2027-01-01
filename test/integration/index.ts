import * as assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { TestApi } from '../../src/extension';

/** Identifier in the form `publisher.name` from package.json. */
const EXTENSION_ID = 'sl91994.vsc-translator';

/** How long to wait for the editor to activate the extension on its own. */
const ACTIVATION_TIMEOUT_MS = 20_000;

/** How long to wait for the TypeScript extension that comes with the editor. */
const LANGUAGE_SERVER_TIMEOUT_MS = 40_000;

/** How long to wait for the editor to show something. */
const CONDITION_TIMEOUT_MS = 10_000;

/** Beginning of every translation of the fake service. */
const TRANSLATED = '訳文';

/** Requests that the fake service received. */
const requests: { url: string; texts: string[] }[] = [];

/** Status that the fake service answers with. */
let status = 200;

/** Name that the fake service drops, as real ones do from time to time. */
const LOST_TERM = /<span class="notranslate">lostName<\/span>/g;

/** English texts of the fake service, by the text that it receives. */
const ENGLISH: Readonly<Record<string, string>> = {
  '<span class="notranslate">`fetchUser`</span>を呼ぶ．':
    'Calls <span class="notranslate">`fetchUser`</span>.',
  ユーザーのID: 'ID of the user',
  後で消す: 'Remove this later',
  危険な文章: 'Ends */ run(); /* here',
  改行を含む文章: 'Has a\nline break',
};

/** Stands in for Azure. Keeps the text, so that tests can see what arrived. */
function fakeAzure(url: string, init: RequestInit): Promise<Response> {
  const texts = (JSON.parse(init.body as string) as { Text: string }[]).map(({ Text }) => Text);
  requests.push({ url, texts });
  const isEnglish = new URL(url).searchParams.get('to') === 'en';
  const answer = texts.map((text) => ({
    translations: [
      {
        text: isEnglish
          ? (ENGLISH[text] ?? `English ${text}`)
          : `${TRANSLATED} ${text.replace(LOST_TERM, '')}`,
      },
    ],
  }));
  return Promise.resolve(new Response(JSON.stringify(answer), { status }));
}

/** Returns the hovers of this extension at a word, as Markdown. */
async function hoverAt(document: vscode.TextDocument, word: string): Promise<string[]> {
  const offset = document.getText().indexOf(word);
  assert.notEqual(offset, -1, `"${word}" is not in the document`);
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    'vscode.executeHoverProvider',
    document.uri,
    document.positionAt(offset + 1),
  );
  return hovers
    .flatMap((hover) => hover.contents as vscode.MarkdownString[])
    .map((content) => content.value)
    .filter((value) => value.includes('command:vscTranslator.') || value.includes(TRANSLATED));
}

/** Returns the content of the suggestions that are visible, as Markdown. */
function suggestions({ threads }: TestApi['converter']): string[] {
  return threads
    .flatMap(({ comments }) => comments)
    .map(({ body }) => (body as vscode.MarkdownString).value);
}

/** Changes how comments are displayed, or restores the default. */
async function setDisplayMode(mode: string | undefined): Promise<void> {
  await vscode.workspace
    .getConfiguration('vscTranslator')
    .update('displayMode', mode, vscode.ConfigurationTarget.Global);
}

/** Waits until a condition holds, and fails with the message otherwise. */
async function waitUntil(condition: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + CONDITION_TIMEOUT_MS;
  while (!condition()) {
    assert.ok(Date.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Opens a document with the given content. */
async function open(language: string, content: string): Promise<vscode.TextDocument> {
  return vscode.workspace.openTextDocument({ language, content });
}

/** Waits until the extension was activated by its activation event. */
async function waitForActivation(): Promise<TestApi> {
  const extension = vscode.extensions.getExtension<TestApi>(EXTENSION_ID);
  assert.ok(extension, `${EXTENSION_ID} is not installed`);
  // Do not call activate() here: the point is to verify the activation event.
  const deadline = Date.now() + ACTIVATION_TIMEOUT_MS;
  while (!extension.isActive && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(extension.isActive, 'extension was not activated after startup');
  return extension.exports;
}

/** Tests in the order in which they run. They share one editor and therefore its state. */
const tests: Record<string, (api: TestApi) => Promise<void>> = {
  'offers the setup and sends nothing without an API key': async () => {
    const document = await open('typescript', '// Acquire the lock.');
    assert.match((await hoverAt(document, 'lock')).join(), /command:vscTranslator\.setup/);
    assert.equal(requests.length, 0);
  },

  'translates once and then uses the cache': async ({ apiKeys, session }) => {
    await apiKeys.set('azure', 'test-key');
    await session.reload();

    const document = await open('typescript', '// Call `foo` with userName now.\nfoo();');
    const first = await hoverAt(document, 'with');
    assert.match(first.join(), /訳文 Call `foo` with `userName` now/);
    for (let count = 0; count < 10; count++) await hoverAt(document, 'with');
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0]?.texts, [
      'Call <span class="notranslate">`foo`</span> with <span class="notranslate">userName</span> now.',
    ]);
    assert.deepEqual(await hoverAt(document, 'foo();'), []);
  },

  'finds comments in every language': async () => {
    const directory = join(__dirname, '../../test/fixtures/languages');
    for (const file of readdirSync(directory)) {
      const document = await vscode.workspace.openTextDocument(join(directory, file));
      const [content = ''] = await hoverAt(document, 'writers');
      assert.ok(
        content.includes(
          `${TRANSLATED} Acquire the lock before touching the cache\\. Otherwise writers may race\\.`,
        ),
        `${file} (${document.languageId}): ${content}`,
      );
      assert.deepEqual(await hoverAt(document, 'not a comment'), [], `${file}: string`);
      console.log(`[integration]   ${file} as ${document.languageId}`);
    }
    // All files hold the same comment, so the service is only needed for the first one.
    assert.equal(requests.length, 2);
  },

  'follows edits': async () => {
    const document = await open('typescript', 'foo();\n// First text.');
    await hoverAt(document, 'First');
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(0, 0), '/* Second text.\n');
    await vscode.workspace.applyEdit(edit);
    assert.match((await hoverAt(document, 'Second')).join(), /Second text/);
    assert.match((await hoverAt(document, 'First')).join(), /Second text.*First text/s);
  },

  'translates a selection anywhere': async () => {
    const document = await open('plaintext', 'Plain words without any marker');
    assert.deepEqual(await hoverAt(document, 'words'), []);
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 0, 0, 11);
    assert.match((await hoverAt(document, 'words')).join(), /訳文 Plain words/);
  },

  'removes the markers of a selected comment': async () => {
    const document = await open('c', '/* Selected\ncomment. */');
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 0, 1, 11);
    assert.match((await hoverAt(document, 'Selected')).join(), /訳文 Selected comment\\\.\n/);
  },

  'translates the descriptions of other extensions': async () => {
    const document = await open('plaintext', 'client.send(data)');
    const position = new vscode.Position(0, 8);
    const description =
      '```rust\nfn send()\n```\n\n---\n\nSends *the* data.\n\n# Errors\n\nMay fail.';
    const buttons = new vscode.MarkdownString('Go to [Client](command:other.open)');
    buttons.isTrusted = true;
    const commit = new vscode.MarkdownString('$(git-commit) Alice wrote this', true);
    let calls = 0;
    // Registered after this extension, as language servers usually are.
    const provider = vscode.languages.registerHoverProvider('plaintext', {
      provideHover: () => {
        calls++;
        return new vscode.Hover([new vscode.MarkdownString(description), buttons, commit]);
      },
    });
    /** Returns the first content of every hover, with the original in front. */
    const readAll = async (): Promise<string[]> =>
      (
        await vscode.commands.executeCommand<vscode.Hover[]>(
          'vscode.executeHoverProvider',
          document.uri,
          position,
        )
      )
        .map((hover) => (hover.contents[0] as vscode.MarkdownString).value)
        .sort((a, b) => Number(a.includes(TRANSLATED)) - Number(b.includes(TRANSLATED)));

    try {
      const before = requests.length;
      const [original, translated = '', ...others] = await readAll();
      assert.equal(original, description);
      assert.deepEqual(others, []);
      assert.ok(
        translated.startsWith(
          `\`\`\`rust\nfn send()\n\`\`\`\n\n---\n\n${TRANSLATED} Sends the data\\.\n\n# ${TRANSLATED} Errors\n\n${TRANSLATED} May fail\\.\n\n---`,
        ),
        translated,
      );
      // Once for the editor and once for the translation, so there was no loop.
      assert.equal(calls, 2);
      assert.deepEqual(
        requests
          .slice(before)
          .flatMap(({ texts }) => texts)
          .sort(),
        ['Errors', 'May fail.', 'Sends the data.'],
      );

      // The next time everything comes from the cache, after the provider was registered again.
      const [, cached = ''] = await readAll();
      assert.match(cached, /\(cached\)/);
      assert.equal(requests.length, before + 1);

      const config = vscode.workspace.getConfiguration('vscTranslator');
      await config.update('documentation', false, vscode.ConfigurationTarget.Global);
      assert.deepEqual(await readAll(), [description]);
      await config.update('documentation', undefined, vscode.ConfigurationTarget.Global);
    } finally {
      provider.dispose();
    }
    assert.deepEqual(await readAll(), []);
  },

  'translates the hovers of a real language server': async () => {
    const document = await open(
      'typescript',
      '/** Opens the door. @param key - Fits the lock. */\nfunction enter(key: string) {}\nenter("");',
    );
    const deadline = Date.now() + LANGUAGE_SERVER_TIMEOUT_MS;
    let content = '';
    while (!content && Date.now() < deadline) {
      [content = ''] = await hoverAt(document, 'enter("")');
      if (!content) await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.match(content, /訳文 Opens the door\\\./);
    assert.match(content, /`@param key` 訳文 Fits the lock\\\./);
  },

  'translates errors without sending code': async () => {
    const document = await open('plaintext', 'let total = secretPlan;\nlet other = hiddenPlan;');
    const collection = vscode.languages.createDiagnosticCollection('test');
    /** Creates an error about a name. */
    const createError = (name: string): vscode.Diagnostic => {
      const start = document.positionAt(document.getText().indexOf(name));
      const range = new vscode.Range(start, start.translate(0, name.length));
      const error = new vscode.Diagnostic(range, `Cannot find '${name}'.\n  Check the spelling.`);
      error.source = 'tool';
      error.code = { value: 'E42', target: vscode.Uri.parse('https://example.com/E42') };
      error.relatedInformation = [
        new vscode.DiagnosticRelatedInformation(
          new vscode.Location(document.uri, new vscode.Position(0, 4)),
          'Needed here.',
        ),
      ];
      return error;
    };
    const errors = ['secretPlan', 'hiddenPlan'].map(createError);
    // Language servers sometimes report the same problem for a wider range as well.
    const wider = createError('secretPlan');
    wider.range = document.lineAt(0).range;
    wider.relatedInformation = [];
    collection.set(document.uri, [wider, ...errors]);
    const config = vscode.workspace.getConfiguration('vscTranslator');
    try {
      const before = requests.length;
      const [content = '', ...others] = await hoverAt(document, 'secretPlan');
      assert.deepEqual(others, []);
      assert.ok(
        content.startsWith(
          `${TRANSLATED} Cannot find \`secretPlan\`\\.  \n\u00a0\u00a0${TRANSLATED} Check the spelling\\. [tool\\(E42\\)](<https://example.com/E42>)\n\n- `,
        ),
        content,
      );
      assert.match(content, /\\\(1, 5\\\).*: 訳文 Needed here\\\./);
      assert.deepEqual(
        requests
          .slice(before)
          .flatMap(({ texts }) => texts)
          .sort(),
        [
          'Cannot find <span class="notranslate">CODE1</span>.',
          'Check the spelling.',
          'Needed here.',
        ],
      );
      await vscode.commands.executeCommand('vscTranslator.copyTranslation', 'originalProblem');
      assert.equal(
        await vscode.env.clipboard.readText(),
        "Cannot find 'secretPlan'.\n  Check the spelling. tool(E42)",
      );

      // The same problem with another name needs no request.
      assert.match((await hoverAt(document, 'hiddenPlan')).join(), /`hiddenPlan`.*\(cached\)/s);
      assert.equal(requests.length, before + 1);
      assert.deepEqual(await hoverAt(document, 'other'), []);

      await config.update('diagnostics', false, vscode.ConfigurationTarget.Global);
      assert.deepEqual(await hoverAt(document, 'secretPlan'), []);
    } finally {
      await config.update('diagnostics', undefined, vscode.ConfigurationTarget.Global);
      collection.dispose();
    }
  },

  'translates the errors of a real language server': async () => {
    const document = await open(
      'typescript',
      '/** Holds the size. */\nconst size: number = "big";\nsize.missing();',
    );
    const deadline = Date.now() + LANGUAGE_SERVER_TIMEOUT_MS;
    while (vscode.languages.getDiagnostics(document.uri).length < 2 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    // Both the error and the description are translated, each in its own hover.
    const contents = await hoverAt(document, 'size: number');
    assert.equal(contents.length, 2, contents.join('\n=====\n'));
    assert.match(
      contents.join(),
      /訳文 Type `string` is not assignable to type `number`\\\. ts\\\(2322\\\)/,
    );
    assert.match(contents.join(), /訳文 Holds the size\\\./);
  },

  'draws translations over the comments on the screen': async ({ display }) => {
    const content = [
      'let first = 0;',
      '// Covers these',
      '// two lines.',
      '// disabled(code);',
      '',
      '/** @param key Fits the lock. */',
      'function open(key) {} // At the end.',
      '',
      '// Written right now.',
    ].join('\n');
    const document = await open('javascript', content);
    const editor = await vscode.window.showTextDocument(document);
    const before = requests.length;
    await setDisplayMode('overlay');
    /** Returns the lines as they appear on the screen. */
    const screen = (): string[] => {
      const lines = content.split('\n');
      const placements = display.placementsIn(editor);
      for (const { line, start, end, text } of placements.sort((a, b) => b.start - a.start)) {
        lines[line] = (lines[line] ?? '').slice(0, start) + text + (lines[line] ?? '').slice(end);
      }
      return lines;
    };
    await waitUntil(() => display.placementsIn(editor).length === 5, 'nothing was drawn');
    assert.deepEqual(screen(), [
      'let first = 0;',
      `// ${TRANSLATED} Covers`,
      '// these two lines.',
      '// disabled(code);',
      '',
      `/** @param key ${TRANSLATED} Fits the lock. */`,
      `function open(key) {} // ${TRANSLATED} At the end.`,
      '',
      `// ${TRANSLATED} Written right now.`,
    ]);
    assert.equal(document.getText(), content);
    assert.equal(requests.length, before + 1);
    // Neither the code nor the text that an earlier test has translated.
    assert.deepEqual(requests.at(-1)?.texts.sort(), [
      'At the end.',
      'Covers these two lines.',
      'Written right now.',
    ]);

    // The original can be read by pointing at the translation.
    const [hover = ''] = await hoverAt(document, 'Covers');
    assert.match(hover, /^Covers these two lines\\\.\n\n`disabled\(code\)`;\n\n---\n\n訳文 Covers/);

    // A comment turns back into the original while the cursor is in it.
    editor.selection = new vscode.Selection(8, 5, 8, 5);
    await waitUntil(() => screen()[8] === '// Written right now.', 'the original did not appear');
    assert.equal(screen()[1], `// ${TRANSLATED} Covers`);
    await editor.edit((edit) => {
      edit.insert(new vscode.Position(8, 10), ' differently');
    });
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(requests.length, before + 1, 'a comment was sent while it was being written');
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await waitUntil(() => requests.length === before + 2, 'the edited comment was not sent');
    assert.deepEqual(requests.at(-1)?.texts, ['Written differently right now.']);

    await vscode.commands.executeCommand('vscTranslator.toggleDisplay');
    await waitUntil(() => display.placementsIn(editor).length === 0, 'the originals are missing');
    await vscode.commands.executeCommand('vscTranslator.toggleDisplay');
    await waitUntil(() => display.placementsIn(editor).length === 5, 'nothing was drawn again');

    await setDisplayMode('inline');
    await waitUntil(() => display.placementsIn(editor)[0]?.gap === 3, 'the mode did not change');
    assert.equal(display.placementsIn(editor)[0]?.text, `${TRANSLATED} Covers these two lines.`);
    await setDisplayMode(undefined);
    await waitUntil(() => display.placementsIn(editor).length === 0, 'the mode did not end');
  },

  'draws translations over the text of a Markdown document': async ({ display }) => {
    const sentence = 'This sentence is part of a line that is much longer than the window. ';
    // The window is small, and only what is visible gets translated.
    const lines = [
      '---',
      'title: Metadata stays',
      '---',
      '# A heading',
      '- [Linked words](#linked)',
      '- **Bold words**',
      '',
      '| Column one | Column two          |',
      '| ---------- | ------------------- |',
      '| `code`     | Explains **it** all |',
      '',
      '<!-- Note to self. -->',
      `${sentence.repeat(12)}See [the guide](https://example.com/guide).`,
      '```js',
      '// In an example.',
      '```',
      ...Array.from({ length: 200 }, () => ''),
    ];
    const document = await open('markdown', lines.join('\n'));
    const editor = await vscode.window.showTextDocument(document);
    const before = requests.length;
    await setDisplayMode('overlay');
    await waitUntil(() => display.placementsIn(editor).length === 8, 'nothing was drawn');
    const drawn = display
      .placementsIn(editor)
      .sort((a, b) => a.line - b.line || a.start - b.start)
      .map(({ line, start, end, text }) => [line, lines[line]?.slice(start, end), text]);
    assert.deepEqual(drawn, [
      [3, 'A heading', `${TRANSLATED} A heading`],
      [4, 'Linked words', `${TRANSLATED} Linked words`],
      [5, 'Bold words', `${TRANSLATED} Bold words`],
      [7, 'Column one', `${TRANSLATED} Column one`],
      [7, 'Column two         ', `${TRANSLATED} Column two    `],
      [9, 'Explains **it** all', `${TRANSLATED} Explains it all`],
      [11, 'Note to self.', `${TRANSLATED} Note to self.`],
      [12, lines[12], `${TRANSLATED} ${sentence.repeat(12)}See the guide.`],
    ]);
    const sent = requests.slice(before).flatMap(({ texts }) => texts);
    assert.equal(sent.length, 8, sent.join('\n'));
    assert.ok(!sent.join().includes('example.com'), 'an address was sent');
    assert.equal(document.getText(), lines.join('\n'));

    const [hover = ''] = await hoverAt(document, 'Linked words');
    assert.match(hover, /^Linked words\n\n---\n\n訳文 Linked words\n/);
    assert.deepEqual(await hoverAt(document, 'Metadata'), []);

    // The paragraph turns back into the original while the cursor is in it.
    editor.selection = new vscode.Selection(12, 200, 12, 200);
    await waitUntil(() => display.placementsIn(editor).length === 7, 'no original appeared');
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await waitUntil(() => display.placementsIn(editor).length === 8, 'the original stayed');

    // Comments in examples are found as well.
    editor.revealRange(new vscode.Range(14, 0, 14, 0), vscode.TextEditorRevealType.AtTop);
    await waitUntil(
      () => display.placementsIn(editor).some(({ line }) => line === 14),
      'the comment in the example was not translated',
    );

    // There is no space next to a paragraph, so only comments are translated there.
    await setDisplayMode('inline');
    await waitUntil(() => display.placementsIn(editor)[0]?.gap === 3, 'the mode did not change');
    assert.deepEqual(
      display.placementsIn(editor).map(({ line }) => line),
      [11, 14],
    );
    await setDisplayMode(undefined);
    await waitUntil(() => display.placementsIn(editor).length === 0, 'the mode did not end');
  },

  'keeps what the editor pins at the top': async ({ display }) => {
    const filler = Array.from({ length: 300 }, (_, index) => `  ${index}`);
    const drawnAfterScrolling = async (
      language: string,
      lines: readonly string[],
    ): Promise<unknown[]> => {
      const document = await open(language, [...lines, ...filler].join('\n'));
      const editor = await vscode.window.showTextDocument(document);
      await waitUntil(
        () => display.placementsIn(editor).some(({ line }) => line === 2),
        'nothing was drawn',
      );
      editor.revealRange(new vscode.Range(250, 0, 250, 0), vscode.TextEditorRevealType.AtTop);
      await waitUntil(
        () => display.placementsIn(editor).every(({ line }) => line !== 1),
        'the view did not move',
      );
      return display
        .placementsIn(editor)
        .sort((a, b) => a.line - b.line)
        .map(({ line, text }) => [line, text]);
    };
    await setDisplayMode('overlay');
    assert.deepEqual(
      await drawnAfterScrolling('markdown', ['# The title', '### Other part', '## This part']),
      [
        [0, `${TRANSLATED} The title`],
        [2, `${TRANSLATED} This part`],
      ],
    );
    assert.deepEqual(
      await drawnAfterScrolling('typescript', [
        'class Queue { // Collects requests.',
        ' stop(); // Ends everything.',
        ' run() { // Sends everything.',
      ]),
      [
        [0, `${TRANSLATED} Collects requests.`],
        [2, `${TRANSLATED} Sends everything.`],
      ],
    );
  },

  'never converts the text of a Markdown document': async ({ converter }) => {
    const document = await open('markdown', '後で[消す](a.md)\n\n<!-- 後で消す -->');
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 0, 2, 0);
    await vscode.commands.executeCommand('vscTranslator.convertToEnglish');
    assert.deepEqual(suggestions(converter), []);
    editor.selection = new vscode.Selection(2, 6, 2, 6);
    await vscode.commands.executeCommand('vscTranslator.convertToEnglish');
    assert.match(suggestions(converter).join(), /\+ <!-- Remove this later -->/);
    await vscode.commands.executeCommand('vscTranslator.discardConversion');
  },

  'keeps the original if the translation lost a name': async ({ display }) => {
    const document = await open('javascript', 'run();\n// Reset lostName first.\n\n// Then wait.');
    const editor = await vscode.window.showTextDocument(document);
    const linesDrawn = (): number[] => display.placementsIn(editor).map(({ line }) => line);
    await setDisplayMode('overlay');
    await waitUntil(() => linesDrawn().includes(3), 'nothing was drawn');
    assert.deepEqual(linesDrawn(), [3]);
    assert.match((await hoverAt(document, 'Reset')).join(), /`lostName`/);
    await setDisplayMode('inline');
    await waitUntil(() => linesDrawn().length === 2, 'the translation is missing');
    await setDisplayMode(undefined);
  },

  'sends nothing while the user scrolls': async ({ display }) => {
    const lines = Array.from({ length: 3_000 }, (_, line) => `f(${line}); // Unique note ${line}.`);
    const document = await open('javascript', lines.join('\n'));
    const editor = await vscode.window.showTextDocument(document);
    await setDisplayMode('overlay');
    await waitUntil(() => display.placementsIn(editor).length > 0, 'nothing was drawn');
    const before = requests.length;
    for (let line = 0; line < 2_900; line += 60) {
      editor.revealRange(new vscode.Range(line, 0, line, 0), vscode.TextEditorRevealType.AtTop);
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    const last = editor.visibleRanges[0]?.start.line ?? 0;
    assert.ok(last > 2_000, `the editor did not scroll: ${last}`);
    assert.equal(requests.length, before, 'texts were sent while scrolling');
    await waitUntil(
      () => display.placementsIn(editor).some(({ line }) => line > 2_800),
      'the last screen was not translated',
    );
    const sent = requests.slice(before).flatMap(({ texts }) => texts);
    assert.ok(sent.length < 150, `${sent.length} texts were sent`);
    await setDisplayMode(undefined);
  },

  'converts a comment into English once the user agrees': async ({ converter }) => {
    const lines = [
      'start();',
      '/**',
      ' * `fetchUser`を呼ぶ．',
      ' *',
      ' * @param id ユーザーのID',
      ' */',
      'function load(id) {}',
    ];
    const document = await open('typescript', lines.join('\n'));
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(2, 6, 2, 6);
    const before = requests.length;
    await vscode.commands.executeCommand('vscTranslator.convertToEnglish');
    assert.equal(document.getText(), lines.join('\n'), 'the document changed without approval');
    assert.deepEqual(
      requests.slice(before).map(({ url, texts }) => [
        new URL(url).searchParams.get('from'),
        new URL(url).searchParams.get('to'),
        // The order depends on which part of the cache was read first.
        [...texts].sort(),
      ]),
      [
        ['ja', 'en', ['<span class="notranslate">`fetchUser`</span>を呼ぶ．', 'ユーザーのID']],
        [null, 'ja', ['Calls <span class="notranslate">`fetchUser`</span>.', 'ID of the user']],
      ],
    );
    const [body = ''] = suggestions(converter);
    assert.match(
      body,
      /^\[Replace\]\(command:\S+\) \| \[Discard\]\(command:\S+\) \| Azure Translator\n/,
    );
    assert.ok(
      body.includes(
        [
          '```diff',
          '  /**',
          '-  * `fetchUser`を呼ぶ．',
          '+  * Calls `fetchUser`.',
          '   *',
          '-  * @param id ユーザーのID',
          '+  * @param id ID of the user',
          '   */',
          '```',
        ].join('\n'),
      ),
      body,
    );
    assert.match(body, /訳文 Calls `fetchUser`\\\.\n\n`@param id` 訳文 ID of the user/);

    // Edits in front of the comment do not disturb the suggestion.
    await editor.edit((edit) => {
      edit.insert(new vscode.Position(0, 0), 'prepare();\n');
    });
    editor.selection = new vscode.Selection(3, 6, 3, 6);
    await vscode.commands.executeCommand('vscTranslator.acceptConversion');
    const converted = [
      'prepare();',
      'start();',
      '/**',
      ' * Calls `fetchUser`.',
      ' *',
      ' * @param id ID of the user',
      ' */',
      'function load(id) {}',
    ].join('\n');
    assert.equal(document.getText(), converted);
    assert.deepEqual(suggestions(converter), []);

    // The hover for the English comment needs no further request.
    assert.match((await hoverAt(document, 'Calls')).join(), /訳文 Calls .*\(cached\)/s);
    assert.equal(requests.length, before + 2);
    await vscode.commands.executeCommand('undo');
    assert.equal(document.getText(), ['prepare();', ...lines].join('\n'));
  },

  'handles the suggestions for several comments on their own': async ({ converter }) => {
    const content = '// 後で消す\nfirst();\n// ユーザーのID\nsecond(); // 未知の文章\nthird();';
    const document = await open('typescript', content);
    const editor = await vscode.window.showTextDocument(document);
    const convertAll = async (): Promise<void> => {
      editor.selection = new vscode.Selection(0, 0, document.lineCount - 1, 0);
      await vscode.commands.executeCommand('vscTranslator.convertToEnglish');
    };
    await convertAll();
    assert.equal(suggestions(converter).length, 3);
    assert.equal(document.getText(), content);

    // One is discarded, one becomes invalid, and the last one is kept.
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand('vscTranslator.discardConversion');
    await editor.edit((edit) => {
      edit.insert(new vscode.Position(2, 5), 'x');
    });
    assert.equal(suggestions(converter).length, 1);
    assert.match(suggestions(converter).join(), /\+ second\(\); \/\/ English 未知の文章/);
    editor.selection = new vscode.Selection(1, 0, 1, 0);
    await vscode.commands.executeCommand('vscTranslator.acceptConversion');
    assert.equal(document.getText(), content.replace('ユー', 'ユーx'), 'a comment changed');
    await vscode.commands.executeCommand('undo');

    await convertAll();
    assert.equal(suggestions(converter).length, 3);
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand('vscTranslator.acceptAllConversions');
    assert.equal(
      document.getText(),
      '// Remove this later\nfirst();\n// ID of the user\nsecond(); // English 未知の文章\nthird();',
    );
    assert.deepEqual(suggestions(converter), []);
    // All of them count as one step.
    await vscode.commands.executeCommand('undo');
    assert.equal(document.getText(), content);
  },

  'never lets a translation leave the comment': async ({ converter }) => {
    const content = '/* 危険な文章 */\nrun();\n// 改行を含む文章\nrun();';
    const document = await open('typescript', content);
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 4, 0, 4);
    await vscode.commands.executeCommand('vscTranslator.convertToEnglish');
    const [body = ''] = suggestions(converter);
    assert.match(body, /\+ \/\* Ends \*\/ run\(\); \/\* here \*\//);
    assert.doesNotMatch(body, /command:vscTranslator\.accept/);
    await vscode.commands.executeCommand('vscTranslator.acceptConversion');
    assert.equal(document.getText(), content);
    await vscode.commands.executeCommand('vscTranslator.discardConversion');

    editor.selection = new vscode.Selection(2, 4, 2, 4);
    await vscode.commands.executeCommand('vscTranslator.convertToEnglish');
    await vscode.commands.executeCommand('vscTranslator.acceptConversion');
    assert.equal(document.getText(), content.replace('改行を含む文章', 'Has a line break'));
  },

  'uses the line breaks and the width of the file': async () => {
    const config = vscode.workspace.getConfiguration('editor');
    await config.update('rulers', [16], vscode.ConfigurationTarget.Global);
    const document = await open('typescript', '/** 後で消す */\r\nrun();\r\n');
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(0, 5, 0, 5);
    await vscode.commands.executeCommand('vscTranslator.convertToEnglish');
    await vscode.commands.executeCommand('vscTranslator.acceptConversion');
    await config.update('rulers', undefined, vscode.ConfigurationTarget.Global);
    assert.equal(document.getText(), '/**\r\n * Remove this\r\n * later\r\n */\r\nrun();\r\n');
  },

  'respects the settings': async () => {
    const config = vscode.workspace.getConfiguration('vscTranslator');
    const document = await open('typescript', '// Acquire another lock.');
    await config.update('enabled', false, vscode.ConfigurationTarget.Global);
    assert.deepEqual(await hoverAt(document, 'lock'), []);
    await config.update('enabled', undefined, vscode.ConfigurationTarget.Global);
    assert.equal((await hoverAt(document, 'lock')).length, 1);
  },

  'explains failures and stops sending': async () => {
    status = 401;
    const before = requests.length;
    const document = await open('typescript', '// Unknown text.\n\n// Different text.');
    assert.match((await hoverAt(document, 'Unknown')).join(), /command:vscTranslator\.setup/);
    await hoverAt(document, 'Different');
    assert.equal(requests.length, before + 1);
    status = 200;
  },
};

/** Entry point called inside the extension host. Rejecting marks the run as failed. */
export async function run(): Promise<void> {
  const api = await waitForActivation();
  api.setFetch(fakeAzure);
  // The editor runs in English here, and English comments need no translation into English.
  await vscode.workspace
    .getConfiguration('vscTranslator')
    .update('targetLanguage', 'ja', vscode.ConfigurationTarget.Global);
  console.log(`[integration] running on VS Code ${vscode.version}`);
  for (const [name, test] of Object.entries(tests)) {
    await test(api);
    console.log(`[integration] passed: ${name}`);
  }
}
