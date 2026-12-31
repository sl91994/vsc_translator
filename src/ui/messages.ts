import { l10n } from 'vscode';
import { TranslationError } from '../translation/errors';

/** Explains a failure and what to do about it, in the display language. */
export function describeFailure(error: unknown): string {
  const kind = error instanceof TranslationError ? error.kind : undefined;
  switch (kind) {
    case 'auth':
      return l10n.t('The API key or region was not accepted. Please set up translation again.');
    case 'quota':
      return l10n.t('The free allowance of the service is used up. It resets next month.');
    case 'budget':
      return l10n.t(
        'The monthly limit is reached. You can change it with "vscTranslator.monthlyCharLimit".',
      );
    case 'rateLimited':
      return l10n.t('The service is receiving too many requests. Please wait a moment.');
    case 'network':
      return l10n.t(
        'The service could not be reached. Please check the network, and whether a local service is running.',
      );
    case 'server':
      return l10n.t('The service has a temporary problem. Please try again later.');
    case 'invalidRequest':
      return l10n.t('The service rejected the text. The target language may not be supported.');
    case 'notFound':
      return l10n.t('The address or the model does not exist. Please set up translation again.');
    default:
      return l10n.t('Translation failed. See the output panel for details.');
  }
}
