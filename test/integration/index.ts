import * as assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { TestApi } from '../../src/extension';

/** Identifier in the form `publisher.name` from package.json. */
const EXTENSION_ID = 'sl91994.vsc-translator';

/** How long to wait for the editor to activate the extension on its own. */
const ACTIVATION_TIMEOUT_MS = 20_000;

/** Beginning of every translation of the fake service. */
const TRANSLATED = '訳文';

/** Requests that the fake service received. */
const requests: { url: string; texts: string[] }[] = [];

/** Status that the fake service answers with. */
let status = 200;

/** Stands in for Azure. Keeps the text, so that tests can see what arrived. */
function fakeAzure(url: string, init: RequestInit): Promise<Response> {
  const texts = (JSON.parse(init.body as string) as { Text: string }[]).map(({ Text }) => Text);
  requests.push({ url, texts });
  const answer = texts.map((text) => ({ translations: [{ text: `${TRANSLATED} ${text}` }] }));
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
