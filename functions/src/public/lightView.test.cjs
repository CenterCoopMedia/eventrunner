'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { gunzipSync, gzipSync } = require('node:zlib');
const { randomBytes } = require('node:crypto');

const { createLightViewHandler, internals: { MAX_COMPRESSED_BYTES, MAX_SESSIONS } } = require('./lightView.cjs');
const { makeFakeDb } = require('../cms/firestoreFake.cjs');
const { hosting } = require('../../../firebase.json');

const BASE = 'https://events.example.org/';
const NOW = Date.UTC(2026, 9, 15, 13, 5);

const session = (fields) => ({ visible: true, dayId: 'day-1', startTime: '09:00', endTime: '09:45', ...fields });
const page = (fields) => ({ visible: true, systemPage: false, sections: [], ...fields });
const block = (fields) => ({ visible: true, blockType: 'text', order: 0, ...fields });

function seed(overrides = {}) {
  return {
    'config/event': {
      name: 'Harborlight Media Summit',
      timezone: 'America/New_York',
      days: [
        { id: 'day-1', label: 'Day one', date: '2026-10-15', startTime: '09:00', endTime: '17:00' },
        { id: 'day-2', label: 'Day two', date: '2026-10-16', startTime: '09:00', endTime: '17:00' },
      ],
      tracks: [{ letter: 'A', name: 'Practice' }],
      venue: {
        name: 'Harbor Hall', addressLine1: '1 Quay Street', city: 'Harborlight', region: 'NJ', postalCode: '07000',
        places: [{ id: 'hall', name: 'Main hall', floor: 'Floor 1' }, { id: 'loft', name: 'Loft', floor: 'Floor 3' }],
        movements: [{ from: 'hall', to: 'loft', walkingMinutes: 4, accessibleRoute: 'Take the east lift.' }],
      },
      lightViewPageIds: ['safety'],
      legal: { reviewRequired: false, entity: 'CANARY-legal-entity' },
      staffNotes: 'CANARY-event-notes',
    },
    'config/features': { lightView: true, schedule: true, speakers: true },
    'config/providers': { key: 'CANARY-providers' },
    'config/bootstrap': { email: 'CANARY-bootstrap' },
    'cmsPages/schedule': page({ systemPage: true, label: 'Schedule', path: '/schedule' }),
    'cmsPages/speakers': page({ systemPage: true, label: 'Speakers', path: '/speakers' }),
    'cmsPages/safety': page({
      label: 'Safety', path: '/safety',
      sections: [{ id: 'safety_header', label: 'Page header' }, { id: 'exits', label: 'Exits' }, { id: 'off', label: 'CANARY-off-label', visible: false }],
    }),
    'cmsPages/hidden': page({ label: 'Hidden', path: '/hidden', visible: false }),
    'cmsSchedule/keynote': session({ title: 'Opening <keynote>', track: 'a', location: 'Main hall', speakerIds: ['ana', 'draft'] }),
    'cmsSchedule/clinic': session({ title: 'Records clinic', parentId: 'keynote', startTime: '09:15', endTime: '09:30' }),
    'cmsSchedule/late': session({ title: 'Late show', dayId: 'day-2', startTime: '23:30', endTime: '00:15' }),
    'cmsSchedule/hidden': session({ title: 'CANARY-hidden-session', visible: false }),
    'cmsSchedule/absent': session({ title: 'CANARY-absent-session', visible: undefined }),
    'cmsSchedule_drafts/draft': session({ title: 'CANARY-draft-session' }),
    'speakers/draft': { firstName: 'CANARY-unapproved', status: 'invited' },
    'speakers_public/ana': { displayName: 'Ana Ruiz', jobTitle: 'Editor', organization: 'Harbor News', bio: 'CANARY-bio' },
    'users/u1': { displayName: 'CANARY-attendee' },
    'cmsContent/lead': block({ section: 'safety_header', value: 'Stay safe.' }),
    'cmsContent/exit': block({ section: 'exits', value: 'Use the east doors.' }),
    'cmsContent/written': block({ section: 'exits', value: 'Written by staff.', publishedBy: 'CANARY-uid', publishedByUid: 'CANARY-uid', updatedBy: 'CANARY-editor' }),
    'cmsContent/hidden': block({ section: 'exits', value: 'CANARY-hidden-block', visible: false }),
    'cmsContent/off': block({ section: 'off', value: 'CANARY-off-block' }),
    'cmsContent/starter': block({ section: 'exits', value: '[Replace] CANARY-starter' }),
    ...overrides,
  };
}

/** The fake database, recording each collection or document a read names. */
function spiedDb(data) {
  const db = makeFakeDb(data);
  const reads = [];
  const collection = db.collection.bind(db);
  db.collection = (name) => {
    const real = collection(name);
    return { ...real, doc: (id) => { reads.push(`${name}/${id}`); return real.doc(id); },
      where: (...args) => { reads.push(`${name}?${args.join(' ')}`); return real.where(...args); },
      select: (...args) => { reads.push(name); return real.select(...args); } };
  };
  return { db, reads };
}

async function visit(db, { method = 'GET', url = '/low-bandwidth', headers = {}, base = BASE, log = { error() {} }, now = () => NOW } = {}) {
  const res = {
    statusCode: 200, headers: {},
    status(code) { this.statusCode = code; return this; },
    set(name, value) { this.headers[name.toLowerCase()] = value; return this; },
    send(body) { this.body = body; return this; },
    json(body) { this.body = body; return this; },
  };
  await createLightViewHandler({ db, getPublicBase: () => base, now, log })({ method, url, originalUrl: url, headers }, res);
  return res;
}
const htmlOf = async (data, options) => (await visit(makeFakeDb(data), options)).body;

test('the page has the schedule, location, speakers and chosen page, and asks for no file', async () => {
  const res = await visit(makeFakeDb(seed()));
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  for (const expected of [
    'Opening &lt;keynote&gt;</b><br>9:00 AM–9:45 AM EDT<br>Main hall, A · Practice<br>Speakers: Ana Ruiz<ul><li><b>Records clinic',
    '11:30 PM–12:15 AM EDT', 'Day two · Friday, October 16, 2026', 'America/New_York',
    'Harbor Hall', '1 Quay Street, Harborlight, NJ 07000', 'Loft, Floor 3',
    'Main hall to Loft: 4 min walk. Step-free route: Take the east lift.',
    'Editor, Harbor News', '<h3>Exits</h3><p>Use the east doors.</p>',
    'Read from the event site on October 15, 2026 at 9:05 AM EDT',
    `<link rel="canonical" href="${BASE}low-bandwidth">`,
  ]) assert.ok(res.body.includes(expected), expected);
  assert.doesNotMatch(res.body, /<(?:script|img|iframe|picture|video)\b|url\(|@import|rel="stylesheet"/i);
  assert.match(res.body, /Stay safe\./);
  assert.doesNotMatch(res.body, /Page header/, 'a heading the full page hides stays hidden');
  assert.doesNotMatch(res.body, /Newest change/, 'an unknown publish time is not stated');
});

test('two rooms with one name each give their floor once', async () => {
  const data = seed({ 'cmsSchedule/keynote': session({ title: 'Opening', location: '', placeId: 'loft' }) });
  data['config/event'].venue.places = [{ id: 'hall', name: 'Studio', floor: 'Floor 1' }, { id: 'loft', name: 'Studio', floor: 'Floor 3' }];
  const html = await htmlOf(data);
  assert.ok(html.includes('EDT<br>Studio, Floor 3<'), html);
  assert.doesNotMatch(html, /Floor 3, Floor 3/);
  data['cmsSchedule/keynote'].location = 'Room 101';
  data['config/event'].venue.places[1].floor = '1';
  assert.ok((await htmlOf(data)).includes('EDT<br>Room 101, 1<'));
});

test('what is on now and next shows while the event runs, with the home page switch on (issue 2379)', async () => {
  const data = (home, event = {}) => {
    const all = seed({
      'cmsPages/home': page({ systemPage: true, label: 'Home', path: '/', ...home }),
      'cmsSchedule/off': session({ title: 'Called off', cancelled: true }),
      'cmsSchedule/second': session({ title: 'Second session', startTime: '10:00', endTime: '10:45' }),
    });
    Object.assign(all['config/event'], { announcedAt: '2026-01-01T00:00' }, event);
    return all;
  };
  const part = async (...args) => /<section aria-labelledby="now">.*?<\/section>/s.exec(await htmlOf(data(...args)))?.[0] ?? '';
  const shown = await part({ showNow: true });
  assert.match(shown, /<h3>On now<\/h3><ul><li><b>Opening &lt;keynote&gt;<\/b><br>9:00 AM–9:45 AM EDT.*<h3>Next<\/h3><ul><li><b>Second session<\/b>/s);
  assert.doesNotMatch(shown, /Called off|Records clinic|Late show/);
  assert.equal(await part({}), '', 'the switch is off');
  assert.equal(await part({ showNow: true }, { archivedAt: '2026-10-01T00:00' }), '', 'the event is over');
});

test('a cancelled session stays on the page and says so in words', async () => {
  const html = await htmlOf(seed({ 'cmsSchedule/late': session({ title: 'Late show', dayId: 'day-2', startTime: '23:30', endTime: '00:15', cancelled: true }) }));
  assert.ok(html.includes('<b><s>Late show</s></b> <b>Cancelled</b><br>11:30 PM'), html);
  assert.equal(html.match(/<s>/g).length, 1);
});

test('the page and its unavailable form carry their own strict policy ahead of the style', async () => {
  // Hosting replaces the function's policy header with the one for the whole site.
  const failing = makeFakeDb(seed());
  failing.getAll = async () => { throw new Error('down'); };
  for (const [db, status] of [[makeFakeDb(seed()), 200], [failing, 503]]) {
    const res = await visit(db);
    assert.equal(res.statusCode, status);
    const policy = /^<!doctype html>\s*<html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(res.body)?.[1];
    assert.match(policy ?? '', /default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'/);
    assert.equal(res.headers['content-security-policy'], `${policy}; frame-ancestors 'none'`);
  }
});

test('only published content is read, and no private collection or config document is', async () => {
  const { db, reads } = spiedDb(seed());
  const res = await visit(db);
  assert.doesNotMatch(res.body, /CANARY/);
  assert.deepEqual([...new Set(reads)].sort(), [
    'cmsContent?visible == true', 'cmsPages?visible == true', 'cmsSchedule?visible == true',
    'config/event', 'config/features', 'config/launch', 'speakers_public',
  ]);
});

test('a preview parameter, a sign-in token and a cookie change nothing', async () => {
  const plain = await htmlOf(seed());
  assert.equal(await htmlOf(seed(), {
    url: '/low-bandwidth?preview=1', headers: { authorization: 'Bearer admin', cookie: '__session=admin' },
  }), plain);
});

test('the view is 404 with no content read while its switch is absent or off, or the site is not open', async () => {
  for (const overrides of [
    { 'config/features': { schedule: true } },
    { 'config/features': { lightView: false, schedule: true } },
    { 'config/launch': { comingSoon: true } },
  ]) {
    const { db, reads } = spiedDb(seed(overrides));
    const res = await visit(db);
    assert.equal(res.statusCode, 404);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.ok(reads.every((read) => read.startsWith('config/')), reads.join());
  }
});

test('the schedule, speakers and chosen pages each follow their own page and feature switches', async () => {
  const noSpeakers = await htmlOf(seed({ 'config/features': { lightView: true, schedule: true } }));
  assert.doesNotMatch(noSpeakers, /id="speakers"|\/speakers"/);
  const noSchedule = await htmlOf(seed({ 'cmsPages/schedule': page({ systemPage: true, visible: false }) }));
  assert.doesNotMatch(noSchedule, /Records clinic|\/schedule"/);
  const hiddenPage = await htmlOf(seed({ 'cmsPages/safety': page({ label: 'Safety', path: '/safety', visible: false }) }));
  assert.doesNotMatch(hiddenPage, /east doors|Safety/);
  const event = { ...seed()['config/event'], lightViewPageIds: null };
  assert.doesNotMatch(await htmlOf(seed({ 'config/event': event })), /east doors|Safety/);
});

test('each request reads again, so an edit and an unpublish show at once', async () => {
  const db = makeFakeDb(seed());
  assert.match((await visit(db)).body, /Records clinic/);
  await db.collection('cmsSchedule').doc('clinic').update({ title: 'Archive clinic', publishedAt: new Date(NOW) });
  const edited = (await visit(db)).body;
  assert.match(edited, /Archive clinic/);
  assert.match(edited, /Newest change shown here: October 15, 2026 at 9:05 AM EDT/);
  await db.collection('cmsSchedule').doc('clinic').update({ visible: false });
  assert.doesNotMatch((await visit(db)).body, /clinic/);
});

test('a failed read of any source gives the unavailable page and no event text', async () => {
  for (const name of ['config', 'cmsPages', 'cmsSchedule', 'speakers_public', 'cmsContent']) {
    const db = makeFakeDb(seed());
    const collection = db.collection.bind(db);
    db.collection = (asked) => { if (asked === name) throw new Error('down'); return collection(asked); };
    const res = await visit(db);
    assert.equal(res.statusCode, 503, name);
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.match(res.body, /unavailable/);
    assert.doesNotMatch(res.body, /Records clinic|east doors|Harbor Hall/);
  }
  assert.equal((await visit(makeFakeDb(seed()), { base: null })).statusCode, 503);
});

test('a skipped hour and an unknown zone give no time, and a clock change names both zones', async () => {
  const event = seed()['config/event'];
  const days = [{ id: 'day-1', label: 'Spring', date: '2027-03-14' }, { id: 'day-2', label: 'Fall', date: '2027-11-07' }];
  const html = await htmlOf(seed({
    'config/event': { ...event, days },
    'cmsSchedule/keynote': session({ title: 'Skipped', startTime: '02:30', endTime: '03:30' }),
    'cmsSchedule/late': session({ title: 'Across', dayId: 'day-2', startTime: '00:30', endTime: '02:30' }),
  }));
  assert.match(html, /Skipped<\/b><br>Time to be announced/);
  assert.match(html, /Across<\/b><br>12:30 AM EDT–2:30 AM EST/);
  const unknown = await htmlOf(seed({ 'config/event': { ...event, timezone: 'Mars/Base' } }));
  assert.match(unknown, /no valid time zone/);
  assert.match(unknown, /Records clinic<\/b><br>Time to be announced/);
  assert.doesNotMatch(unknown, /9:15 AM/);
});

test('a session stored with an older clock format keeps its time and its place in the day', async () => {
  const html = await htmlOf(seed({
    'cmsSchedule/old': session({ title: 'Old clock', startTime: '1:00 PM', endTime: '2 PM' }),
    'cmsSchedule/iso': session({ title: 'ISO clock', startTime: '2026-10-15T11:00', endTime: '2026-10-15T11:30:00' }),
    'cmsSchedule/odd': session({ title: 'Odd clock', startTime: 'after lunch' }),
  }));
  assert.match(html, /Opening[\s\S]*ISO clock<\/b><br>11:00 AM–11:30 AM EDT[\s\S]*Old clock<\/b><br>1:00 PM–2:00 PM EDT/);
  assert.match(html, /Odd clock<\/b><br>Time to be announced/);
});

test('stored markup and links cannot run code or lead to a page a reader cannot open', async () => {
  const link = (id, url) => ({ [`cmsContent/${id}`]: block({ blockType: 'cta', section: 'exits', label: id, url }) });
  const html = await htmlOf(seed({
    'cmsContent/rich': block({
      blockType: 'richtext', section: 'exits',
      value: '<h2 onclick="x()">Doors</h2><script>x()</script><img src="x"><a href="javascript:x()">bad</a> <a href="/admin">staff</a> <a href="tel:+15550100">call</a>',
    }),
    ...link('open', '/safety'), ...link('closed', '/hidden'), ...link('mine', '/schedule/mine'),
    ...link('people', '/attendees'), ...link('script', 'javascript:x()'), ...link('other', '//evil.example'),
    ...link('buy', '/tickets'), ...link('away', 'https://example.org/map'),
  }), { base: 'https://client.example.org/summit/' });
  assert.match(html, /<h4>Doors<\/h4><a>bad<\/a> <a>staff<\/a> <a href="tel:\+15550100">call<\/a>/);
  assert.match(html, /<a href="https:\/\/client\.example\.org\/summit\/safety">open<\/a>/);
  assert.match(html, /<a href="https:\/\/client\.example\.org\/summit\/tickets">buy<\/a>/);
  assert.match(html, /<a href="https:\/\/example\.org\/map">away<\/a>/);
  for (const label of ['closed', 'mine', 'people', 'script', 'other']) assert.match(html, new RegExp(`<p>${label}</p>`));
  assert.doesNotMatch(html, /javascript:|onclick|evil\.example|\/admin/);
});

test('Spanish follows ?lang=es only where the event offers it', async () => {
  const event = { ...seed()['config/event'], contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const data = seed({ 'config/event': event, 'cmsSchedule/clinic': session({ title: 'Clinic', translations: { es: { title: 'Clínica' } } }) });
  const spanish = await htmlOf(data, { url: '/low-bandwidth?lang=es' });
  assert.match(spanish, /<html lang="es">[\s\S]*Clínica[\s\S]*href="https:\/\/events\.example\.org\/schedule\?lang=es"/);
  assert.match(await htmlOf(seed(), { url: '/low-bandwidth?lang=es' }), /<html lang="en">/);
});

test('the Spanish page writes times as the full Spanish schedule does', async () => {
  const event = { ...seed()['config/event'], contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const data = seed({ 'config/event': event, 'cmsSchedule/open': session({ title: 'Open', startTime: '3:15 PM', endTime: null }) });
  const spanish = await htmlOf(data, { url: '/low-bandwidth?lang=es' });
  for (const expected of ['<br>9:00–9:45 EDT<br>', '<br>23:30–0:15 EDT', '<br>15:15 EDT', 'el 15 de octubre de 2026 a las 9:05 EDT.']) {
    assert.ok(spanish.includes(expected), expected);
  }
  assert.doesNotMatch(spanish, /\d (?:AM|PM)\b|GMT/);
  const changing = { ...event, days: [{ ...event.days[0], date: '2026-11-01' }] };
  assert.ok((await htmlOf(seed({ 'config/event': changing, 'cmsSchedule/keynote': session({ title: 'Night', startTime: '00:30', endTime: '03:00' }) }),
    { url: '/low-bandwidth?lang=es' })).includes('<br>0:30 EDT–3:00 EST'));
  assert.ok((await htmlOf(data)).includes('<br>3:15 PM EDT'), 'English keeps the 12-hour clock');
});

test('a session with an untranslated description stays in one language', async () => {
  const event = { ...seed()['config/event'], contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const clinic = (es) => seed({ 'config/event': event,
    'cmsSchedule/clinic': session({ title: 'Clinic', description: 'About records.', translations: { es } }) });
  const partial = await htmlOf(clinic({ title: 'Clínica' }), { url: '/low-bandwidth?lang=es' });
  assert.match(partial, /<b lang="en">Clinic<\/b>/);
  assert.doesNotMatch(partial, /Clínica|About records/);
  assert.match(await htmlOf(clinic({ title: 'Clínica', description: 'Sobre archivos.' }), { url: '/low-bandwidth?lang=es' }), /Clínica/);
});

test('a fact label that setup wrote is in Spanish on the Spanish page', async () => {
  const event = { ...seed()['config/event'], contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const data = seed({
    'config/event': event,
    'cmsPages/safety': page({ label: 'Safety', path: '/safety', sections: [{ id: 'info', label: 'Info' }] }),
    'cmsContent/where': block({ section: 'info', field: 'where', blockType: 'fact', label: 'Where', value: 'Pier 4' }),
  });
  assert.match(await htmlOf(data, { url: '/low-bandwidth?lang=es' }), /<b lang="es">Dónde:<\/b> Pier 4/);
  assert.match(await htmlOf(data), /<b>Where:<\/b> Pier 4/);
});

test('words with no translation are marked with the language they are in', async () => {
  const event = { ...seed()['config/event'], contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const data = seed({
    'config/event': event,
    'cmsPages/safety': page({ label: 'Safety & care', path: '/safety', sections: [
      { id: 'exits', label: 'Exits' }, { id: 'doors', label: 'Doors', translations: { es: { label: 'Puertas' } } },
    ] }),
    'cmsSchedule/clinic': session({ title: 'Clinic', translations: { es: { title: 'Clínica' } } }),
    'cmsSchedule/blank': session({ title: '' }),
    'cmsContent/item': block({ section: 'exits', blockType: 'list_item', order: 1, text: 'Bring a badge.' }),
    'cmsContent/map': block({ section: 'exits', blockType: 'image', order: 2, alt: 'Floor plan\nFloor 1' }),
    'cmsContent/door': block({ section: 'doors', value: 'East door.', translations: { es: { value: 'Puerta este.' } } }),
  });
  const spanish = await htmlOf(data, { url: '/low-bandwidth?lang=es' });
  const name = '<span lang="en">Safety &amp; care</span>';
  for (const expected of [
    '<b lang="en">Opening &lt;keynote&gt;</b>', '<b>Clínica</b>', '<b>Sesión sin título</b>',
    `<a href="#page-1">${name}</a>`, `<h2 id="page-1">${name}</h2>`, `${name} en el sitio completo</a>`,
    '<h3 lang="en">Exits</h3><div lang="en"><p>Use the east doors.</p></div>',
    '<li lang="en">Bring a badge.</li>', '<p>Imagen: <span lang="en">Floor plan<br>Floor 1</span></p>',
    '<h3>Puertas</h3><p>Puerta este.</p>',
  ]) assert.ok(spanish.includes(expected), expected);
  // Only the page itself and the link to the other language say what language they are in.
  assert.deepEqual((await htmlOf(data)).match(/ lang="[a-z]+"/g), [' lang="en"', ' lang="es"']);
});

test('an organizer link to the site keeps the chosen language, its query and its fragment', async () => {
  const event = { ...seed()['config/event'], contentLanguages: { default: 'en', available: ['en', 'es'] } };
  const cta = (id, url) => ({ [`cmsContent/${id}`]: block({ blockType: 'cta', section: 'exits', label: id, url }) });
  const data = seed({ 'config/event': event, ...cta('inside', '/safety?from=light#exits'), ...cta('outside', 'https://example.org/map') });
  const spanish = await htmlOf(data, { url: '/low-bandwidth?lang=es' });
  assert.ok(spanish.includes('href="https://events.example.org/safety?from=light&amp;lang=es#exits">inside'));
  assert.ok(spanish.includes('href="https://example.org/map">outside'));
  assert.ok((await htmlOf(data)).includes('href="https://events.example.org/safety?from=light#exits">inside'));
});

test('a seeded statistic of 0 is hidden until an organizer publishes it', async () => {
  const stat = (fields) => seed({ 'cmsContent/stat': block({
    section: 'exits', blockType: 'stat', value: '0', label: 'Injuries', seeded: true, publishedBy: 'init-event-script', ...fields,
  }) });
  assert.doesNotMatch(await htmlOf(stat()), /Injuries/);
  assert.match(await htmlOf(stat({ publishedBy: 'editor' })), /Injuries/);
});

test('an unreviewed legal page says so until the review is recorded', async () => {
  const legal = (reviewRequired) => seed({
    'config/event': { ...seed()['config/event'], lightViewPageIds: ['privacy', 'safety'], legal: { reviewRequired } },
    'cmsPages/privacy': page({ label: 'Privacy', path: '/privacy', sections: [{ id: 'policy', label: 'Policy' }] }),
    'cmsContent/policy': block({ section: 'policy', value: 'We keep little.' }),
  });
  const pending = await htmlOf(legal(true));
  assert.equal(pending.split('This page is an unreviewed template').length, 2, 'only the legal page has the notice');
  assert.match(pending, /unreviewed template[\s\S]*We keep little\./);
  assert.doesNotMatch(await htmlOf(legal(false)), /unreviewed template/);
});

test('GET and HEAD answer, other methods are refused, and gzip is sent only when asked for', async () => {
  const db = makeFakeDb(seed());
  assert.equal((await visit(db, { method: 'HEAD' })).statusCode, 200);
  const post = await visit(db, { method: 'POST' });
  assert.equal(post.statusCode, 405);
  const plain = await visit(db);
  assert.equal(plain.headers['content-encoding'], undefined);
  const zipped = await visit(db, { headers: { 'accept-encoding': 'br, gzip;q=0.8' } });
  assert.equal(zipped.headers['content-encoding'], 'gzip');
  assert.equal(gunzipSync(zipped.body).toString(), plain.body);
  for (const value of ['identity', 'gzip;q=0', 'br']) {
    assert.equal((await visit(db, { headers: { 'accept-encoding': value } })).headers['content-encoding'], undefined, value);
  }
});

// Random text barely compresses, so each fixture passes the limit with few documents.
const noise = (bytes) => randomBytes(bytes).toString('base64');

test('a large event drops the speaker list, then the page text, then is unavailable', async () => {
  const speakers = { 'speakers_public/long': { displayName: 'Long Name', jobTitle: noise(60000) } };
  const withoutSpeakers = await htmlOf(seed(speakers));
  assert.match(withoutSpeakers, /Records clinic[\s\S]*Speakers on the full site[\s\S]*east doors/);
  const pageText = { 'cmsContent/long': block({ section: 'exits', value: noise(60000) }) };
  const withoutPages = await htmlOf(seed({ ...speakers, ...pageText }));
  assert.match(withoutPages, /Records clinic[\s\S]*Safety on the full site/);
  assert.doesNotMatch(withoutPages, /east doors/);
  for (const html of [withoutSpeakers, withoutPages]) assert.ok(gzipSync(html).length <= MAX_COMPRESSED_BYTES);
  assert.equal((await visit(makeFakeDb(seed({ 'cmsSchedule/long': session({ title: noise(60000) }) })))).statusCode, 503);
  const many = Object.fromEntries(Array.from({ length: MAX_SESSIONS + 1 }, (_, i) => [`cmsSchedule/s${i}`, session({ title: 'x' })]));
  assert.equal((await visit(makeFakeDb(seed(many)))).statusCode, 503);
});

test('Hosting sends the exact path to this function before the catch-all', () => {
  const at = (source) => hosting.rewrites.findIndex((rewrite) => rewrite.source === source);
  assert.equal(hosting.rewrites[at('/low-bandwidth')].function.functionId, 'lightView');
  assert.ok(at('/low-bandwidth') < at('**'));
});
