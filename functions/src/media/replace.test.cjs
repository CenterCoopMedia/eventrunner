'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createCmsPublishHandler } = require('../cms/publish.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { scanReplacementUsage } = require('./usage.cjs');
const { replaceImageFields } = require('./replacementPlacements.cjs');
const { MAX_ALT_LENGTH } = require('shared/imageCaption');
const { validateEventConfig } = require('shared/config');

const source = 'cms-images/old/old.png';
const target = 'cms-images/new/new.png';
const other = 'cms-images/other/photo.png';
const bucketName = 'fixture.appspot.com';
const hostedOld = `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/${encodeURIComponent(source)}?alt=media`;
const requestId = '12d4b840-52b0-4af5-8f88-d40836151a48';
const operator = { uid: 'owner', email: 'owner@example.test', email_verified: true };
const staff = { uid: 'staff', email: 'staff@example.test', email_verified: true };

function fixture() {
  const image = { blockType: 'image', url: source, alt: 'Old description', caption: 'Old caption', focalX: 79 };
  const db = makeFakeDb({
    'config/bootstrap': { adminEmails: [operator.email], staffEmails: [staff.email] },
    'media_assets/old': { path: source, alt: 'Asset alt', credit: 'Original photographer' },
    'media_assets/new': { path: target, alt: 'Replacement alt', caption: 'Replacement caption', credit: 'Replacement photographer' },
    'cmsContent/hero__image': { ...image, section: 'hero', field: 'image', revision: 2, visible: true },
    'cmsContent_drafts/hero__image': { ...image, status: 'dirty', basedOnRevision: 2, focalX: 28 },
    'cmsContent/travel-arrival__photo': {
      ...image, section: 'travel-arrival', field: 'photo', revision: 4, visible: true,
      descriptionOverride: { assetId: 'old', caption: '', credit: '' },
    },
    'cmsContent_drafts/travel-arrival__photo': {
      ...image, url: 'cms-images/other/photo.png', status: 'dirty', basedOnRevision: 4,
      updatedBy: staff.email, updatedAt: '2026-11-19T19:00:00.000Z',
    },
    'cmsContent/travel-arrival__link': { blockType: 'cta', url: source, label: 'Keep this destination' },
    'cmsContent/travel-arrival__gallery': {
      blockType: 'gallery', layout: 'carousel', revision: 2, visible: true,
      images: [{ url: other, alt: 'Other photo' }, { url: source, alt: 'Gallery photo' }],
    },
    'cmsUpdates/arrival': { title: 'Arrival', featuredImage: { url: hostedOld, alt: 'Feature alt' },
      content: [{ type: 'image', image: { url: source, alt: 'Body alt' } }], revision: 1, visible: true },
    'cmsOrganizations/patron': { name: 'Patron', logoPath: source, tier: 'gold', revision: 1, visible: true },
    'cmsTimeline/first-edition': {
      year: 2024, title: 'First edition', url: '/first-edition', image: source, alt: 'Live timeline photo',
      revision: 2, visible: true, seeded: true,
    },
    'cmsTimeline_drafts/first-edition': {
      year: 2024, title: 'First edition', url: '/first-edition', image: source, alt: 'Draft timeline photo',
      description: 'Unpublished text', basedOnRevision: 2, status: 'dirty',
    },
    'config/theme': {
      logos: { primary: source, footer: 'branding/another.png' }, preset: 'zine',
      footerLogo: true, logoAlt: 'Old footer logo', headerLogo: 'both', heroLogo: 'above',
    },
    'config/event': { venue: { map: { image: source, alt: 'The map', markers: [{ x: 44, y: 20 }] } } },
    'config/email': { design: 'picture', headerImage: source, alt: 'The hall', logo: source },
  });
  const handler = createCmsPublishHandler({
    db, auth: { verifyIdToken: async (token) => token === 'staff' ? staff : operator },
    getConfig: async () => ({}), getBucket: () => ({ name: bucketName, file: () => ({ exists: async () => [true] }) }),
    env: {}, log: { warn() {}, error() {} },
  });
  async function call(body, token = 'owner') {
    const response = { status(code) { this.code = code; return this; }, json(data) { this.body = data; return this; } };
    await handler({ method: 'POST', headers: { authorization: `Bearer ${token}` }, body }, response);
    return response;
  }
  return { db, call };
}

test('replacement usage finds actual image slots across revisions and leaves image links alone', async () => {
  const { db, call } = fixture();
  const refs = (await scanReplacementUsage({ db, paths: [source], bucket: bucketName }))[source];
  assert.deepEqual(refs.map(({ docPath, field }) => `${docPath}:${field}`).sort(), [
    'cmsContent/hero__image:url', 'cmsContent/travel-arrival__gallery:images.1.url',
    'cmsContent/travel-arrival__photo:url', 'cmsContent_drafts/hero__image:url',
    'cmsOrganizations/patron:logoPath', 'cmsTimeline/first-edition:image', 'cmsTimeline_drafts/first-edition:image',
    'cmsUpdates/arrival:content.0.image.url', 'cmsUpdates/arrival:featuredImage.url',
    'config/email:headerImage', 'config/email:logo', 'config/event:venue.map.image', 'config/theme:logos.primary',
  ]);
  assert.equal(refs.find(({ docPath }) => docPath === 'cmsContent/travel-arrival__photo').label, 'travel-arrival · photo');
  const input = { assetId: 'old', replacementId: 'new', references: refs };
  assert.equal((await call({ requestId, mediaReplacement: input }, 'staff')).code, 403);
  const stale = await call({ requestId, mediaReplacement: { ...input, references: refs.slice(1) } });
  assert.equal(stale.code, 409);
  assert.equal(stale.body.error.code, 'usage-changed');
  assert.equal(db.writes.length, 0);
});

test('replacement resumes committed groups through the publish receipt without publishing unrelated edits', async (t) => {
  const { db, call } = fixture();
  const references = (await scanReplacementUsage({ db, paths: [source], bucket: bucketName }))[source];
  const input = { requestId, mediaReplacement: { assetId: 'old', replacementId: 'new', references } };
  const transaction = db.runTransaction.bind(db);
  let attempt = 0;
  t.mock.method(db, 'runTransaction', (callback) => {
    attempt += 1;
    if (attempt === 2) return Promise.reject(new Error('Commit unavailable'));
    return transaction(callback);
  });
  const partial = await call(input);
  assert.equal(partial.code, 200);
  assert.equal(partial.body.status, 'failed');
  assert.ok(partial.body.changed.length > 0);
  assert.ok(partial.body.failed.length > 0);
  const [partialLog] = db.ids('admin_logs');
  assert.equal(db.read('admin_logs', partialLog).action, 'mediaReplaceFailed');
  assert.equal(db.read('admin_logs', partialLog).docPath, `cmsPublishQueue/${requestId}`);
  const completedBefore = db.writes.filter(({ path }) => path === 'cmsContent/hero__image').length;
  assert.equal(completedBefore, 1);

  const resumed = await call({ queueId: requestId });
  assert.equal(resumed.code, 200);
  assert.equal(resumed.body.status, 'done');
  assert.equal(resumed.body.changed.length, references.length);
  assert.deepEqual(resumed.body.failed, []);
  assert.equal(resumed.body.publisher.status, 'skipped');
  assert.equal(db.writes.filter(({ path }) => path === 'cmsContent/hero__image').length, completedBefore);
  assert.equal(db.read('cmsContent', 'hero__image').revision, 3);
  assert.equal(db.read('cmsContent', 'hero__image').focalX, 79);
  assert.equal(db.read('cmsContent_drafts', 'hero__image').focalX, 28);
  assert.equal(db.read('cmsContent_drafts', 'hero__image').status, 'dirty');
  const photo = db.read('cmsContent', 'travel-arrival__photo');
  assert.deepEqual([photo.url, photo.alt, photo.caption, photo.descriptionOverride],
    [target, 'Replacement alt', undefined, undefined]);
  const untouchedDraft = db.read('cmsContent_drafts', 'travel-arrival__photo');
  assert.equal(untouchedDraft.basedOnRevision, 5);
  assert.equal(untouchedDraft.url, 'cms-images/other/photo.png');
  assert.equal(untouchedDraft.updatedBy, staff.email);
  assert.equal(untouchedDraft.updatedAt, '2026-11-19T19:00:00.000Z');
  assert.equal(db.read('cmsContent', 'travel-arrival__link').url, source);
  const gallery = db.read('cmsContent', 'travel-arrival__gallery');
  assert.equal(gallery.layout, 'carousel');
  assert.deepEqual(gallery.images, [{ url: other, alt: 'Other photo' }, { url: target, alt: 'Replacement alt' }]);
  assert.equal(db.read('cmsUpdates', 'arrival').content[0].image.url, target);
  assert.equal(db.read('cmsUpdates', 'arrival').featuredImage.url, target);
  assert.equal(db.read('cmsOrganizations', 'patron').logoPath, target);
  const timeline = db.read('cmsTimeline', 'first-edition');
  assert.deepEqual([timeline.image, timeline.alt, timeline.url, timeline.description, timeline.revision, timeline.seeded],
    [target, 'Replacement alt', '/first-edition', undefined, 3, undefined]);
  const timelineDraft = db.read('cmsTimeline_drafts', 'first-edition');
  assert.deepEqual([
    timelineDraft.image, timelineDraft.alt, timelineDraft.description, timelineDraft.basedOnRevision, timelineDraft.status,
  ],
    [target, 'Replacement alt', 'Unpublished text', 3, 'dirty']);
  const timelineVersion = db.ids('cmsVersionHistory').map((id) => db.read('cmsVersionHistory', id))
    .find(({ docPath }) => docPath === 'cmsTimeline/first-edition');
  assert.deepEqual([timelineVersion.revision, timelineVersion.fields.image, timelineVersion.fields.description],
    [3, target, undefined]);
  assert.equal(db.read('config', 'theme').logos.primary, target);
  assert.equal(db.read('config', 'theme').logos.footer, 'branding/another.png');
  const theme = db.read('config', 'theme');
  assert.deepEqual([theme.logoAlt, theme.headerLogo, theme.heroLogo, theme.footerLogo],
    ['Replacement alt', 'both', 'above', true]);
  assert.ok(db.ids('cmsVersionHistory').some((id) => db.read('cmsVersionHistory', id).docPath === 'config/theme'));
  assert.deepEqual(db.read('config', 'event').venue.map.markers, [{ x: 44, y: 20 }]);
  const { design, headerImage, alt, logo } = db.read('config', 'email');
  assert.deepEqual([design, headerImage, alt, logo], ['picture', target, 'Replacement alt', target]);
  assert.ok(db.read('media_assets', 'old'));
});

test('keeping descriptions retains authored text and pins the old inherited text, including blanks', async () => {
  const { db, call } = fixture();
  const references = (await scanReplacementUsage({ db, paths: [source], bucket: bucketName }))[source];
  const outcome = await call({ requestId, mediaReplacement: { assetId: 'old', replacementId: 'new', references, keepDescription: true } });
  assert.equal(outcome.body.status, 'done');
  const inherited = { assetId: 'new', caption: '', credit: 'Original photographer' };
  const { url, alt, caption, descriptionOverride } = db.read('cmsContent', 'hero__image');
  assert.deepEqual([url, alt, caption, descriptionOverride], [target, 'Old description', 'Old caption', inherited]);
  assert.deepEqual(db.read('cmsContent', 'travel-arrival__photo').descriptionOverride, { ...inherited, credit: '' });
  assert.deepEqual(db.read('cmsUpdates', 'arrival').featuredImage.descriptionOverride, { ...inherited, credit: '' });
  assert.deepEqual(db.read('cmsUpdates', 'arrival').content[0].image.descriptionOverride, inherited);
  assert.deepEqual(db.read('config', 'event').venue.map.descriptionOverride, inherited);
  assert.equal(db.read('config', 'theme').logoAlt, 'Old footer logo');
  assert.deepEqual(db.read('cmsContent', 'travel-arrival__gallery').images[1], { url: target, alt: 'Gallery photo' });
  const timeline = db.read('cmsTimeline', 'first-edition');
  const timelineDraft = db.read('cmsTimeline_drafts', 'first-edition');
  assert.deepEqual([timeline.image, timeline.alt], [target, 'Live timeline photo']);
  assert.deepEqual([timelineDraft.image, timelineDraft.alt], [target, 'Draft timeline photo']);
});

test('a banner picture takes the new description and drops the translated one for the old picture', () => {
  const doc = {
    blockType: 'banner', heading: 'Join us', image: source, alt: 'Old description',
    translations: { es: { heading: 'Únase', alt: 'Descripción antigua' }, fr: { alt: 'Ancienne' } },
  };
  const replace = (keepDescription) => replaceImageFields({
    collection: 'cmsContent', id: 'welcome__banner', doc, expected: ['image'],
    source: { id: 'old', path: source, alt: 'Old description' },
    target: { id: 'new', path: target, alt: 'New description' },
    bucket: bucketName, keepDescription,
  });
  const { next, changed, failed } = replace(false);
  assert.deepEqual([changed, failed], [['image'], []]);
  assert.deepEqual([next.image, next.alt, next.translations], [target, 'New description', { es: { heading: 'Únase' } }]);
  assert.deepEqual(replace(true).next.translations, doc.translations);
});

test('the header picture and logo of the emails take only an image that an email can show', () => {
  const doc = { design: 'picture', headerImage: source, alt: 'The hall', logo: source };
  const replace = (path) => replaceImageFields({
    collection: 'config', id: 'email', doc, expected: ['headerImage', 'logo'], bucket: bucketName, keepDescription: false,
    source: { id: 'old', path: source, alt: 'Old' }, target: { id: 'new', path, alt: 'New' },
  });
  const good = replace('cms-images/new1/hall.jpg');
  assert.deepEqual(good.failed, []);
  assert.deepEqual(good.next, { design: 'picture', headerImage: 'cms-images/new1/hall.jpg', alt: 'New', logo: 'cms-images/new1/hall.jpg' });
  const refused = replace('cms-images/new1/hall.gif').failed;
  assert.deepEqual(refused.map(({ field }) => field), ['headerImage', 'logo']);
  assert.match(refused[0].reason, /PNG, JPEG or WebP/);
});

test('a picture for dark mode is replaced and leaves the day picture\'s description alone (issue 2055)', () => {
  const day = 'cms-images/day/hall.jpg';
  const block = { blockType: 'image', url: day, darkUrl: source, alt: 'The hall', caption: 'Doors at nine' };
  const page = { comingSoonPage: { image: day, imageDark: source, alt: 'The hall' } };
  const args = { source: { id: 'old', path: source, alt: 'Old' }, target: { id: 'new', path: target, alt: 'New' }, bucket: bucketName, keepDescription: false };
  const hero = replaceImageFields({ ...args, collection: 'cmsContent', id: 'hero__image', doc: block, expected: ['darkUrl'] });
  assert.deepEqual([hero.changed, hero.failed], [['darkUrl'], []]);
  assert.deepEqual(hero.next, { ...block, darkUrl: target });
  const soon = replaceImageFields({ ...args, collection: 'config', id: 'event', doc: page, expected: ['comingSoonPage.imageDark'] });
  assert.deepEqual([soon.changed, soon.failed], [['comingSoonPage.imageDark'], []]);
  assert.deepEqual(soon.next.comingSoonPage, { ...page.comingSoonPage, imageDark: target });
});

test('a replaced day picture drops its picture for dark mode, unless the same replacement swaps both (issue 2055)', () => {
  const night = 'cms-images/night/hall.jpg';
  const block = { blockType: 'image', url: source, darkUrl: night, alt: 'The hall' };
  const page = { comingSoonPage: { image: source, imageDark: night, alt: 'The hall' } };
  const args = { source: { id: 'old', path: source, alt: 'Old' }, target: { id: 'new', path: target, alt: 'New' }, bucket: bucketName, keepDescription: false };
  const hero = replaceImageFields({ ...args, collection: 'cmsContent', id: 'hero__image', doc: block, expected: ['url'] });
  assert.deepEqual(hero.next, { blockType: 'image', url: target, alt: 'New' });
  const soon = replaceImageFields({ ...args, collection: 'config', id: 'event', doc: page, expected: ['comingSoonPage.image'] });
  assert.deepEqual(soon.next.comingSoonPage, { image: target, alt: 'New' });
  const both = replaceImageFields({ ...args, collection: 'cmsContent', id: 'hero__image', doc: { ...block, darkUrl: source }, expected: ['url', 'darkUrl'] });
  assert.deepEqual([both.next.url, both.next.darkUrl], [target, target]);
});

test('a picture for dark mode alone is replaced with an asset that has no description (issue 2055)', async () => {
  const { db, call } = fixture();
  const night = 'cms-images/night/hall.jpg';
  await db.collection('media_assets').doc('old').update({ path: night });
  await db.collection('media_assets').doc('new').update({ alt: '' });
  await db.collection('cmsContent').doc('hero__night').set({ blockType: 'image', url: 'cms-images/day/hall.jpg', darkUrl: night, alt: 'The hall' });
  const references = (await scanReplacementUsage({ db, paths: [night], bucket: bucketName }))[night];
  assert.deepEqual(references, [{ docPath: 'cmsContent/hero__night', field: 'darkUrl', described: false }]);
  const result = await call({ requestId, mediaReplacement: { assetId: 'old', replacementId: 'new', references } });
  assert.notEqual(result.body?.error?.code, 'missing-image-description');
  assert.equal(result.code, 200);
});

test('a timeline image without replacement alt text refuses the whole request before any writes', async () => {
  const { db, call } = fixture();
  const timelineSource = 'cms-images/old/edition.png';
  await db.collection('media_assets').doc('old').update({ path: timelineSource });
  await db.collection('media_assets').doc('new').update({ alt: '' });
  await db.collection('cmsTimeline').doc('first-edition').update({ image: timelineSource });
  await db.collection('cmsOrganizations').doc('patron').update({ logoPath: timelineSource });
  const references = (await scanReplacementUsage({ db, paths: [timelineSource], bucket: bucketName }))[timelineSource];
  assert.deepEqual(references.map(({ docPath }) => docPath), ['cmsOrganizations/patron', 'cmsTimeline/first-edition']);
  const writesBefore = db.writes.length;
  const result = await call({ requestId, mediaReplacement: { assetId: 'old', replacementId: 'new', references } });
  assert.equal(result.code, 400);
  assert.equal(result.body.error.code, 'missing-image-description');
  assert.equal(db.writes.length, writesBefore);
});

test('a replacement that exceeds the timeline alt limit leaves both timeline revisions intact', async () => {
  const { db, call } = fixture();
  await db.collection('media_assets').doc('new').update({ alt: 'a'.repeat(241) });
  const references = (await scanReplacementUsage({ db, paths: [source], bucket: bucketName }))[source];
  const result = await call({ requestId, mediaReplacement: { assetId: 'old', replacementId: 'new', references } });
  const timelineFailures = result.body.failed.filter(({ docPath }) => docPath.startsWith('cmsTimeline'));
  assert.equal(timelineFailures.length, 2);
  assert.ok(timelineFailures.every(({ reason }) => /describe the image in 240 characters/.test(reason)));
  assert.equal(db.read('cmsTimeline', 'first-edition').image, source);
  assert.equal(db.read('cmsTimeline_drafts', 'first-edition').image, source);
});

test('a gallery that already contains the replacement keeps its images and reports the conflict', async () => {
  const { db, call } = fixture();
  const id = 'travel-arrival__gallery';
  const images = [{ url: target, alt: 'Already in the gallery' }, { url: source, alt: 'Gallery photo' }];
  await db.collection('cmsContent').doc(id).update({ images });
  const references = (await scanReplacementUsage({ db, paths: [source], bucket: bucketName }))[source];
  const outcome = await call({ requestId, mediaReplacement: { assetId: 'old', replacementId: 'new', references } });
  assert.equal(outcome.body.status, 'done');
  assert.equal(outcome.body.failed[0].field, 'images.1.url');
  assert.match(outcome.body.failed[0].reason, /already in the gallery/);
  assert.deepEqual(db.read('cmsContent', id).images, images);
});

test('a placement that moved after confirmation is reported and cannot strand the run', async (t) => {
  const { db, call } = fixture();
  const references = (await scanReplacementUsage({ db, paths: [source], bucket: bucketName }))[source];
  const transaction = db.runTransaction.bind(db);
  t.mock.method(db, 'runTransaction', async (callback) => {
    if (db.read('cmsContent_drafts', 'hero__image').url === source) {
      await db.collection('cmsContent_drafts').doc('hero__image').update({ url: 'cms-images/third/third.png' });
    }
    return transaction(callback);
  });
  const result = await call({ requestId, mediaReplacement: { assetId: 'old', replacementId: 'new', references } });
  assert.equal(result.body.status, 'done');
  assert.equal(result.body.failed.length, 2);
  assert.match(result.body.failed[0].reason, /changed after the usage check/);
  assert.equal(db.read('cmsContent', 'hero__image').url, source);
  assert.equal(db.read('cmsContent_drafts', 'hero__image').url, 'cms-images/third/third.png');
  const writes = db.writes.length;
  const retry = await call({ queueId: requestId });
  assert.equal(retry.body.status, 'done');
  assert.deepEqual(retry.body.failed, result.body.failed);
  assert.equal(db.writes.length, writes);
});

test('the coming-soon picture is replaced with its description, and its layout settings stay', () => {
  const doc = {
    name: 'Example Summit',
    comingSoonPage: { headline: 'Soon', image: source, alt: 'Old description', imageLayout: 'background', imageFade: 20 },
  };
  const replace = (keepDescription) => replaceImageFields({
    collection: 'config', id: 'event', doc, expected: ['comingSoonPage.image'],
    source: { id: 'old', path: source, alt: 'Old description' },
    target: { id: 'new', path: target, alt: 'New description' },
    bucket: bucketName, keepDescription,
  });
  const { next, changed, failed } = replace(false);
  assert.deepEqual([changed, failed], [['comingSoonPage.image'], []]);
  assert.deepEqual(next.comingSoonPage, { headline: 'Soon', image: target, alt: 'New description', imageLayout: 'background', imageFade: 20 });
  assert.equal(replace(true).next.comingSoonPage.alt, 'Old description');
});

test('a co-organizer logo in the event settings is replaced', () => {
  const event = { name: 'Example Summit', coOrganizers: [{ name: 'Example Library', logo: source }, { name: 'Example College', logo: null }] };
  const { next, changed, failed } = replaceImageFields({
    collection: 'config', id: 'event', doc: event, expected: ['coOrganizers.0.logo'],
    source: { id: 'old', path: source, alt: 'Old description' }, target: { id: 'new', path: target, alt: 'New description' },
    bucket: bucketName, keepDescription: false,
  });
  assert.deepEqual([changed, failed], [['coOrganizers.0.logo'], []]);
  assert.deepEqual(next.coOrganizers, [{ name: 'Example Library', logo: target }, { name: 'Example College', logo: null }]);
});

test('a coming-soon replacement with the longest library description saves and validates', () => {
  const alt = 'a'.repeat(MAX_ALT_LENGTH);
  const event = { name: 'Example Summit', shortName: 'EX', timezone: 'America/New_York', days: [], sender: { email: 'x@example.org' },
    comingSoonPage: { image: source, alt: 'Old description' } };
  const { next, failed } = replaceImageFields({
    collection: 'config', id: 'event', doc: event, expected: ['comingSoonPage.image'],
    source: { id: 'old', path: source, alt: 'Old description' },
    target: { id: 'new', path: target, alt },
    bucket: bucketName, keepDescription: false,
  });
  assert.deepEqual(failed, []);
  assert.equal(next.comingSoonPage.alt, alt);
  assert.deepEqual(validateEventConfig(next).errors, []);
});

test('a small event picture and a photo of one of its people are replaced', () => {
  const doc = { title: 'Records requests', image: source, alt: 'Old description', people: [{ name: 'Ada' }, { name: 'Lin', photo: source }], coOrganizers: [{ name: 'Example Library', logo: source }] };
  const replace = (alt) => replaceImageFields({
    collection: 'cmsEvents', id: 'records-requests', doc, expected: ['image', 'people.1.photo', 'coOrganizers.0.logo'],
    source: { id: 'old', path: source, alt: 'Old description' }, target: { id: 'new', path: target, alt },
    bucket: bucketName, keepDescription: false,
  });
  const { next, failed } = replace('New description');
  assert.deepEqual(failed, []);
  assert.deepEqual([next.image, next.alt], [target, 'New description']);
  assert.deepEqual(next.people, [{ name: 'Ada' }, { name: 'Lin', photo: target }]);
  assert.deepEqual(next.coOrganizers, [{ name: 'Example Library', logo: target }]);
  assert.deepEqual(replace('x'.repeat(241)).failed.map(({ field }) => field), ['image']);
});
