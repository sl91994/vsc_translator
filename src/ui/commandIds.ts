/** Identifiers of the commands of this extension, as declared in package.json. */
export const COMMANDS = {
  setup: 'vscTranslator.setup',
  toggle: 'vscTranslator.toggle',
  selectDisplayMode: 'vscTranslator.selectDisplayMode',
  toggleDisplay: 'vscTranslator.toggleDisplay',
  reconnect: 'vscTranslator.reconnect',
  addTerm: 'vscTranslator.addGlossaryTerm',
  clearCache: 'vscTranslator.clearCache',
  removeApiKey: 'vscTranslator.removeApiKey',
  copy: 'vscTranslator.copyTranslation',
  showMenu: 'vscTranslator.showMenu',
} as const;
