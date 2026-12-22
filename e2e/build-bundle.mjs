// CI's "E2E bundle" job: seeds fresh emulators as each shard does, then
// builds the bundle every shard serves (e2e/bundle.mjs). Runs inside
// scripts/dev/emulators.cjs exec, with the shards' pinned ports.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBundle, bundleDir } from './bundle.mjs';
import { seed } from './global-setup.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// As playwright.config.js does: generation writes over a copy of the committed snapshot.
process.env.E2E_GENERATED_DIR = path.join(os.tmpdir(), 'e2e-seeded-snapshot', 'src', 'generated');
fs.cpSync(path.join(ROOT, 'apps/web/src/generated'), process.env.E2E_GENERATED_DIR, { recursive: true });

await seed();
buildBundle(bundleDir());
