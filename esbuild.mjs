// Bundles the extension, and optionally its integration tests, with esbuild.
//
// Flags:
//   --production  Minify and omit source maps.
//   --watch       Rebuild on change.
//   --tests       Also bundle the integration tests into out/.
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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
  // Prefer ES modules, since the CommonJS build of jsonc-parser cannot be bundled.
  mainFields: ['module', 'main'],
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

/** Copies files that are needed at runtime but cannot be bundled. */
async function copyAssets() {
  await mkdir('dist', { recursive: true });
  await copyFile('node_modules/vscode-oniguruma/release/onig.wasm', 'dist/onig.wasm');

  // The licenses of bundled packages require their text to be included.
  const { dependencies } = JSON.parse(await readFile('package.json', 'utf8'));
  const notices = await Promise.all(
    Object.keys(dependencies).map(async (name) => {
      const files = await readdir(`node_modules/${name}`);
      const license = files.find((file) => /^licen[cs]e/i.test(file));
      if (!license) throw new Error(`${name} has no license file`);
      return `${name}\n\n${await readFile(`node_modules/${name}/${license}`, 'utf8')}`;
    }),
  );
  await writeFile('dist/THIRD_PARTY_LICENSES.txt', notices.join(`\n${'-'.repeat(80)}\n\n`));
}

if (flags.has('--watch')) {
  await copyAssets();
  const contexts = await Promise.all(builds.map((options) => esbuild.context(options)));
  await Promise.all(contexts.map((context) => context.watch()));
} else {
  // Start clean so that stale source maps never end up in a package.
  await rm('dist', { recursive: true, force: true });
  await copyAssets();
  await Promise.all(builds.map((options) => esbuild.build(options)));
}
