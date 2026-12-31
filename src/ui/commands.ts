import * as vscode from 'vscode';
import type { TranslationCache } from '../cache/translationCache';
import type { ApiKeys } from '../config/apiKeys';
import type { Session } from '../config/session';
import { SECTION, toggleEnabled, updateSetting } from '../config/settings';
import type { Glossary } from '../protection/protect';
import { COMMANDS } from './commandIds';
import type { TranslationHoverProvider } from './hoverProvider';
import { runSetup } from './setup';

/** Registers all commands. */
export function registerCommands(
  apiKeys: ApiKeys,
  session: Session,
  cache: TranslationCache,
  hovers: TranslationHoverProvider,
): vscode.Disposable[] {
  const handlers: Record<keyof typeof COMMANDS, () => Promise<void>> = {
    setup: () => runSetup(apiKeys, session),
    toggle: toggleEnabled,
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
    copy: async () => {
      await vscode.env.clipboard.writeText(hovers.lastTranslation);
    },
    showMenu,
  };
  return Object.entries(handlers).map(([name, handler]) =>
    vscode.commands.registerCommand(COMMANDS[name as keyof typeof COMMANDS], handler),
  );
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
  const isEnabled = vscode.workspace.getConfiguration(SECTION).get('enabled', true);
  const choice = await vscode.window.showQuickPick([
    {
      label: isEnabled ? vscode.l10n.t('Pause translation') : vscode.l10n.t('Resume translation'),
      command: COMMANDS.toggle,
    },
    { label: vscode.l10n.t('Change service, API key or language'), command: COMMANDS.setup },
    { label: vscode.l10n.t('Add a term to the glossary'), command: COMMANDS.addTerm },
    { label: vscode.l10n.t('Delete saved translations'), command: COMMANDS.clearCache },
    { label: vscode.l10n.t('Open settings'), command: undefined },
  ]);
  if (!choice) return;
  if (choice.command) await vscode.commands.executeCommand(choice.command);
  else await vscode.commands.executeCommand('workbench.action.openSettings', `${SECTION}.`);
}
