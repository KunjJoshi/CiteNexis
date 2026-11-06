// Bundles the extension's scripts into dist/. Run `npm run build` (or `npm run watch`).
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');

const shared = {
  bundle: true,
  target: 'chrome116',
  platform: 'browser',
  sourcemap: 'linked',
  logLevel: 'info',
  outdir: 'dist',
};

const builds = [
  // The service worker is declared "type": "module" in the manifest.
  { ...shared, format: 'esm', entryPoints: { background: 'src/background/service-worker.js' } },
  // Content scripts and pages run as classic scripts.
  {
    ...shared,
    format: 'iife',
    entryPoints: {
      content: 'src/content/content.js',
      sidepanel: 'src/ui/sidepanel.js',
      popup: 'src/ui/popup.js',
      options: 'src/ui/options.js',
    },
  },
];

if (watch) {
  for (const options of builds) await (await esbuild.context(options)).watch();
} else {
  await Promise.all(builds.map((options) => esbuild.build(options)));
}
