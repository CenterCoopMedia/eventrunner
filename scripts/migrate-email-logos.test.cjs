'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const { migrateEmailLogos } = require('./migrate-email-logos.cjs');

const SOURCE = 'branding/def456/mark.png';
const MANIFEST = 'branding/def456/_sizes/manifest.json';

function fakes({ theme, manifest, original }) {
  const objects = new Map();
  if (manifest) objects.set(MANIFEST, Buffer.from(JSON.stringify(manifest)));
  if (original) objects.set(`${SOURCE}#${manifest?.sourceGeneration}`, original);
  const saves = [];
  const bucket = {
    file: (name, { generation } = {}) => ({
      download: async () => {
        const key = generation ? `${name}#${generation}` : name;
        if (!objects.has(key)) throw Object.assign(new Error('No such object'), { code: 404 });
        return [objects.get(key)];
      },
      save: async (buffer, options) => {
        saves.push({ name, options });
        objects.set(name, buffer);
      },
    }),
  };
  const db = { collection: () => ({ doc: () => ({ get: async () => ({ data: () => theme }) }) }) };
  return { db, bucket, saves, objects };
}

const THEME = { logos: { primary: 'branding/logo.svg', mark: SOURCE } };
const READY = { status: 'ready', source: SOURCE, sourceGeneration: '9', width: 724, height: 724, sizes: [{ target: 320 }] };

test('adds the email copy and its manifest entry, and touches nothing else', async () => {
  const original = await sharp({ create: { width: 724, height: 724, channels: 4, background: { r: 47, g: 90, b: 67, alpha: 1 } } }).png().toBuffer();
  const { db, bucket, saves, objects } = fakes({ theme: THEME, manifest: READY, original });
  const result = await migrateEmailLogos({ db, bucket });
  assert.equal(result.status, 'written');
  assert.equal(result.height, 112);
  assert.deepEqual(saves.map((save) => save.name), ['branding/def456/_sizes/9/email.png', MANIFEST]);
  const manifest = JSON.parse(objects.get(MANIFEST).toString('utf8'));
  assert.deepEqual(manifest.sizes, READY.sizes);
  assert.deepEqual(manifest.email, { path: 'branding/def456/_sizes/9/email.png', width: 112, height: 112, bytes: result.bytes });
  assert.ok(saves.every((save) => save.options.metadata.metadata.imageSizeOf === SOURCE));

  // A second run reads the manifest and stops.
  assert.equal((await migrateEmailLogos({ db, bucket })).status, 'present');
  assert.equal(saves.length, 2);
});

test('writes nothing without a logo, a ready manifest, or the listed original', async () => {
  const render = () => { throw new Error('no render expected'); };
  for (const [state, expected] of [
    [{ theme: {} }, 'no-logo'],
    [{ theme: THEME }, 'no-ready-manifest'],
    [{ theme: THEME, manifest: { ...READY, status: 'refused' } }, 'no-ready-manifest'],
    [{ theme: THEME, manifest: READY }, 'source-changed'],
  ]) {
    const { db, bucket, saves } = fakes(state);
    assert.equal((await migrateEmailLogos({ db, bucket, render })).status, expected);
    assert.equal(saves.length, 0);
  }
});
