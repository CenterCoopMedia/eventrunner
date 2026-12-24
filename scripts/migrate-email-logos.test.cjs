'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');

const { migrateEmailLogos } = require('./migrate-email-logos.cjs');

const MARK = 'branding/def456/mark.png';
const OLD = 'branding/aaa111/old-logo.png';
const manifestPath = (source) => `${source.split('/').slice(0, -1).join('/')}/_sizes/manifest.json`;
const ready = (source, generation) => ({
  status: 'ready', source, sourceGeneration: generation, width: 724, height: 724, sizes: [{ target: 320 }],
});

function fakes({ theme, manifests = {}, originals = {} }) {
  const objects = new Map();
  for (const [source, manifest] of Object.entries(manifests)) {
    objects.set(manifestPath(source), Buffer.from(JSON.stringify(manifest)));
  }
  for (const [key, buffer] of Object.entries(originals)) objects.set(key, buffer);
  const saves = [];
  const bucket = {
    getFiles: async ({ prefix }) => [[...objects.keys()].filter((name) => name.startsWith(prefix)).map((name) => ({ name }))],
    file: (name, { generation } = {}) => ({
      download: async () => {
        const key = generation ? `${name}#${generation}` : name;
        if (!objects.has(key)) throw Object.assign(new Error('No such object'), { code: 404 });
        return [objects.get(key)];
      },
      getMetadata: async () => {
        if (!objects.has(name)) throw Object.assign(new Error('No such object'), { code: 404 });
        return [{ generation: '1' }];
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

test('adds an email copy to every ready branding upload, and touches nothing else', async () => {
  const png = await sharp({ create: { width: 724, height: 724, channels: 4, background: { r: 47, g: 90, b: 67, alpha: 1 } } })
    .png().toBuffer();
  const { db, bucket, saves, objects } = fakes({
    theme: { logos: { primary: 'branding/logo.svg', mark: MARK } },
    manifests: { [MARK]: ready(MARK, '9'), [OLD]: ready(OLD, '4') },
    originals: { [`${MARK}#9`]: png, [`${OLD}#4`]: png },
  });
  const result = await migrateEmailLogos({ db, bucket });
  assert.equal(result.written, 2);
  assert.ok(result.logoBytes > 0);
  assert.deepEqual(saves.map((save) => save.name).sort(), [
    'branding/aaa111/_sizes/4/email.png', manifestPath(OLD),
    'branding/def456/_sizes/9/email.png', manifestPath(MARK),
  ].sort());
  const manifest = JSON.parse(objects.get(manifestPath(MARK)).toString('utf8'));
  assert.deepEqual(manifest.sizes, [{ target: 320 }]);
  assert.deepEqual(manifest.email, { path: 'branding/def456/_sizes/9/email.png', width: 112, height: 112, bytes: result.logoBytes, tones: [] });
  assert.ok(saves.every((save) => save.options.metadata.metadata.imageSizeOf));

  // A second run only reads.
  const again = await migrateEmailLogos({ db, bucket });
  assert.equal(again.present, 2);
  assert.equal(saves.length, 4);
});

test('adds both email copies to a library picture, and keeps a logo copy that is there', async () => {
  const PHOTO = 'cms-images/ccc333/room.png';
  const png = await sharp({ create: { width: 724, height: 724, channels: 3, background: { r: 47, g: 90, b: 67 } } }).png().toBuffer();
  const logo = { path: 'cms-images/ccc333/_sizes/5/email.png', width: 112, height: 112, bytes: 9, tones: [] };
  const { db, bucket, saves, objects } = fakes({
    theme: {}, manifests: { [PHOTO]: { ...ready(PHOTO, '5'), email: logo } }, originals: { [`${PHOTO}#5`]: png },
  });
  assert.equal((await migrateEmailLogos({ db, bucket })).written, 1);
  assert.deepEqual(saves.map((save) => save.name), ['cms-images/ccc333/_sizes/5/email.jpg', manifestPath(PHOTO)]);
  const manifest = JSON.parse(objects.get(manifestPath(PHOTO)).toString('utf8'));
  assert.deepEqual(manifest.email, logo);
  assert.deepEqual([manifest.emailPicture.width, manifest.emailPicture.height], [724, 362]);
  assert.equal((await migrateEmailLogos({ db, bucket })).present, 1);
});

test('one picture that cannot be read does not stop the others', async () => {
  const { db, bucket } = fakes({ theme: {}, manifests: { [MARK]: ready(MARK, '9') }, originals: { [`${MARK}#9`]: Buffer.from('broken') } });
  assert.equal((await migrateEmailLogos({ db, bucket }))['not-ready'], 1);
});

test('writes nothing for a manifest that is not ready or whose original moved on', async () => {
  const renderLogo = () => { throw new Error('no render expected'); };
  const { db, bucket, saves } = fakes({
    theme: {},
    manifests: { [MARK]: { ...ready(MARK, '9'), status: 'refused' }, [OLD]: ready(OLD, '4') },
  });
  const result = await migrateEmailLogos({ db, bucket, renderLogo });
  assert.equal(result['not-ready'], 1);
  assert.equal(result['source-changed'], 1);
  assert.equal(result.logoBytes, null);
  assert.equal(saves.length, 0);
});
