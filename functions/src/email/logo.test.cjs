'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { emailLogoSource, loadEmailLogo } = require('./logo.cjs');

const MANIFEST = 'branding/def456/_sizes/manifest.json';
const READY = {
  status: 'ready', source: 'branding/def456/mark.png', sourceGeneration: '3', width: 724, height: 724, sizes: [],
  email: { path: 'branding/def456/_sizes/3/email.png', width: 112, height: 112, bytes: 9056 },
};

function bucketWith(objects) {
  const reads = [];
  return {
    reads,
    file: (name) => ({
      download: async () => {
        reads.push(name);
        if (!(name in objects)) throw Object.assign(new Error('No such object'), { code: 404 });
        return [Buffer.from(JSON.stringify(objects[name]))];
      },
    }),
  };
}

test('the email logo follows the site header order: an uploaded primary, else the uploaded mark', () => {
  assert.equal(emailLogoSource({ logos: { primary: 'branding/abc123/logo.png', mark: 'branding/def456/mark.png' } }),
    'branding/abc123/logo.png');
  // A seeded placeholder or a vector primary gives way to the mark.
  assert.equal(emailLogoSource({ logos: { primary: 'branding/logo.svg', mark: 'branding/def456/mark.png' } }),
    'branding/def456/mark.png');
  assert.equal(emailLogoSource({ logos: { primary: 'branding/abc123/logo.svg' } }), null);
  assert.equal(emailLogoSource(null), null);
});

test('loadEmailLogo reads the email copy from the manifest, and gives null without a ready one', async () => {
  const theme = { logos: { primary: 'branding/logo.svg', mark: 'branding/def456/mark.png' } };
  const bucket = bucketWith({ [MANIFEST]: READY });
  assert.deepEqual(await loadEmailLogo(theme, () => bucket),
    { path: 'branding/def456/_sizes/3/email.png', width: 112, height: 112 });
  assert.deepEqual(bucket.reads, [MANIFEST]);

  assert.equal(await loadEmailLogo(theme, () => bucketWith({})), null);
  assert.equal(await loadEmailLogo(theme, () => bucketWith({ [MANIFEST]: { ...READY, status: 'refused' } })), null);
  // A theme with no usable logo never touches storage.
  assert.equal(await loadEmailLogo({}, () => { throw new Error('no read expected'); }), null);
});
