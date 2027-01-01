import * as vscode from 'vscode';
import type { ApiKeys } from '../config/apiKeys';
import type { Session } from '../config/session';
import { readDocumentSettings, readServiceSettings, updateSetting } from '../config/settings';
import { PROVIDERS } from '../providers/registry';
import type { Credentials, ProviderDefinition } from '../providers/types';
import { TARGET_LANGUAGES } from '../translation/languages';
import { COMMANDS } from './commandIds';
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
    vscode.l10n.t(
      'Translate comments by pointing at them. This needs a free API key or a local model.',
    ),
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
  if (!definition) return;
  const credentials = definition.isSelfHosted
    ? await askForServer(definition, session)
    : await askForKey(definition);
  if (!credentials) return;

  try {
    const sample = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: vscode.l10n.t('Testing the connection to {0}…', definition.label),
      },
      () => session.verify(definition, credentials, targetLanguage),
    );
    await updateSetting('targetLanguage', targetLanguage);
    await updateSetting('provider', definition.id);
    if (definition.needsRegion) await updateSetting('azure.region', credentials.region);
    if (definition.isSelfHosted) {
      await updateSetting('openai.baseUrl', credentials.baseUrl);
      await updateSetting('openai.model', credentials.model);
    }
    if (credentials.apiKey) await apiKeys.set(definition.id, credentials.apiKey);
    else await apiKeys.delete(definition.id);
    await session.reload();
    void offerDisplayMode(sample);
  } catch (error) {
    const retry = vscode.l10n.t('Try again');
    const choice = await vscode.window.showErrorMessage(describeFailure(error), retry);
    if (choice === retry) await runSetup(apiKeys, session);
  }
}

/** Reports success, and points out that translations can also be shown all the time. */
async function offerDisplayMode(sample: string): Promise<void> {
  const change = vscode.l10n.t('Change where translations appear');
  const choice = await vscode.window.showInformationMessage(
    vscode.l10n.t('Translation is ready: {0}', `Hello, world! → ${sample}`),
    change,
  );
  if (choice === change) await vscode.commands.executeCommand(COMMANDS.selectDisplayMode);
}

/** Asks for the credentials of a service on the internet. */
async function askForKey(definition: ProviderDefinition): Promise<Credentials | undefined> {
  const proceed = vscode.l10n.t('Enter API key');
  const help = vscode.l10n.t('How to get an API key');
  if (!(await confirmSending(definition, definition.label, proceed, help))) return undefined;
  const region = definition.needsRegion ? await askRegion() : '';
  if (region === undefined) return undefined;
  const apiKey = await askApiKey(definition.label);
  return apiKey ? { apiKey, region, baseUrl: '', model: '' } : undefined;
}

/** Asks for a service that the user runs or chooses, for example Ollama. */
async function askForServer(
  definition: ProviderDefinition,
  session: Session,
): Promise<Credentials | undefined> {
  const baseUrl = await askBaseUrl();
  if (!baseUrl) return undefined;
  const { host } = new URL(baseUrl);
  const proceed = vscode.l10n.t('Continue');
  const help = vscode.l10n.t('How to set up Ollama');
  if (!(await confirmSending(definition, host, proceed, help))) return undefined;
  const apiKey = await askApiKey(host, vscode.l10n.t('Leave empty if the service needs none.'));
  if (apiKey === undefined) return undefined;
  const model = await askModel(await session.listModels({ apiKey, region: '', baseUrl }));
  return model ? { apiKey, region: '', baseUrl, model } : undefined;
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
    openai: vscode.l10n.t(
      'Runs on your own computer with Ollama and similar programs. Free and unlimited, but slower.',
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
async function confirmSending(
  { signUpUrl }: ProviderDefinition,
  destination: string,
  proceed: string,
  help: string,
): Promise<boolean> {
  const choice = await vscode.window.showInformationMessage(
    vscode.l10n.t('Texts are sent to {0}', destination),
    {
      modal: true,
      detail: vscode.l10n.t(
        'Comments, text of Markdown files, descriptions of code and error messages that you point at, text that you select, and comments that you convert into English, are sent to this service. Names and code in error messages are replaced before sending, as far as they can be recognized. If translations are shown directly in the editor, all comments on the screen are sent, and in place of the original also the text of Markdown files. Other code is not sent. Passwords and keys inside these texts are hidden before sending, but not every kind can be recognized. Please check that this is allowed for your project.',
      ),
    },
    proceed,
    help,
  );
  if (choice === help) await vscode.env.openExternal(vscode.Uri.parse(signUpUrl));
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

/** Asks for the address of a service. */
async function askBaseUrl(): Promise<string | undefined> {
  const value = await vscode.window.showInputBox({
    title: vscode.l10n.t('Address of the service'),
    prompt: vscode.l10n.t(
      'The part before "/chat/completions". The default is Ollama on this computer.',
    ),
    value: readServiceSettings().baseUrl,
    ignoreFocusOut: true,
    validateInput: (input) =>
      /^https?:\/\//i.test(input.trim()) && URL.canParse(input.trim())
        ? undefined
        : vscode.l10n.t('Please enter an address that starts with http:// or https://.'),
  });
  return value?.trim();
}

/** Asks for the model, offering those that the service knows. */
async function askModel(models: readonly string[]): Promise<string | undefined> {
  const title = vscode.l10n.t('Model used for translating');
  if (models.length > 0) {
    return vscode.window.showQuickPick(models, { title, ignoreFocusOut: true });
  }
  const value = await vscode.window.showInputBox({
    title,
    prompt: vscode.l10n.t('The service did not list its models. Please enter the name.'),
    value: readServiceSettings().model,
    ignoreFocusOut: true,
  });
  return value?.trim();
}

/** Asks for the API key without showing it. */
async function askApiKey(label: string, hint = ''): Promise<string | undefined> {
  const value = await vscode.window.showInputBox({
    title: vscode.l10n.t('API key of {0}', label),
    prompt: `${vscode.l10n.t('Stored in the secret storage of VS Code, not in the settings.')} ${hint}`,
    password: true,
    ignoreFocusOut: true,
  });
  return value?.trim();
}
