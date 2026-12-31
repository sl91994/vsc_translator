import { azure } from './azure';
import { deepl } from './deepl';
import { openai } from './openai';
import type { ProviderDefinition } from './types';

/** All available providers. Add new ones here and to the setting in package.json. */
export const PROVIDERS: readonly ProviderDefinition[] = [azure, deepl, openai];

/** Finds a provider by its identifier in the settings. */
export function findProvider(id: string): ProviderDefinition | undefined {
  return PROVIDERS.find((provider) => provider.id === id);
}
