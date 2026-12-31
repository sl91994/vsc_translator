import * as vscode from 'vscode';
import type { Glossary } from '../protection/protect';
import { resolveTargetLanguage } from '../translation/languages';

/** Prefix of all settings. */
export const SECTION = 'vscTranslator';

/** Settings that decide how a document is translated. May differ between projects. */
export interface DocumentSettings {
  readonly enabled: boolean;
  /** Whether descriptions from other extensions are translated as well. */
  readonly documentation: boolean;
  readonly targetLanguage: string;
  readonly glossary: Glossary;
}

/** Settings that decide where texts are sent. Projects cannot change them. */
export interface ServiceSettings {
  readonly providerId: string;
  readonly region: string;
  /** Monthly limit in characters, or undefined for the allowance of the service. */
  readonly monthlyCharLimit: number | undefined;
}

/** Reads the settings that apply to a document, or to the window if none is given. */
export function readDocumentSettings(document?: vscode.TextDocument): DocumentSettings {
  const config = vscode.workspace.getConfiguration(SECTION, document);
  return {
    enabled: config.get('enabled', true),
    documentation: config.get('documentation', true),
    targetLanguage: resolveTargetLanguage(
      config.get('targetLanguage', 'auto'),
      vscode.env.language,
    ),
    glossary: config.get<Glossary>('glossary', {}),
  };
}

/** Reads the settings of the translation service. */
export function readServiceSettings(): ServiceSettings {
  const config = vscode.workspace.getConfiguration(SECTION);
  return {
    providerId: config.get('provider', 'azure'),
    region: config.get('azure.region', ''),
    monthlyCharLimit: config.get<number | null>('monthlyCharLimit', null) ?? undefined,
  };
}

/** Tells whether the user excluded a file from translation. */
export function isExcluded(document: vscode.TextDocument): boolean {
  const values = vscode.workspace.getConfiguration(SECTION, document).inspect<string[]>('exclude');
  // Combine all levels, so that a project can add patterns but never remove the user's own.
  const patterns = [
    values?.globalValue ?? values?.defaultValue,
    values?.workspaceValue,
    values?.workspaceFolderValue,
  ].flatMap((value) => value ?? []);
  return patterns.some((pattern) => vscode.languages.match({ pattern }, document) > 0);
}

/** Changes a setting for all projects. */
export async function updateSetting(name: string, value: unknown): Promise<void> {
  await vscode.workspace
    .getConfiguration(SECTION)
    .update(name, value, vscode.ConfigurationTarget.Global);
}

/** Turns translation on or off, at the level where the setting is currently defined. */
export async function toggleEnabled(): Promise<void> {
  const config = vscode.workspace.getConfiguration(SECTION);
  const inProject = config.inspect('enabled')?.workspaceValue !== undefined;
  await config.update(
    'enabled',
    !config.get('enabled', true),
    inProject ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global,
  );
}
