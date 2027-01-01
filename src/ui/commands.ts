import * as vscode from 'vscode';
import type { TranslationCache } from '../cache/translationCache';
import type { ApiKeys } from '../config/apiKeys';
import type { Session } from '../config/session';
import {
  readDocumentSettings,
  SECTION,
  setDisplayMode,
  toggleEnabled,
  updateSetting,
  type DisplayMode,
} from '../config/settings';
import type { Glossary } from '../protection/protect';
import { COMMANDS } from './commandIds';
import type { Converter } from './converter';
import { isCopySource, type HoverWriter } from './hoverContent';
import type { InlineDisplay } from './inlineDisplay';
import { runSetup } from './setup';

/** Registers all commands. */
export function registerCommands(
  apiKeys: ApiKeys,
  session: Session,
  cache: TranslationCache,
  writer: HoverWriter,
  display: InlineDisplay,
  converter: Converter,
): vscode.Disposable[] {
  const handlers: Record<keyof typeof COMMANDS, (argument?: unknown) => Promise<void> | void> = {
    setup: () => runSetup(apiKeys, session),
    toggle: toggleEnabled,
    selectDisplayMode,
    toggleDisplay: async () => {
      // Without a mode there is nothing to switch, so let the user choose one.
      if (readDocumentSettings().displayMode === 'hover') await selectDisplayMode();
      else display.toggle();
    },
    reconnect: () => session.reconnect(),
    addTerm: addGlossaryTerm,
    clearCache: async () => {
      await cache.clear();
      void vscode.window.showInformationMessage(vscode.l10n.t('Saved translations were deleted.'));
    },
    removeApiKey: async () => {
      const { definition } = session;
      if (!definition) return;
      await apiKeys.delete(definition.id);
      await session.reload();
      void vscode.window.showInformationMessage(
        vscode.l10n.t('The API key of {0} was deleted.', definition.label),
      );
    },
    copy: async (source) => {
      // Links in hovers pass this on. Without it, for example from a key, copy the translation.
      const text = writer.textFor(isCopySource(source) ? source : 'translation');
      await vscode.env.clipboard.writeText(text);
    },
    convert: () => converter.convert(),
    accept: (target) => converter.accept(target),
    acceptAll: (target) => converter.acceptAll(target),
    discard: (target) => {
      converter.discard(target);
    },
    showMenu,
  };
  return Object.entries(handlers).map(([name, handler]) =>
    vscode.commands.registerCommand(COMMANDS[name as keyof typeof COMMANDS], handler),
  );
}

/** Asks where translations of comments should appear. */
async function selectDisplayMode(): Promise<void> {
  const { displayMode } = readDocumentSettings();
  const automatic = vscode.l10n.t('Sends all comments on the screen automatically.');
  const items: (vscode.QuickPickItem & { mode: DisplayMode })[] = [
    {
      mode: 'hover',
      label: vscode.l10n.t('Hover only'),
      detail: vscode.l10n.t('Shows a translation when you point at a comment.'),
    },
    {
      mode: 'overlay',
      label: vscode.l10n.t('In place of the comments'),
      detail: vscode.l10n.t(
        'Draws translations over the comments and the text of Markdown files, all of which is sent automatically once it is on the screen. Files are not changed.',
      ),
    },
    {
      mode: 'inline',
      label: vscode.l10n.t('Next to the comments'),
      detail: `${vscode.l10n.t('Adds translations at the end of the lines.')} ${automatic}`,
    },
  ];
  const choice = await vscode.window.showQuickPick(
    items.map((item) => ({
      ...item,
      description: item.mode === displayMode ? vscode.l10n.t('Current') : '',
    })),
    { title: vscode.l10n.t('Where should translations of comments appear?') },
  );
  if (choice) await setDisplayMode(choice.mode);
}

/** Asks for a term and its fixed translation. */
async function addGlossaryTerm(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const selected = editor?.document.getText(editor.selection) ?? '';
  const term = await vscode.window.showInputBox({
    title: vscode.l10n.t('Term in the original language'),
    value: selected.includes('\n') ? '' : selected.trim(),
    ignoreFocusOut: true,
  });
  if (!term?.trim()) return;
  const translation = await vscode.window.showInputBox({
    title: vscode.l10n.t('Translation of "{0}"', term.trim()),
    prompt: vscode.l10n.t('Leave empty to keep the term as it is.'),
    ignoreFocusOut: true,
  });
  if (translation === undefined) return;
  // Only extend the user's own glossary, without copying entries of the project into it.
  const own =
    vscode.workspace.getConfiguration(SECTION).inspect<Glossary>('glossary')?.globalValue ?? {};
  await updateSetting('glossary', { ...own, [term.trim()]: translation.trim() || null });
}

/** Shows the actions behind the status bar item. */
async function showMenu(): Promise<void> {
  const { enabled, displayMode } = readDocumentSettings();
  const choice = await vscode.window.showQuickPick([
    {
      label: enabled ? vscode.l10n.t('Pause translation') : vscode.l10n.t('Resume translation'),
      command: COMMANDS.toggle,
    },
    {
      label: vscode.l10n.t('Change where translations appear'),
      command: COMMANDS.selectDisplayMode,
    },
    ...(displayMode === 'hover'
      ? []
      : [
          {
            label: vscode.l10n.t('Switch between originals and translations'),
            command: COMMANDS.toggleDisplay,
          },
        ]),
    { label: vscode.l10n.t('Convert comments into English'), command: COMMANDS.convert },
    { label: vscode.l10n.t('Reconnect to the service'), command: COMMANDS.reconnect },
    { label: vscode.l10n.t('Change service, API key or language'), command: COMMANDS.setup },
    { label: vscode.l10n.t('Add a term to the glossary'), command: COMMANDS.addTerm },
    { label: vscode.l10n.t('Delete saved translations'), command: COMMANDS.clearCache },
    { label: vscode.l10n.t('Open settings'), command: undefined },
  ]);
  if (!choice) return;
  if (choice.command) await vscode.commands.executeCommand(choice.command);
  else await vscode.commands.executeCommand('workbench.action.openSettings', `${SECTION}.`);
}
