'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { emailLogoSource, loadEmailImages } = require('./images.cjs');
const { frameTokens } = require('../events/eventEmail.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');

const loadLogo = async (theme, getBucket, email = null) => (await loadEmailImages({ db: null, theme, email, getBucket })).emailLogo;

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

test('the logo is the email copy from the manifest, and null without a ready one', async () => {
  const theme = { logos: { primary: 'branding/logo.svg', mark: 'branding/def456/mark.png' } };
  const bucket = bucketWith({ [MANIFEST]: READY });
  assert.deepEqual(await loadLogo(theme, () => bucket),
    { path: 'branding/def456/_sizes/3/email.png', width: 112, height: 112 });
  assert.deepEqual(bucket.reads, [MANIFEST]);

  assert.equal(await loadLogo(theme, () => bucketWith({})), null);
  assert.equal(await loadLogo(theme, () => bucketWith({ [MANIFEST]: { ...READY, status: 'refused' } })), null);
  // A theme with no usable logo never touches storage.
  assert.equal(await loadLogo({}, () => { throw new Error('no read expected'); }), null);
});

const HOME = 'cms-images/home1/room.jpg';
const CHOSEN = 'cms-images/pick1/desk.jpg';
const EVENT = 'cms-images/event1/stage.jpg';
const manifestOf = (source) => `${source.split('/').slice(0, 2).join('/')}/_sizes/manifest.json`;
const jpeg = (source) => source.replace(/[^/]+$/, '_sizes/1/email.jpg');
const picture = (source) => ({ [manifestOf(source)]: {
  status: 'ready', source, sourceGeneration: '1', width: 1600, height: 800, sizes: [],
  emailPicture: { path: jpeg(source), width: 1200, height: 600 },
} });
const heroDb = () => makeFakeDb({
  'cmsContent/hero__title': { section: 'hero', blockType: 'text', value: 'Welcome' },
  'cmsContent/hero__old': { section: 'hero', blockType: 'image', url: 'cms-images/old1/old.jpg', visible: false },
  'cmsContent/hero__image': { section: 'hero', blockType: 'image', url: HOME, alt: 'A full room', visible: true },
});

test('the header picture is the one chosen for email, else the picture of the home page', async () => {
  const bucket = bucketWith({ ...picture(HOME), ...picture(CHOSEN) });
  const load = async (email) => (await loadEmailImages({ db: heroDb(), theme: null, email, getBucket: () => bucket })).emailPicture;
  assert.deepEqual(await load({ design: 'picture' }), { path: jpeg(HOME), width: 1200, height: 600, alt: 'A full room' });
  assert.deepEqual(await load({ design: 'picture', headerImage: CHOSEN, alt: 'A desk' }), { path: jpeg(CHOSEN), width: 1200, height: 600, alt: 'A desk' });
  // A design with no picture reads nothing.
  assert.equal(await load({ design: 'color' }), null);
  assert.equal((await loadEmailImages({ db: null, theme: null, email: null, getBucket: () => { throw new Error('no read expected'); } })).emailPicture, null);
});

test('a logo chosen for email replaces the logo of the site', () => {
  const theme = { logos: { primary: 'branding/abc123/logo.png' } };
  assert.equal(emailLogoSource(theme, { design: 'color', logo: 'cms-images/x1/mark.png' }), 'cms-images/x1/mark.png');
  assert.equal(emailLogoSource(theme, { design: 'color' }), 'branding/abc123/logo.png');
});

test('an event email shows the picture of its event, then the one of the site when the site is its organizer', async () => {
  const bucket = bucketWith(picture(EVENT));
  const site = { path: jpeg(HOME), alt: 'A full room' };
  const tokens = async (event, config = {}) => {
    const { header_image_url: url, header_image_alt: alt } = await frameTokens({
      event: { name: 'Example Press Club' }, organizer: { name: 'Example Press Club' }, email: { design: 'picture' },
      emailPicture: site, tierA: { storageBucket: 'club.appspot.com' }, ...config,
    }, { title: 'Budgets', ...event }, () => bucket);
    return [decodeURIComponent(url).match(/o\/(.*)\?/)?.[1] ?? '', alt];
  };
  assert.deepEqual(await tokens({ image: EVENT, alt: 'A stage' }), [jpeg(EVENT), 'A stage']);
  assert.deepEqual(await tokens({}), [jpeg(HOME), 'A full room']);
  // The conference's own picture would name the wrong event.
  const conference = { event: { name: 'Example Summit' } };
  assert.deepEqual(await tokens({}, conference), ['', '']);
  assert.deepEqual(await tokens({}, { ...conference, email: { design: 'picture', headerImage: HOME, alt: 'A full room' } }), [jpeg(HOME), 'A full room']);
});
