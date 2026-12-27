// The built, bundled app for the slow-network specs (#2186): visitors get the
// bundle, not the dev server's thousands of unbundled modules. A spec opts in
// with `test.use({ bundled: true })` (e2e/fixtures.mjs).
//
// The bundle is built from the run's seeded first-paint snapshot, with the
// emulator ports of the run baked in. CI builds it once in its own job, with
// the same pinned ports and seed as every shard, and each shard checks that
// its own snapshot matches before serving it. A local run builds its own.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import webEnv from '../scripts/dev/e2e-web-env.cjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIGEST_FILE = 'e2e-snapshot.sha256';

export function bundleDir(env = process.env) {
  return env.E2E_BUNDLE_DIR || path.join(os.tmpdir(), 'e2e-bundle');
}

/** The seeded snapshot the bundle paints first, without its generation time. */
export function snapshotDigest(generatedDir) {
  const hash = createHash('sha256');
  for (const name of fs.readdirSync(generatedDir).sort()) {
    const text = fs.readFileSync(path.join(generatedDir, name), 'utf8')
      .replace(/^export const snapshotGeneratedAt = .*$/m, '');
    hash.update(`${name}\0${text}\0`);
  }
  return hash.digest('hex');
}

export function buildBundle(outDir = bundleDir(), env = process.env) {
  const generatedDir = env.E2E_GENERATED_DIR;
  const result = spawnSync('npm', ['run', 'build', '-w', 'apps/web', '--', '--outDir', outDir, '--emptyOutDir'], {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...env,
      ...webEnv.e2eWebEnv(env),
      // A Vite dev server that an earlier spec started leaves
      // NODE_ENV=development in this process, and a development build keeps
      // the specimen pages.
      NODE_ENV: 'production',
      VITE_E2E_EMULATOR_BUILD: 'true',
      VITE_ENABLE_CLIENT_ERROR_REPORTING: 'false',
    },
  });
  if (result.status !== 0) throw new Error(`[e2e bundle] vite build exited with ${result.status ?? result.signal}.`);
  fs.writeFileSync(path.join(outDir, DIGEST_FILE), `${snapshotDigest(generatedDir)}\n`);
}

/** Builds the bundle unless one is there, checks it was built from this seed, and serves it. */
export async function serveBundle(env = process.env) {
  const dir = bundleDir(env);
  if (!fs.existsSync(path.join(dir, 'index.html'))) {
    console.log(`[e2e global-setup] building the bundle into ${dir}`);
    buildBundle(dir, env);
  }
  const built = fs.readFileSync(path.join(dir, DIGEST_FILE), 'utf8').trim();
  const seeded = snapshotDigest(env.E2E_GENERATED_DIR);
  if (built !== seeded) {
    throw new Error(`[e2e global-setup] the bundle in ${dir} was built from another seed (snapshot ${built.slice(0, 12)}, this run ${seeded.slice(0, 12)}). Check that its job used the same pinned ports.`);
  }
  const { port, hostname } = new URL(env.E2E_BUNDLE_URL);
  const { preview } = await import('vite');
  // preview() sets NODE_ENV=production on this process when it is unset, and
  // the test workers inherit it: a Vite dev server a spec starts would then
  // run without import.meta.env.DEV (admin-specimen's before view).
  const nodeEnv = process.env.NODE_ENV;
  const server = await preview({
    root: path.join(ROOT, 'apps/web'),
    configFile: false,
    logLevel: 'warn',
    build: { outDir: dir },
    preview: { host: hostname, port: Number(port), strictPort: true },
  });
  // Close no unused connection (apps/web/keepConnections.js).
  server.httpServer.keepAliveTimeout = 0;
  if (nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = nodeEnv;
  return () => server.close();
}
