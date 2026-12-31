import * as vscode from 'vscode';
import type { ApiKeys } from '../config/apiKeys';
import type { Session } from '../config/session';
import { readDocumentSettings, readServiceSettings, updateSetting } from '../config/settings';
import { PROVIDERS } from '../providers/registry';
import type { ProviderDefinition } from '../providers/types';
import { TARGET_LANGUAGES } from '../translation/languages';
import { describeFailure } from './messages';

/** Remembers that the user was asked once, so that the question is never repeated. */
const PROMPTED_KEY = 'setupPrompted';

/** Offers the setup when the extension runs for the first time. */
export async function promptOnFirstRun(
  context: vscode.ExtensionContext,
  apiKeys: ApiKeys,
  session: Session,
): Promise<void> {
  if (session.scheduler || context.globalState.get(PROMPTED_KEY)) return;
  await context.globalState.update(PROMPTED_KEY, true);
  const start = vscode.l10n.t('Set up');
  const choice = await vscode.window.showInformationMessage(
    vscode.l10n.t('Translate comments by pointing at them. This needs a free API key.'),
    start,
    vscode.l10n.t('Later'),
  );
  if (choice === start) await runSetup(apiKeys, session);
}

/** Asks for everything that is needed to translate. Nothing is saved until a test succeeds. */
export async function runSetup(apiKeys: ApiKeys, session: Session): Promise<void> {
  const targetLanguage = await pickLanguage();
  if (!targetLanguage) return;
  const definition = await pickProvider();
  if (!definition || !(await confirmSending(definition))) return;

  const region = definition.needsRegion ? await askRegion() : '';
  if (region === undefined) return;
  const apiKey = await askApiKey(definition);
  if (!apiKey) return;

  try {
    const sample = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: vscode.l10n.t('Testing the connection to {0}…', definition.label),
      },
      () => session.verify(definition, { apiKey, region }, targetLanguage),
    );
    await updateSetting('targetLanguage', targetLanguage);
    await updateSetting('provider', definition.id);
    if (definition.needsRegion) await updateSetting('azure.region', region);
    await apiKeys.set(definition.id, apiKey);
    await session.reload();
    void vscode.window.showInformationMessage(
      vscode.l10n.t('Translation is ready: {0}', `Hello, world! → ${sample}`),
    );
  } catch (error) {
    const retry = vscode.l10n.t('Try again');
    const choice = await vscode.window.showErrorMessage(describeFailure(error), retry);
    if (choice === retry) await runSetup(apiKeys, session);
  }
}

/** Asks for the target language, with the current one first. */
async function pickLanguage(): Promise<string | undefined> {
  const { targetLanguage } = readDocumentSettings();
  const items = TARGET_LANGUAGES.map(({ id, name }) => ({ label: name, description: id, id })).sort(
    (a, b) => Number(b.id === targetLanguage) - Number(a.id === targetLanguage),
  );
  const choice = await vscode.window.showQuickPick(items, {
    title: vscode.l10n.t('Which language do you want to read?'),
    matchOnDescription: true,
    ignoreFocusOut: true,
  });
  return choice?.id;
}

/** Asks for the translation service. */
async function pickProvider(): Promise<ProviderDefinition | undefined> {
  const descriptions: Record<string, string> = {
    azure: vscode.l10n.t('Free for 2 million characters per month. Does not store texts.'),
    deepl: vscode.l10n.t(
      'Free for 500,000 characters per month. The free plan may use texts for training.',
    ),
  };
  const choice = await vscode.window.showQuickPick(
    PROVIDERS.map((definition) => ({
      label: definition.label,
      detail: descriptions[definition.id] ?? '',
      definition,
    })),
    { title: vscode.l10n.t('Which translation service do you want to use?'), ignoreFocusOut: true },
  );
  return choice?.definition;
}

/** Explains what is sent and asks for consent. */
async function confirmSending({ label, signUpUrl }: ProviderDefinition): Promise<boolean> {
  const proceed = vscode.l10n.t('Enter API key');
  const signUp = vscode.l10n.t('How to get an API key');
  const choice = await vscode.window.showInformationMessage(
    vscode.l10n.t('Texts are sent to {0}', label),
    {
      modal: true,
      detail: vscode.l10n.t(
        'Comments and descriptions of code that you point at, and text that you select, are sent to this service. Other code is not sent. Passwords and keys inside these texts are hidden before sending, but not every kind can be recognized. Please check that this is allowed for your project.',
      ),
    },
    proceed,
    signUp,
  );
  if (choice === signUp) await vscode.env.openExternal(vscode.Uri.parse(signUpUrl));
  return choice === proceed;
}

/** Asks for the region of an Azure resource. */
async function askRegion(): Promise<string | undefined> {
  const value = await vscode.window.showInputBox({
    title: vscode.l10n.t('Region of the Azure resource'),
    prompt: vscode.l10n.t('Shown next to the key in the Azure portal, for example "japaneast".'),
    value: readServiceSettings().region || 'japaneast',
    ignoreFocusOut: true,
    validateInput: (input) =>
      /^[a-z0-9 ]+$/i.test(input) ? undefined : vscode.l10n.t('Please enter the name of a region.'),
  });
  // The portal also shows display names such as "Japan East".
  return value?.toLowerCase().replaceAll(' ', '');
}

/** Asks for the API key without showing it. */
async function askApiKey({ label }: ProviderDefinition): Promise<string | undefined> {
  const value = await vscode.window.showInputBox({
    title: vscode.l10n.t('API key of {0}', label),
    prompt: vscode.l10n.t('Stored in the secret storage of VS Code, not in the settings.'),
    password: true,
    ignoreFocusOut: true,
  });
  return value?.trim();
}
