import * as vscode from 'vscode';
import type { Glossary } from '../protection/protect';
import { DEFAULT_BASE_URL } from '../providers/openai';
import { resolveTargetLanguage } from '../translation/languages';

/** Prefix of all settings. */
export const SECTION = 'vscTranslator';

/** Line width that most formatters and style guides use. */
const DEFAULT_LINE_WIDTH = 80;

/** Tab size of VS Code unless the user chooses another one. */
const DEFAULT_TAB_SIZE = 4;

/** Where translations of comments appear besides the hover. */
export type DisplayMode =
  /** Nowhere. */
  | 'hover'
  /** At the end of the lines. */
  | 'inline'
  /** In place of the original. */
  | 'overlay';

/** Settings that decide how a document is translated. May differ between projects. */
export interface DocumentSettings {
  readonly enabled: boolean;
  /** Whether descriptions from other extensions are translated as well. */
  readonly documentation: boolean;
  /** Whether errors and warnings are translated as well. */
  readonly diagnostics: boolean;
  readonly displayMode: DisplayMode;
  readonly targetLanguage: string;
  readonly glossary: Glossary;
}

/** Settings that decide where texts are sent. Projects cannot change them. */
export interface ServiceSettings {
  readonly providerId: string;
  readonly region: string;
  /** Address and model of an OpenAI-compatible service. */
  readonly baseUrl: string;
  readonly model: string;
  /** Monthly limit in characters, or undefined for the allowance of the service. */
  readonly monthlyCharLimit: number | undefined;
}

/** Reads the settings that apply to a document, or to the window if none is given. */
export function readDocumentSettings(document?: vscode.TextDocument): DocumentSettings {
  const config = vscode.workspace.getConfiguration(SECTION, document);
  return {
    enabled: config.get('enabled', true),
    documentation: config.get('documentation', true),
    diagnostics: config.get('diagnostics', true),
    displayMode: config.get<DisplayMode>('displayMode', 'hover'),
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
    baseUrl: config.get('openai.baseUrl', '') || DEFAULT_BASE_URL,
    model: config.get('openai.model', ''),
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

/** Reads how wide the lines of a document should be. */
export function readLineWidth(document: vscode.TextDocument): {
  readonly maxWidth: number;
  readonly tabSize: number;
} {
  const config = vscode.workspace.getConfiguration('editor', document);
  const rulers = config
    .get<(number | { column: number })[]>('rulers', [])
    .map((ruler) => (typeof ruler === 'number' ? ruler : ruler.column))
    .filter((column) => column > 0);
  return {
    maxWidth: rulers.length > 0 ? Math.min(...rulers) : DEFAULT_LINE_WIDTH,
    tabSize: config.get('tabSize', DEFAULT_TAB_SIZE),
  };
}

/** Tells whether editors break the long lines of a document. This is usual for Markdown. */
export function wrapsLines(document: vscode.TextDocument): boolean {
  return vscode.workspace.getConfiguration('editor', document).get('wordWrap', 'off') !== 'off';
}

/** Tells whether editors keep the headings above the visible part of a document at the top. */
export function pinsLines(document: vscode.TextDocument): boolean {
  return vscode.workspace.getConfiguration('editor', document).get('stickyScroll.enabled', true);
}

/** Changes a setting for all projects. */
export async function updateSetting(name: string, value: unknown): Promise<void> {
  await vscode.workspace
    .getConfiguration(SECTION)
    .update(name, value, vscode.ConfigurationTarget.Global);
}

/** Turns translation on or off. */
export async function toggleEnabled(): Promise<void> {
  await updateWhereDefined(
    'enabled',
    !vscode.workspace.getConfiguration(SECTION).get('enabled', true),
  );
}

/** Chooses where translations of comments appear. */
export async function setDisplayMode(mode: DisplayMode): Promise<void> {
  await updateWhereDefined('displayMode', mode);
}

/** Changes a setting in the project if it is defined there, and otherwise for all projects. */
async function updateWhereDefined(name: string, value: unknown): Promise<void> {
  const config = vscode.workspace.getConfiguration(SECTION);
  const inProject = config.inspect(name)?.workspaceValue !== undefined;
  await config.update(
    name,
    value,
    inProject ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global,
  );
}
