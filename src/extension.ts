import { join } from 'node:path';
import * as vscode from 'vscode';
import { TranslationCache } from './cache/translationCache';
import { ApiKeys } from './config/apiKeys';
import { describeError, Session } from './config/session';
import type { Fetch } from './providers/types';
import { registerCommands } from './ui/commands';
import { CommentFinder } from './ui/commentFinder';
import { Converter } from './ui/converter';
import { DiagnosticHoverProvider } from './ui/diagnosticHover';
import { HoverWriter } from './ui/hoverContent';
import { TranslationHoverProvider } from './ui/hoverProvider';
import { promptOnFirstRun } from './ui/setup';
import { InlineDisplay } from './ui/inlineDisplay';
import { OtherHoverReader } from './ui/otherHovers';
import { StatusBar } from './ui/statusBar';

/** Name shown in the Output panel. */
const OUTPUT_CHANNEL_NAME = 'VSC Translator';

/** Kinds of documents to translate. Leaves out output panels and input fields. */
const DOCUMENT_SCHEMES = [
  'file',
  'untitled',
  'vscode-remote',
  'vscode-vfs',
  'vscode-notebook-cell',
  'git',
  'review',
];

/** Access for the integration tests. */
export interface TestApi {
  readonly apiKeys: ApiKeys;
  readonly session: Session;
  readonly display: InlineDisplay;
  readonly converter: Converter;
  /** Replaces the network, so that tests never call a real service. */
  setFetch(fetch: Fetch): void;
}

/** Called by VS Code once the extension is activated. Wires up all components. */
export async function activate(context: vscode.ExtensionContext): Promise<TestApi | undefined> {
  const isTest = context.extensionMode === vscode.ExtensionMode.Test;
  let fetch: Fetch = isTest
    ? () => Promise.reject(new Error('no network in tests'))
    : globalThis.fetch;

  const log = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME, { log: true });
  const storage = context.globalStorageUri.fsPath;
  const cache = new TranslationCache(join(storage, 'cache'), (error) => {
    log.warn(`The cache could not be used: ${describeError(error)}`);
  });
  const apiKeys = new ApiKeys(context.secrets);
  const session = new Session(
    apiKeys,
    cache,
    join(storage, 'usage'),
    (url, init) => fetch(url, init),
    log,
  );
  const finder = new CommentFinder(context.asAbsolutePath(join('dist', 'onig.wasm')), log);
  const selector = DOCUMENT_SCHEMES.map((scheme) => ({ scheme }));
  const display = new InlineDisplay(selector, session, cache, finder);
  const otherHovers = new OtherHoverReader();
  const writer = new HoverWriter(session, log);
  const diagnostics = new DiagnosticHoverProvider(session, cache, otherHovers, writer);
  const hovers = new TranslationHoverProvider(
    selector,
    session,
    cache,
    finder,
    display,
    otherHovers,
    diagnostics,
    writer,
  );
  hovers.register();
  const statusBar = new StatusBar(session, display);
  const converter = new Converter(session, cache, finder, writer);

  context.subscriptions.push(
    log,
    session,
    finder,
    statusBar,
    hovers,
    display,
    converter,
    ...registerCommands(apiKeys, session, cache, writer, display, converter),
  );

  await session.reload();
  log.info('Extension activated.');
  if (isTest) {
    return {
      apiKeys,
      session,
      display,
      converter,
      setFetch: (replacement) => {
        fetch = replacement;
      },
    };
  }
  // Do not wait for the user, since activation has to finish.
  void promptOnFirstRun(context, apiKeys, session);
  return undefined;
}
