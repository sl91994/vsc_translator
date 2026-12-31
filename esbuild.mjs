// Bundles the extension, and optionally its integration tests, with esbuild.
//
// Flags:
//   --production  Minify and omit source maps.
//   --watch       Rebuild on change.
//   --tests       Also bundle the integration tests into out/.
import { rm } from 'node:fs/promises';
import * as esbuild from 'esbuild';

const flags = new Set(process.argv.slice(2));
const production = flags.has('--production');

/** Options shared by every bundle. @type {esbuild.BuildOptions} */
const common = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  // Node.js version embedded in the oldest supported VS Code (see engines.vscode).
  target: 'node22',
  // The editor injects this module at runtime.
  external: ['vscode'],
  minify: production,
  sourcemap: !production,
  logLevel: 'info',
};

/** @type {esbuild.BuildOptions[]} */
const builds = [{ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js' }];
if (flags.has('--tests')) {
  builds.push({
    ...common,
    entryPoints: ['test/integration/index.ts'],
    outfile: 'out/integration/index.js',
  });
}

if (flags.has('--watch')) {
  const contexts = await Promise.all(builds.map((options) => esbuild.context(options)));
  await Promise.all(contexts.map((context) => context.watch()));
} else {
  // Start clean so that stale source maps never end up in a package.
  await rm('dist', { recursive: true, force: true });
  await Promise.all(builds.map((options) => esbuild.build(options)));
}
