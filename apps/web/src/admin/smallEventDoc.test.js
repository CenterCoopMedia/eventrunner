import { describe, expect, it } from 'vitest';
import {
  changedSmallEventFields, meetingLinkIn, mergeSmallEventRevisions, smallEventFields, smallEventForm, smallEventFormErrors, withEnd, withStart, withoutMeetingLink,
} from './smallEventDoc.js';

const at = (iso) => new Date(iso).toISOString();
const EVENT = {
  title: 'Clinic', startsAt: at('2027-01-14T19:00Z'), endsAt: at('2027-01-14T20:00Z'), timezone: 'America/New_York', format: 'online',
  people: [{ name: 'Ada', links: [{ label: 'Site', url: 'https://example.org/' }] }],
};

describe('small event form', () => {
  it('stores what it opened, with blanks as null', () => {
    const fields = smallEventFields(smallEventForm(EVENT));
    expect(fields).toMatchObject({ ...EVENT, people: [{ name: 'Ada', role: null, photo: null, links: EVENT.people[0].links }], subtitle: null, color: null });
    // The list's own control sets it, so an edit never clears it.
    expect('flagship' in fields).toBe(false);
    expect(smallEventForm(null, 'America/Denver').timezone).toBe('America/Denver');
  });

  it('names the field that stops a draft, and asks for more to publish', () => {
    expect([...smallEventFormErrors(smallEventForm(null), { slug: '' }).keys()]).toEqual(['title', 'slug']);
    expect(smallEventFormErrors(smallEventForm(null), { slug: '' }).get('slug')).toBe('Enter a page address.');
    const draft = { ...smallEventForm(null), title: 'Clinic' };
    expect(smallEventFormErrors(draft, { slug: 'clinic' }).size).toBe(0);
    expect([...smallEventFormErrors(draft, { slug: 'clinic', publish: true }).keys()]).toEqual(['startsAt', 'endsAt', 'timezone']);
    expect(smallEventFormErrors(draft, { slug: 'clinic', taken: () => true }).get('slug')).toBe('Another event already uses this address.');
    expect(smallEventFormErrors({ ...draft, people: [{ name: '', links: [] }] }).get('people[0].name')).toBe('Enter a name.');
  });

  it('keeps co-organizers, and stores an empty list as no value', () => {
    const coOrganizers = [{ name: 'Example Library', website: null, logo: null }];
    const form = smallEventForm({ ...EVENT, coOrganizers });
    expect(form.coOrganizers).toEqual([{ name: 'Example Library', website: '', logo: '' }]);
    expect(smallEventFields(form).coOrganizers).toEqual(coOrganizers);
    expect(smallEventFields({ ...form, coOrganizers: [] }).coOrganizers).toBeNull();
    // An event from before the field opens with no unsaved change.
    expect(smallEventFields(smallEventForm(EVENT)).coOrganizers).toBeNull();
    expect(smallEventFormErrors({ ...form, coOrganizers: [{ name: '', website: 'x', logo: '' }] }).get('coOrganizers[0].name')).toBe('Enter a name.');
  });

  it('compares lists by value, and keeps a picture with its description', () => {
    const form = smallEventForm(EVENT);
    expect(changedSmallEventFields(form, smallEventForm(EVENT)).size).toBe(0);
    expect([...changedSmallEventFields({ ...form, alt: 'A room' }, form)].sort()).toEqual(['alt', 'image']);
    expect([...changedSmallEventFields({ ...form, people: [] }, form)]).toEqual(['people']);
  });

  it('moves the end with the start', () => {
    expect(withStart({ startsAt: null, endsAt: null }, at('2027-01-14T19:00Z')).endsAt).toBe(at('2027-01-14T20:00Z'));
    expect(withStart({ ...EVENT, endsAt: at('2027-01-14T21:30Z') }, at('2027-02-01T19:00Z')).endsAt).toBe(at('2027-02-01T21:30Z'));
    expect(withStart(EVENT, null)).toMatchObject({ startsAt: null, endsAt: EVENT.endsAt });
  });

  it('keeps the length of the event while a start is typed digit by digit, or cleared and typed again', () => {
    const form = smallEventForm(EVENT);
    // What EventDateTimeField gives for the years 0002, 0020, 0202 and 2027.
    const typed = [null, null, '0202-01-21T18:56:02.000Z', at('2027-01-21T19:00Z')].reduce(withStart, form);
    expect(typed).toMatchObject({ startsAt: at('2027-01-21T19:00Z'), endsAt: at('2027-01-21T20:00Z') });
    expect(withStart(withStart(form, null), at('2027-01-07T19:00Z')).endsAt).toBe(at('2027-01-07T20:00Z'));
    // The old start typed back leaves nothing to save.
    expect(changedSmallEventFields(withStart(withStart(form, null), EVENT.startsAt), form).size).toBe(0);
    // An end chosen meanwhile stays.
    const chosen = withStart(withEnd(withStart(form, null), at('2027-02-02T22:00Z')), at('2027-02-02T19:00Z'));
    expect(chosen.endsAt).toBe(at('2027-02-02T22:00Z'));
  });
});

it('lists the events ahead, then undated ones, then past ones latest first', () => {
  const event = (id, day) => ({ id, startsAt: day && at(`${day}T10:00Z`), endsAt: day && at(`${day}T11:00Z`) });
  const rows = mergeSmallEventRevisions(
    [event('old', '2026-01-01'), event('late', '2027-09-01'), event('recent', '2026-12-01')],
    [event('idea', null), { ...event('late', '2027-03-01'), status: 'dirty' }, event('soon', '2027-04-01')],
    Date.parse('2027-01-01'),
  );
  expect(rows.map((row) => row.id)).toEqual(['late', 'soon', 'idea', 'recent', 'old']);
  expect(rows[0].state.id).toBe('dirty');
});

describe('small event Spanish text', () => {
  it('keeps the Spanish fields on the form and sends only those with words', () => {
    const form = smallEventForm({ title: 'Budget clinic', translations: { es: { title: 'Taller', subtitle: 'Trae una página.' } } });
    expect(form.translations).toEqual({ es: { title: 'Taller', subtitle: 'Trae una página.' } });
    const sent = smallEventFields({ ...form, translations: { es: { title: 'Taller', subtitle: '  ', eventType: '' } } });
    expect(sent.translations).toEqual({ es: { title: 'Taller' } });
    expect(smallEventFields(smallEventForm({ title: 'Budget clinic' })).translations).toEqual({ es: {} });
  });
});

describe('a meeting link in a public text', () => {
  it('is a link that anyone can join with, and not a registration page', () => {
    for (const [html, link] of [
      ['<p>Join at https://us02web.zoom.us/j/123?pwd=a&amp;b=c.</p>', 'https://us02web.zoom.us/j/123?pwd=a&b=c'],
      ['<p>Join at zoom.us/j/123</p>', 'https://zoom.us/j/123'],
      ['<p><a href="https://meet.google.com/abc-defg-hij">Join us</a></p>', 'https://meet.google.com/abc-defg-hij'],
      ['<p>https://teams.microsoft.com/l/meetup-join/19%3ameeting</p>', 'https://teams.microsoft.com/l/meetup-join/19%3ameeting'],
      ['<p>https://teams.live.com/meet/123</p>', 'https://teams.live.com/meet/123'],
      ['<p>https://zoom.us/webinar/register/123 or https://zoom.us/meeting/register/123</p>', null],
      ['<p>We meet on Zoom. See https://example.org/zoom</p>', null],
      ['<p>https://notzoom.us/j/123 https://example.org/zoom.us/j/123 https://zoom.us.example.org/j/123</p>', null],
      ['<p>HTTPS://ZOOM.US/J/123</p>', 'HTTPS://ZOOM.US/J/123'],
      ['<p>Link:https://zoom.us/j/9 (or https://zoom.us/j/8)</p>', 'https://zoom.us/j/9'],
      ['', null],
      [null, null],
    ]) expect(meetingLinkIn(html)).toBe(link);
  });

  it('ends where its paragraph ends', () => {
    const html = '<p>https://zoom.us/j/1</p><p>Bring a laptop.</p><ul><li>meet.google.com/abc</li><li>Paper</li></ul>';
    expect(meetingLinkIn(html)).toBe('https://zoom.us/j/1');
    const rest = withoutMeetingLink(html, 'https://zoom.us/j/1');
    expect(rest).toBe('<p>Bring a laptop.</p><ul><li>meet.google.com/abc</li><li>Paper</li></ul>');
    expect(withoutMeetingLink(rest, meetingLinkIn(rest))).toBe('<p>Bring a laptop.</p><ul><li>Paper</li></ul>');
  });

  it('goes, and the rest of the text stays', () => {
    expect(withoutMeetingLink('<p>Learn.</p><p>https://zoom.us/j/1</p>', 'https://zoom.us/j/1')).toBe('<p>Learn.</p>');
    expect(withoutMeetingLink('<p>One zoom.us/j/1 two https://zoom.us/j/2</p>', 'https://zoom.us/j/1')).toBe('<p>One  two https://zoom.us/j/2</p>');
    expect(withoutMeetingLink('<p>Bring a laptop. <a href="https://zoom.us/j/1">Join here</a></p>', 'https://zoom.us/j/1')).toBe('<p>Bring a laptop. Join here</p>');
    expect(withoutMeetingLink('<p><a href="https://zoom.us/j/1">https://zoom.us/j/1</a></p><p>See <a href="https://example.org/">us</a>.</p>', 'https://zoom.us/j/1')).toBe('<p>See <a href="https://example.org/">us</a>.</p>');
  });
});
