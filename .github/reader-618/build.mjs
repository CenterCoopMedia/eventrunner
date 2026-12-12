// Temporary (#618): build a test fixture the way
// e2e/error-recovery.spec.js does. Run from a checkout's root:
//   node <this file> <fixtureDir> <outDir>
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const ROOT = process.cwd();
const out = path.resolve(process.argv[3]);
const FIXTURE = path.resolve(process.argv[2]);
const load = (file) => import(pathToFileURL(path.join(ROOT, file)).href);
const require = createRequire(path.join(ROOT, 'apps/web/package.json'));
const { build } = await import(pathToFileURL(require.resolve('vite')).href);
const { default: appConfig } = await load('apps/web/vite.config.js');
const { default: tailwindConfig } = await load('apps/web/tailwind.config.js');
const tailwindcss = require('tailwindcss');
const autoprefixer = require('autoprefixer');
process.env.NODE_ENV = 'production';
await build({
  ...appConfig({ command: 'build', mode: 'production', isSsrBuild: false }),
  configFile: false,
  mode: 'production',
  root: FIXTURE,
  publicDir: path.join(ROOT, 'apps/web/public'),
  logLevel: 'warn',
  css: { postcss: { plugins: [tailwindcss({
    ...tailwindConfig,
    content: [path.join(ROOT, 'apps/web/index.html'), path.join(ROOT, 'apps/web/src/**/*.{js,jsx}'), path.join(FIXTURE, '*.jsx')],
  }), autoprefixer()] } },
  define: {
    'import.meta.env.VITE_DEMO_MODE': JSON.stringify('false'),
    'import.meta.env.VITE_FUNCTIONS_ORIGIN': JSON.stringify('/telemetry'),
  },
  build: { outDir: out, emptyOutDir: true },
});
console.log(`built ${out}`);
