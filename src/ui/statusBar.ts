import * as vscode from 'vscode';
import type { Session } from '../config/session';
import { readDocumentSettings } from '../config/settings';
import { BACKGROUND_SHARE } from '../translation/scheduler';
import { COMMANDS } from './commandIds';
import type { InlineDisplay } from './inlineDisplay';
import { describeFailure } from './messages';

/** How often the usage is read again, since other windows contribute to it. */
const REFRESH_INTERVAL_MS = 60_000;

/** Shows whether translation is active and how much of the allowance is used. */
export class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    'vscTranslator.status',
    vscode.StatusBarAlignment.Right,
  );
  private readonly subscriptions: vscode.Disposable[];

  constructor(
    private readonly session: Session,
    private readonly display: InlineDisplay,
  ) {
    this.item.name = 'VSC Translator';
    this.item.command = COMMANDS.showMenu;
    const timer = setInterval(() => void this.update(), REFRESH_INTERVAL_MS);
    this.subscriptions = [
      this.item,
      session.onDidChange(() => this.update()),
      display.onDidChange(() => this.update()),
      {
        dispose: () => {
          clearInterval(timer);
        },
      },
    ];
  }

  /** Shows the current state. */
  async update(): Promise<void> {
    const usage = await this.session.usage();
    if (!usage) {
      this.item.text = `$(globe) ${vscode.l10n.t('Set up translation')}`;
      this.item.tooltip = vscode.l10n.t('Comments are not translated yet.');
    } else if (!readDocumentSettings().enabled) {
      this.item.text = `$(globe) ${vscode.l10n.t('Paused')}`;
      this.item.tooltip = vscode.l10n.t('Translation is paused.');
    } else {
      const { used, limit } = usage;
      const { failure } = this.display;
      this.item.text = [
        failure ? '$(warning)' : '$(globe)',
        this.describeMode(),
        limit ? `${Math.floor((used / limit) * 100)}%` : '',
      ]
        .filter(Boolean)
        .join(' ');
      // Hovers may still use the rest of the limit.
      const isReserved =
        failure?.kind === 'budget' &&
        used < (limit ?? 0) &&
        used >= (limit ?? 0) * BACKGROUND_SHARE;
      this.item.tooltip = [
        ...(isReserved
          ? [
              vscode.l10n.t(
                'Most of the monthly limit is used up. New comments are only translated when you point at them.',
              ),
            ]
          : failure
            ? [describeFailure(failure)]
            : []),
        this.session.definition?.label,
        limit
          ? vscode.l10n.t(
              '{0} of {1} characters used this month',
              used.toLocaleString(),
              limit.toLocaleString(),
            )
          : vscode.l10n.t('{0} characters used this month', used.toLocaleString()),
      ].join('\n');
    }
    this.item.show();
  }

  /** Names the display mode, unless it is the default. */
  private describeMode(): string {
    const { displayMode } = readDocumentSettings();
    if (displayMode === 'hover') return '';
    if (this.display.isSuspended) return vscode.l10n.t('Originals');
    return displayMode === 'overlay' ? vscode.l10n.t('In place') : vscode.l10n.t('Next to it');
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}
