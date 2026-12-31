// The home page's opening section: the page's own heading, the tagline
// guard, and the one optional lead image.
//
// The tagline case is a regression test. Home.jsx rendered
// eventConfig.tagline directly as JSX children, so a non-string live value
// (validation for tagline was missing at the write boundary) would make
// React throw and blank the whole homepage. The render must guard the type
// defensively, independent of the write-boundary fix in
// packages/shared/src/config/schema.cjs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render as testingRender, screen, waitFor, within } from '@testing-library/react';

import { MemoryRouter } from 'react-router';
const render = (ui) => testingRender(<MemoryRouter>{ui}</MemoryRouter>);

let eventConfig;
let heroBlocks;
let theme;
// The key facts group (M7 issue 9) reads its own section's blocks and the
// page document's label for it, so the mock answers per section rather than
// handing every section the hero's blocks. Both default to empty, so every
// test above renders exactly the page it rendered before the group existed.
let infoBlocks;
let pageDoc;
// The sponsor strip (M7 issue 10) is a section of this page drawn through
// the page's own ordered section flow, so it reads the feature flags, the
// page document's section list, and the published organizations. Each
// defaults to the state that draws no strip.
let features;
let organizationsData;
let sectionBlocks;
let receiveUpdates;
const { unsubscribeUpdates, subscribeContentCollection } = vi.hoisted(() => ({
  unsubscribeUpdates: vi.fn(),
  subscribeContentCollection: vi.fn(),
}));
subscribeContentCollection.mockImplementation((_name, _source, onNext) => {
  receiveUpdates = onNext;
  return unsubscribeUpdates;
});
vi.mock('../lib/contentSource.js', () => ({ streamAnswers: () => false, subscribeContentCollection }));
// The History section (issue #194) reads the past editions as
// ContentContext serves them: prepared, oldest first.
let timeline;
// The live call for sessions. Null means the document never arrived.
let pitchCall;
vi.mock('../lib/pitchSource.js', () => ({
  subscribePitchCall: (onNext) => { if (pitchCall) onNext(pitchCall); return () => {}; },
}));
const loadSpeakerSnapshot = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../lib/speakerSnapshot.js', () => ({ loadSpeakerSnapshot }));
vi.mock('../components/OnNow.jsx', () => ({ default: () => <p>What is on now</p> }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig, theme, features }),
}));
let scheduleData;
let speakers;
let speakersPending;
let publicPages;
vi.mock('../contexts/ContentContext.jsx', () => ({
  useContent: () => ({
    scheduleData,
    speakers,
    isPending: (name) => name === 'speakers_public' && speakersPending,
    getPublicPage: (id) => (publicPages.includes(id) ? { id } : null),
    organizationsData,
    timeline,
    getPage: () => pageDoc,
    pageHasTimelineBlock: () => false,
    getSectionBlocks: (section) => {
      if (section === 'hero') return heroBlocks;
      if (section === 'info') return infoBlocks;
      return sectionBlocks[section] ?? [];
    },
    getBlock: (section, field) => {
      if (section !== 'hero') return null;
      return heroBlocks.find((block) => block.field === field)
        ?? (field === 'title' ? { value: 'Fallback title' } : null);
    },
  }),
}));

import Home from './Home.jsx';
import AuthContext from '../contexts/AuthContext.jsx';
import { stubManifests } from '../test/imageSizeManifests.js';

describe('Latest updates on Home', () => {
  beforeEach(() => {
    eventConfig = { name: 'Demo Event', days: [] };
    pageDoc = { id: 'home', sections: [{ id: 'news', label: 'News' }] };
    sectionBlocks = { news: [{ blockType: 'latest_updates', label: 'From the organizers' }] };
    features = { updates: true };
    subscribeContentCollection.mockClear();
    unsubscribeUpdates.mockClear();
  });

  it('waits for published posts and lists the three newest even when an older post is pinned', async () => {
    const view = render(<Home />);
    await waitFor(() => expect(subscribeContentCollection).toHaveBeenCalledWith(
      'cmsUpdates', 'published', expect.any(Function), undefined, expect.any(Function), expect.any(Function),
    ));
    expect(screen.queryByRole('heading', { name: 'News' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'All updates' })).toBeNull();

    act(() => receiveUpdates([{ id: 'hidden', title: 'Hidden post', visible: false }]));
    expect(screen.queryByRole('link', { name: 'All updates' })).toBeNull();

    act(() => receiveUpdates([
      { id: 'a', title: 'Old pinned', visible: true, pinned: true, publishAt: '2026-01-01' },
      { id: 'b', title: 'Third', visible: true, publishAt: '2026-02-01' },
      { id: 'c', title: 'Second', visible: true, publishAt: '2026-03-01' },
      { id: 'd', title: 'Newest', visible: true, publishAt: '2026-04-01' },
      { id: 'e', title: 'Hidden post', visible: false, publishAt: '2026-05-01' },
    ]));
    expect(await screen.findByRole('heading', { name: 'From the organizers' })).toBeVisible();
    const news = within(screen.getByRole('region', { name: 'News' }));
    const links = within(news.getByRole('list')).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Newest', 'Second', 'Third']);
    expect(links[0]).toHaveAttribute('href', '/updates/d');
    expect(news.getByRole('link', { name: 'All updates' })).toHaveAttribute('href', '/updates');

    sectionBlocks.news = [{ blockType: 'latest_updates', count: 1 }];
    view.rerender(<MemoryRouter><Home /></MemoryRouter>);
    expect(within(news.getByRole('list')).getAllByRole('link')).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: 'From the organizers' })).toBeNull();

    features.updates = false;
    view.rerender(<MemoryRouter><Home /></MemoryRouter>);
    expect(screen.queryByRole('heading', { name: 'News' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'All updates' })).toBeNull();
    expect(unsubscribeUpdates).toHaveBeenCalledOnce();
  });
});
import { SEED_WHEN_PLACEHOLDER, publicContentDoc } from 'shared/seed';
import { makeFakeDb } from '../../../../functions/src/cms/firestoreFake.cjs';
import { createCmsUpdateContentHandler } from '../../../../functions/src/cms/content.cjs';
import * as store from '../../../../functions/src/cms/store.cjs';
import { seedCollection } from '../../../../scripts/lib/write.cjs';

/**
 * The home page's When fact as the public site receives it: seeded by init,
 * then, if asked, edited through the REAL admin write path and published by
 * an operator, and finally shaped by the same rule every public boundary
 * applies (shared/seed publicContentDoc). A hand-written `seeded: false` is
 * a state the CMS never wrote (adversarial review, 2026-09-24).
 */
async function whenFactFromTheCms({ editedTo } = {}) {
  const ADMIN = { uid: 'admin1', email: 'admin@example.org', email_verified: true };
  const db = makeFakeDb({ 'config/bootstrap': { adminEmails: [ADMIN.email] } });
  const now = () => 1_750_000_000_000;
  await seedCollection({
    db, store, collection: 'cmsContent', now,
    docs: [{
      id: 'info__when', section: 'info', field: 'when', blockType: 'fact', label: 'When',
      value: 'October 14–16, 2026', visible: true, order: 0, seeded: true, seededAt: 'T0',
    }],
  });
  if (editedTo) {
    const res = { statusCode: null, body: null, set() { return this; }, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
    await createCmsUpdateContentHandler({
      db, now, log: { warn() {}, error() {} },
      auth: { async verifyIdToken() { return ADMIN; } },
      getConfig: async () => ({ bootstrap: { adminEmails: [ADMIN.email] } }),
    })({ method: 'POST', headers: { authorization: 'Bearer t' }, body: { section: 'info', field: 'when', fields: { value: editedTo } } }, res);
    if (res.statusCode !== 200) throw new Error(`edit failed: ${JSON.stringify(res.body)}`);
    await store.publishDocs({ db, collection: 'cmsContent', docIds: ['info__when'], actor: ADMIN, now });
  }
  return { id: 'info__when', ...publicContentDoc(db.read('cmsContent', 'info__when')) };
}

const LEAD = {
  section: 'hero',
  field: 'lead',
  blockType: 'image',
  url: 'https://example.org/lead.jpg',
  alt: 'The main hall before doors open',
};

beforeEach(() => {
  heroBlocks = [];
  theme = undefined;
  infoBlocks = [];
  pageDoc = null;
  features = {};
  organizationsData = [];
  sectionBlocks = {};
  timeline = [];
  pitchCall = null;
});

describe('Home', () => {
  it('owns the page heading, and puts nothing above it', () => {
    // The shell's header carries the running site identity, so this page's
    // stored hero title is its own <h1> (design brief §2.1, §2.4).
    eventConfig = { name: 'Demo Event', tagline: 'A gathering', days: [] };
    render(<Home />);
    const heading = screen.getByRole('heading', { level: 1, name: 'Fallback title' });
    expect(heading.parentElement.firstElementChild).toBe(heading);
  });

  it('renders the tagline when it is a string', () => {
    eventConfig = { name: 'Demo Event', tagline: 'A gathering for demo people', days: [] };
    render(<Home />);
    expect(screen.getByText('A gathering for demo people')).toBeInTheDocument();
  });

  it('renders nothing for the tagline (instead of throwing) when it is not a string', () => {
    eventConfig = { name: 'Demo Event', tagline: { unexpected: 'object' }, days: [] };
    expect(() => render(<Home />)).not.toThrow();
    expect(screen.queryByText('[object Object]')).toBeNull();
  });

  it('renders nothing for the tagline when it is absent', () => {
    eventConfig = { name: 'Demo Event', days: [] };
    expect(() => render(<Home />)).not.toThrow();
  });

  it('keeps the page heading visible under the compact masthead', () => {
    // The running masthead is compact site identity. Home still owns the
    // visible page heading, including when it is the event name.
    eventConfig = { name: 'Fallback title', days: [] };
    theme = { header: 'masthead' };
    render(<Home />);
    const heading = screen.getByRole('heading', { level: 1, name: 'Fallback title' });
    expect(heading).toHaveClass('event-hero__title');
    expect(heading).not.toHaveClass('sr-only');
  });

  it('prints the page headline under a masthead when it is not the event name', () => {
    eventConfig = { name: 'Demo Event', days: [] };
    theme = { header: 'masthead' };
    render(<Home />);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Fallback title' }).className,
    ).not.toContain('sr-only');
  });

  it('prints the page headline under every other header', () => {
    eventConfig = { name: 'Fallback title', days: [] };
    for (const header of ['standard', 'compact', 'minimal']) {
      theme = { header };
      const { unmount } = render(<Home />);
      expect(
        screen.getByRole('heading', { level: 1, name: 'Fallback title' }).className,
      ).not.toContain('sr-only');
      unmount();
    }
  });
});

describe('Home pitch action', () => {
  beforeEach(() => {
    eventConfig = { name: 'Demo Event', days: [] };
  });
  afterEach(() => { vi.useRealTimers(); });

  it('links to the pitch page while the call for sessions is open', () => {
    pitchCall = { enabled: true, closesAt: '2999-01-31T23:59:59-05:00', externalFormUrl: null };
    render(<Home />);
    expect(screen.getByRole('link', { name: 'Pitch a session' })).toHaveAttribute('href', '/pitch');
  });

  it.each([['2020-03-02', 'has ended'], [new Date().toISOString().slice(0, 10), 'is running']])('leaves once the event %s %s', (date) => {
    eventConfig = { name: 'Demo Event', timezone: 'UTC', announcedAt: '2020-01-01T09:00', days: [{ id: 'd1', label: 'Day 1', date, startTime: '00:00', endTime: '23:59' }] };
    pitchCall = { enabled: true, closesAt: null, externalFormUrl: null };
    render(<Home />);
    expect(screen.queryByRole('link', { name: 'Pitch a session' })).toBeNull();
  });

  it('links to the same page when the call uses an external form', () => {
    pitchCall = { enabled: true, closesAt: '2999-01-31T23:59:59Z', externalFormUrl: 'https://airtable.com/shrExample' };
    render(<Home />);
    expect(screen.getByRole('link', { name: 'Pitch a session' })).toHaveAttribute('href', '/pitch');
  });

  it('shows no pitch action when the call is missing, disabled, malformed, or past its deadline', () => {
    for (const value of [
      null,
      { enabled: false, closesAt: '2999-01-31T23:59:59Z' },
      { enabled: true, closesAt: 'next week' },
      { enabled: true, closesAt: '2000-01-01T00:00:00Z' },
    ]) {
      pitchCall = value;
      render(<Home />);
      expect(screen.queryByRole('link', { name: 'Pitch a session' })).toBeNull();
      cleanup();
    }
  });

  it('links to the pitch page while a call with no deadline is open', () => {
    pitchCall = { enabled: true, closesAt: null, externalFormUrl: null };
    render(<Home />);
    expect(screen.getByRole('link', { name: 'Pitch a session' })).toHaveAttribute('href', '/pitch');
  });

  it('removes the pitch action at the deadline without a reload', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-31T23:59:00Z') });
    pitchCall = { enabled: true, closesAt: '2027-01-31T23:59:30Z' };
    render(<Home />);
    expect(screen.getByRole('link', { name: 'Pitch a session' })).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(31_000); });
    expect(screen.queryByRole('link', { name: 'Pitch a session' })).toBeNull();
  });
});

describe('Home lead image', () => {
  beforeEach(() => {
    eventConfig = { name: 'Demo Event', days: [] };
  });

  it('opens with no image at all when the section stores none', () => {
    const { container } = render(<Home />);
    expect(container.querySelector('img')).toBeNull();
  });

  it('preserves the CMS copy and action over a safe, labelled image', () => {
    heroBlocks = [
      { section: 'hero', field: 'title', blockType: 'text', value: 'Opening headline' },
      { section: 'hero', field: 'subtitle', blockType: 'text', value: 'Opening subtitle' },
      { ...LEAD, focalX: 25, focalY: 70, caption: 'The room before opening.' },
      { section: 'hero', field: 'programme', blockType: 'cta', label: 'See the programme', url: 'https://example.org/programme' },
    ];
    const { container } = render(<Home />);
    expect(screen.getByRole('heading', { level: 1, name: 'Opening headline' })).toBeVisible();
    expect(screen.getByText('Opening subtitle')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See the programme' })).toHaveAttribute('href', 'https://example.org/programme');
    const image = screen.getByRole('img', { name: 'The main hall before doors open' });
    expect(image).toHaveAttribute('src', 'https://example.org/lead.jpg');
    expect(image).toHaveStyle({ objectPosition: '25% 70%' });
    expect(screen.getByText('The room before opening.')).toHaveClass('event-hero__caption');
    expect(container.querySelector('.event-hero__veil')).not.toBeNull();
  });

  it('draws every hero text block, the subtitle first, then the rest in order', () => {
    heroBlocks = [
      { section: 'hero', field: 'title', blockType: 'text', value: 'Opening headline' },
      { section: 'hero', field: 'note', blockType: 'text', value: 'Doors open at nine.' },
      { section: 'hero', field: 'subtitle', blockType: 'text', value: 'Opening subtitle' },
      { section: 'hero', field: 'blank', blockType: 'text', value: '  ' },
    ];
    const { container } = render(<Home />);
    const lines = [...container.querySelectorAll('.event-hero p.text-body')].map((node) => node.textContent);
    expect(lines).toEqual(['Opening subtitle', 'Doors open at nine.']);
  });

  it('takes one lead image, not a gallery', () => {
    heroBlocks = [LEAD, { ...LEAD, field: 'second', url: 'https://example.org/other.jpg' }];
    const { container } = render(<Home />);
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://example.org/lead.jpg');
  });

  it('skips a stored image unless its URL is safe and its alt text is present', () => {
    heroBlocks = [{ ...LEAD, alt: '' }];
    const missingAlt = render(<Home />);
    expect(missingAlt.container.querySelector('img')).toBeNull();
    missingAlt.unmount();

    heroBlocks = [{ ...LEAD, url: 'javascript:alert(1)' }];
    const unsafeUrl = render(<Home />);
    expect(unsafeUrl.container.querySelector('img')).toBeNull();
  });
});

// The lifecycle-aware countdown (M7 issue 7) lives inside the same lead
// section as the heading and tagline above — this proves it actually
// renders there, rather than only unit-testing EventCountdown in isolation.
//
// This describe block's own render schedules a real setInterval whenever it
// escapes the fake clock still mounted, so its afterEach unmounts (via
// cleanup()) BEFORE switching timers back: afterEach hooks run in reverse
// registration order, so a bare `vi.useRealTimers()` here would run before
// the global test setup's own cleanup() call, restoring native timers while
// this block's render was still mounted and its interval still pending.
describe('Home lead countdown', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'));
    eventConfig = {
      name: 'Demo Event',
      timezone: 'UTC',
      announcedAt: '2026-01-01T00:00',
      days: [{ id: 'day-1', date: '2026-10-14', startTime: '09:00', endTime: '17:00' }],
    };
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('renders the countdown in the lead, ahead of a future event', () => {
    render(<Home />);
    expect(screen.getByText('Countdown')).toBeInTheDocument();
  });

  it('clears its countdown and registration intervals on unmount', () => {
    const startSpy = vi.spyOn(globalThis, 'setInterval');
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    const { unmount } = render(<Home />);
    expect(screen.getByText('Countdown')).toBeInTheDocument();
    expect(startSpy).toHaveBeenCalledWith(expect.any(Function), 1000);
    expect(clearSpy).not.toHaveBeenCalled();
    unmount();
    expect(clearSpy.mock.calls.map(([id]) => id)).toEqual(
      expect.arrayContaining(startSpy.mock.results.map(({ value }) => value)),
    );
    startSpy.mockRestore();
    clearSpy.mockRestore();
  });
});

// The first screen during and after the event (#1731). Each state follows the
// event's own dates and changes nothing until an organizer fills in a field.
describe('Home before, during and after the event', () => {
  const at = (iso, homePage, extra = {}) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(iso));
    eventConfig = {
      name: 'Demo Event',
      timezone: 'UTC',
      announcedAt: '2026-01-01T00:00',
      days: [{ id: 'day-1', date: '2026-10-14', startTime: '09:00', endTime: '17:00' }],
      registration: { externalUrl: 'https://tickets.example.org/' },
      homePage,
      ...extra,
    };
    heroBlocks = [];
    pageDoc = null;
    return render(<Home />);
  };
  const ALL = { liveUrl: 'https://video.example.org/live', recapUrl: '/recap', nextDates: 'October 13–15, 2027' };
  const BEFORE = '2026-10-01T12:00:00Z';
  const DURING = '2026-10-14T12:00:00Z';
  const AFTER = '2026-10-15T12:00:00Z';

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('adds nothing before the event', () => {
    at(BEFORE, ALL);
    expect(screen.queryByText('Happening now')).toBeNull();
    expect(screen.queryByText(/Thank you/)).toBeNull();
    expect(screen.queryByRole('link', { name: /Watch live|See the recap/ })).toBeNull();
  });

  it.each([[DURING, {}], [DURING, { recapUrl: '/recap' }], [AFTER, undefined], [AFTER, { liveUrl: ALL.liveUrl }]])(
    'adds nothing at %s for %o', (iso, homePage) => {
      at(iso, homePage);
      expect(screen.queryByText('Happening now')).toBeNull();
      expect(screen.queryByText(/Thank you/)).toBeNull();
      expect(screen.queryByRole('link', { name: /Watch live|See the recap/ })).toBeNull();
    });

  it('says Happening now with the live link during the event, then moves on by itself', () => {
    at(DURING, ALL);
    expect(screen.getByText('Happening now')).toBeVisible();
    expect(screen.getByRole('link', { name: /^Watch live/ })).toHaveAttribute('href', ALL.liveUrl);
    act(() => { vi.advanceTimersByTime(6 * 3_600_000); });
    expect(screen.queryByText('Happening now')).toBeNull();
    expect(screen.getByText('Thank you for joining us. Next event: October 13–15, 2027')).toBeVisible();
    expect(screen.getByRole('link', { name: 'See the recap' })).toHaveAttribute('href', '/recap');
    expect(screen.queryByRole('link', { name: /^Register/ })).toBeNull();
  });

  it('uses the organizer’s button text and keeps its state on an archived site', () => {
    at(AFTER, { recapUrl: '/recap', recapLabel: 'Watch the recordings' }, { archivedAt: '2026-10-15T00:00' });
    expect(screen.getByText('Thank you for joining us.')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Watch the recordings' })).toBeVisible();
  });
});

// The key facts group (M7 issue 9). The arrangement's own rules live with
// it (components/InfoCards.test.jsx). What the page owns is whether to open
// the section at all, and the case that matters is a section holding only
// something the arrangement cannot draw: the heading must not be written
// over nothing.
describe('Home key facts', () => {
  const stat = {
    section: 'info',
    field: 'when',
    blockType: 'stat',
    value: '3 days',
    label: 'When',
    takeaway: 'The event runs from Wednesday to Friday',
    description: 'The three days on the programme.',
    source: 'The programme, read today.',
    alt: 'The event runs for three days.',
  };

  beforeEach(() => {
    eventConfig = { name: 'Demo Event', days: [] };
    pageDoc = {
      id: 'home',
      path: '/',
      label: 'Home',
      sections: [{ id: 'info', label: 'Key facts' }],
    };
  });

  it('opens the section under the page document’s own label for it', () => {
    infoBlocks = [stat, { section: 'info', field: 'venue', blockType: 'list_item', text: 'Venue: The hall' }];
    render(<Home />);
    expect(screen.getByRole('heading', { level: 2, name: 'Key facts' })).toBeInTheDocument();
    expect(screen.getByText('The event runs from Wednesday to Friday')).toBeInTheDocument();
    expect(screen.getByText('Venue: The hall')).toBeInTheDocument();
  });

  it('uses the live Dates list without repeating a seeded When fact', async () => {
    eventConfig = {
      name: 'Demo Event',
      timezone: 'UTC',
      days: [
        { id: 'day-1', label: 'Day one', date: '2026-10-21', startTime: '09:00', endTime: '17:00' },
        { id: 'day-2', label: 'Day two', date: '2026-10-22', startTime: '09:00', endTime: '17:00' },
      ],
    };
    infoBlocks = [await whenFactFromTheCms()];
    const { container } = render(<Home />);
    expect(screen.getByRole('heading', { level: 2, name: 'Dates' })).toBeInTheDocument();
    expect(container.querySelector('time[datetime="2026-10-21"]')).not.toBeNull();
    expect(container.querySelector('time[datetime="2026-10-22"]')).not.toBeNull();
    expect(screen.queryByText('When', { selector: 'dt' })).toBeNull();
    expect(screen.queryByText('October 14–16, 2026')).toBeNull();
  });

  it('keeps a line written under the hidden seeded When fact off the card above it (issue 1577)', async () => {
    eventConfig = {
      name: 'Demo Event',
      timezone: 'UTC',
      days: [{ id: 'day-1', label: 'Day one', date: '2026-10-21', startTime: '09:00', endTime: '17:00' }],
    };
    infoBlocks = [
      { section: 'info', field: 'venue', blockType: 'fact', label: 'Where', value: 'The hall' },
      await whenFactFromTheCms(),
      { section: 'info', field: 'doors', blockType: 'list_item', text: 'Doors open at 8' },
    ];
    render(<Home />);
    const venueCard = screen.getByText('The hall').closest('dl').parentElement;
    const lineCard = screen.getByText('Doors open at 8').closest('ul').parentElement;
    expect(lineCard).not.toBe(venueCard);
    expect(venueCard.parentElement.children).toHaveLength(2);
  });

  it('drops the seeded dates when the event settings list no day, as the seed would (connector review of PR 270)', async () => {
    // A valid empty day list means the dates are not set. The seed would
    // write its own placeholder in that case, and a placeholder is starter
    // text, which the public page never draws: the card goes, and the range
    // init copied in never shows either.
    eventConfig = { name: 'Demo Event', timezone: 'UTC', days: [] };
    infoBlocks = [await whenFactFromTheCms()];
    render(<Home />);
    expect(screen.queryByText(SEED_WHEN_PLACEHOLDER)).toBeNull();
    expect(screen.queryByText('October 14–16, 2026')).toBeNull();
  });

  it('shows a When fact the operator edited and published as the operator wrote it', async () => {
    // The edit goes through the real admin write path and the real publish,
    // so this holds for what the CMS writes and not for a state a test
    // invented.
    eventConfig = {
      name: 'Demo Event',
      timezone: 'UTC',
      days: [{ id: 'day-1', label: 'Day one', date: '2026-10-21', startTime: '09:00', endTime: '17:00' }],
    };
    infoBlocks = [await whenFactFromTheCms({ editedTo: 'The third week of October' })];
    render(<Home />);
    expect(screen.getByText('The third week of October').tagName).toBe('DD');
    expect(screen.queryByText('October 21, 2026', { selector: 'dd' })).toBeNull();
  });

  it('shows an edited When fact as written on a site from before the CMS cleared the flag', () => {
    // Such a site holds the operator's fact with `seeded: true` still on it
    // and the operator's uid as its publisher; the public boundary judges by
    // the publisher (shared/seed), so the page receives no flag.
    eventConfig = {
      name: 'Demo Event',
      timezone: 'UTC',
      days: [{ id: 'day-1', label: 'Day one', date: '2026-10-21', startTime: '09:00', endTime: '17:00' }],
    };
    const stale = {
      id: 'info__when', section: 'info', field: 'when', blockType: 'fact', label: 'When',
      value: 'The third week of October', visible: true, order: 0, seeded: true, revision: 3, publishedBy: 'admin1',
    };
    infoBlocks = [publicContentDoc(stale)];
    render(<Home />);
    expect(screen.getByText('The third week of October').tagName).toBe('DD');
  });

  it('writes no heading over a section it cannot draw', () => {
    // Every block is a type this arrangement does not render, so there is
    // no group under the heading and therefore no heading.
    infoBlocks = [{ section: 'info', field: 'note', blockType: 'richtext', value: '<p>Not here.</p>' }];
    render(<Home />);
    expect(screen.queryByRole('heading', { name: 'Key facts' })).toBeNull();
  });

  it('writes no heading over a section whose lines are all blank', () => {
    // A line's text is not checked when content is written, so a published
    // line can be empty. It draws nothing, so it must not open the section.
    infoBlocks = [
      { section: 'info', field: 'venue', blockType: 'list_item', text: '' },
      { section: 'info', field: 'note', blockType: 'list_item', text: '  ' },
    ];
    render(<Home />);
    expect(screen.queryByRole('heading', { name: 'Key facts' })).toBeNull();
    expect(document.querySelector('section[aria-labelledby="section-info"]')).toBeNull();
  });

  it('writes no heading for an empty section', () => {
    render(<Home />);
    expect(screen.queryByRole('heading', { name: 'Key facts' })).toBeNull();
  });

  // The group is a section of this page like any other, drawn through the
  // page's own ordered section flow (M7 issue 10 gave the shell the hook
  // for it). Rendering it at a fixed point in the core made the admin's
  // reorder control look like it worked on this section and do nothing.
  it('moves when an operator reorders the section', () => {
    infoBlocks = [stat];
    const other = { id: 'details', label: 'Details' };
    sectionBlocks = {
      details: [{ section: 'details', field: 'body', blockType: 'text', value: 'Details body' }],
    };
    const headings = (container) =>
      [...container.querySelectorAll('h2')].map((el) => el.textContent.trim());

    pageDoc = { ...pageDoc, sections: [other, { id: 'info', label: 'Key facts' }] };
    const before = render(<Home />);
    expect(headings(before.container)).toEqual(['Details', 'Key facts']);
    before.unmount();

    pageDoc = { ...pageDoc, sections: [{ id: 'info', label: 'Key facts' }, other] };
    const after = render(<Home />);
    expect(headings(after.container)).toEqual(['Key facts', 'Details']);
  });

  it('draws nothing when an operator has deleted the section from the page', () => {
    // The blocks are still in cmsContent — deleting a section does not
    // delete them — so this is the case that proves the cards follow the
    // page document rather than the content.
    infoBlocks = [stat];
    pageDoc = { ...pageDoc, sections: [] };
    render(<Home />);
    expect(screen.queryByRole('heading', { name: 'Key facts' })).toBeNull();
    expect(screen.queryByText('The event runs from Wednesday to Friday')).toBeNull();
  });
});

// THE SUMMARY ROW (2026-09-10 vocabulary expansion). One composed moment on
// the first screen: the dates, the key facts and the clock as three equal
// cells across the stage. What the page owns is which cells there are and
// where the row is drawn; the row's own shape is a stylesheet rule
// (components/stageLayout.test.js).
describe('Home summary row', () => {
  const CLOCK = '2026-06-01T00:00:00.000Z';
  const stat = {
    section: 'info',
    field: 'when',
    blockType: 'stat',
    value: '3 days',
    label: 'When',
    takeaway: 'The event runs from Wednesday to Friday',
    description: 'The three days on the programme.',
    source: 'The programme, read today.',
    alt: 'The event runs for three days.',
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(CLOCK));
    eventConfig = {
      name: 'Demo Event',
      timezone: 'UTC',
      announcedAt: '2026-01-01T00:00',
      days: [
        { id: 'day-1', label: 'Day one', date: '2026-10-14', startTime: '09:00', endTime: '17:00' },
      ],
    };
    pageDoc = { id: 'home', path: '/', label: 'Home', sections: [{ id: 'info', label: 'Key facts' }] };
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  /** @param {HTMLElement} container @returns {HTMLElement} */
  const row = (container) => container.querySelector('.stage-row');

  it('draws the three cells as one row, each opening on its own head', () => {
    infoBlocks = [stat];
    const { container } = render(<Home />);
    const cells = [...row(container).children];
    expect(cells).toHaveLength(3);
    expect(cells.map((cell) => cell.querySelector('h2').textContent.trim())).toEqual([
      'Dates',
      'Key facts',
      'Countdown',
    ]);
  });

  it('draws no cell for a fact the operator has not written', () => {
    // The section is on the page and holds nothing this arrangement draws,
    // so the row is the dates and the clock rather than three heads one of
    // which stands over nothing.
    infoBlocks = [];
    const { container } = render(<Home />);
    const cells = [...row(container).children];
    expect(cells).toHaveLength(2);
    expect(cells.map((cell) => cell.querySelector('h2').textContent.trim())).toEqual([
      'Dates',
      'Countdown',
    ]);
  });

  it('leaves the Dates cell out when the page turns the dates off (issue 1574)', () => {
    infoBlocks = [stat, { section: 'info', field: 'when', blockType: 'fact', label: 'When', value: 'October 14, 2026', seeded: true }];
    pageDoc = { ...pageDoc, hideDates: true };
    const { container } = render(<Home />);
    const cells = [...row(container).children];
    expect(cells.map((cell) => cell.querySelector('h2').textContent.trim())).toEqual([
      'Key facts',
      'Countdown',
    ]);
    expect(screen.queryByRole('heading', { level: 2, name: 'Dates' })).toBeNull();
    expect(row(container).textContent).not.toContain('October 14');
  });

  it('shows what is on now only with the switch on and while the event runs (issue 2379)', async () => {
    vi.useRealTimers();
    const day = new Date().toISOString().slice(0, 10);
    eventConfig = { name: 'Demo Event', timezone: 'UTC', announcedAt: '2020-01-01T00:00', days: [{ id: 'one', date: day, startTime: '00:00', endTime: '23:59' }] };
    const { rerender } = render(<Home />);
    expect(screen.queryByText('What is on now')).toBeNull();
    pageDoc = { ...pageDoc, showNow: true };
    rerender(<MemoryRouter><Home /></MemoryRouter>);
    expect(await screen.findByText('What is on now')).toBeInTheDocument();
    eventConfig = { ...eventConfig, archivedAt: '2021-01-01T00:00' };
    rerender(<MemoryRouter><Home /></MemoryRouter>);
    expect(screen.queryByText('What is on now')).toBeNull();
  });

  it('draws no row at all when nothing in it has anything to say', () => {
    eventConfig = { name: 'Demo Event', days: [] };
    const { container } = render(<Home />);
    expect(row(container)).toBeNull();
  });

  it('still states the dates and the clock on a page with no key facts section', () => {
    // Deleting the section deletes one cell, never the other two: the dates
    // and the clock are configuration, not that section's content.
    pageDoc = { ...pageDoc, sections: [] };
    infoBlocks = [stat];
    const { container } = render(<Home />);
    expect([...row(container).children]).toHaveLength(2);
    expect(screen.queryByRole('heading', { name: 'Key facts' })).toBeNull();
  });

  it('moves with the key facts section when an operator reorders it', () => {
    infoBlocks = [stat];
    sectionBlocks = {
      details: [{ section: 'details', field: 'body', blockType: 'text', value: 'Details body' }],
    };
    const other = { id: 'details', label: 'Details' };

    pageDoc = { ...pageDoc, sections: [other, { id: 'info', label: 'Key facts' }] };
    const before = render(<Home />);
    expect([...before.container.querySelectorAll('h2')][0].textContent.trim()).toBe('Details');
    before.unmount();

    pageDoc = { ...pageDoc, sections: [{ id: 'info', label: 'Key facts' }, other] };
    const after = render(<Home />);
    expect([...after.container.querySelectorAll('h2')][0].textContent.trim()).toBe('Dates');
  });
});

// The sponsor strip (M7 issue 10). The wall's own rules live with the wall
// (components/SponsorWall.test.jsx). What the page owns is where the strip
// goes and whether it is drawn at all.
//
// WHERE IT GOES IS THE OPERATOR'S. The strip is a section of this page like
// any other, drawn through the page's own ordered section flow, so dragging
// it in the admin moves it on the page. Rendering it at a fixed point in
// the core — which is what this did first — made that control look like it
// worked and do nothing.
describe('Home sponsor strip', () => {
  const sponsors = { id: 'sponsors', label: 'Sponsors' };
  const other = { id: 'details', label: 'Details' };
  const PUBLISHED = [
    {
      id: 'one',
      name: 'First Supporter',
      tier: 'Presenting',
      url: 'https://one.example.org',
      visible: true,
    },
  ];

  /** The page's section headings, in document order. */
  const headings = (container) =>
    [...container.querySelectorAll('h2')].map((el) => el.textContent.trim());

  beforeEach(() => {
    eventConfig = { name: 'Demo Event', days: [] };
    features = { sponsors: true };
    pageDoc = { id: 'home', path: '/', label: 'Home', sections: [sponsors] };
    organizationsData = PUBLISHED;
    sectionBlocks = {
      details: [{ section: 'details', field: 'body', blockType: 'text', value: 'Details body' }],
    };
  });

  it('draws the tiered wall under the section’s own label', () => {
    render(<Home />);
    expect(screen.getByRole('region', { name: 'Sponsors' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^First Supporter\b/ })).toBeInTheDocument();
  });

  it('moves when an operator reorders the section', () => {
    pageDoc = { ...pageDoc, sections: [other, sponsors] };
    const before = render(<Home />);
    expect(headings(before.container)).toEqual(['Details', 'Sponsors']);
    before.unmount();

    pageDoc = { ...pageDoc, sections: [sponsors, other] };
    const after = render(<Home />);
    expect(headings(after.container)).toEqual(['Sponsors', 'Details']);
  });

  it('moves above the lead when the section states that slot', () => {
    pageDoc = { ...pageDoc, sections: [{ ...sponsors, slot: 'above' }] };
    const { container } = render(<Home />);
    const strip = screen.getByRole('region', { name: 'Sponsors' });
    const lead = screen.getByRole('heading', { level: 1 });
    expect(strip.compareDocumentPosition(lead) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.querySelector('.logo-wall')).not.toBeNull();
  });

  it('draws the section’s own line above the wall, and nothing when it is cleared', () => {
    sectionBlocks = {
      sponsors: [{ section: 'sponsors', field: 'lede', blockType: 'text', value: 'Thank you.' }],
    };
    const withLede = render(<Home />);
    expect(screen.getByText('Thank you.')).toBeInTheDocument();
    withLede.unmount();

    // An empty paragraph renders as its own margin: a stray gap between the
    // heading and the wall.
    sectionBlocks = {
      sponsors: [{ section: 'sponsors', field: 'lede', blockType: 'text', value: '   ' }],
    };
    render(<Home />);
    const strip = screen.getByRole('region', { name: 'Sponsors' });
    expect(strip.querySelector(':scope > p')).toBeNull();
  });

  it('draws nothing when the sponsors feature is off', () => {
    features = { sponsors: false };
    render(<Home />);
    expect(screen.queryByRole('region', { name: 'Sponsors' })).toBeNull();
    expect(screen.queryByText('First Supporter')).toBeNull();
  });

  it('draws nothing when an operator has deleted the section from the page', () => {
    pageDoc = { ...pageDoc, sections: [] };
    render(<Home />);
    expect(screen.queryByRole('region', { name: 'Sponsors' })).toBeNull();
  });

  it('draws no heading over an empty wall when nothing is published yet', () => {
    for (const organizations of [
      [],
      [{ id: 'x', name: 'Hidden', tier: 'Partner', url: 'https://x.example.org', visible: false }],
    ]) {
      organizationsData = organizations;
      const { unmount } = render(<Home />);
      expect(screen.queryByRole('region', { name: 'Sponsors' })).toBeNull();
      expect(screen.queryByRole('heading', { name: 'Sponsors' })).toBeNull();
      unmount();
    }
  });
});

describe('Home history section', () => {
  const history = { id: 'history', label: 'History' };
  const other = { id: 'details', label: 'Details' };
  const EDITIONS = [
    { id: 'edition-2024', year: 2024, title: 'The first meeting', description: null, visible: true },
    { id: 'edition-2025', year: 2025, title: 'Two workshop tracks', description: 'Practice and planning.', visible: true },
  ];

  /** The History section, read at once: the list is part of the first render. */
  async function historySection() {
    const section = screen.getByRole('region', { name: 'History' });
    expect(section.querySelector('ol')).not.toBeNull();
    return section;
  }

  const headings = (container) =>
    [...container.querySelectorAll('h2')].map((el) => el.textContent.trim());

  beforeEach(() => {
    eventConfig = { name: 'Demo Event', days: [] };
    pageDoc = { id: 'home', path: '/', label: 'Home', layout: { arrangement: 'grid' }, sections: [history] };
    timeline = EDITIONS;
    sectionBlocks = {
      history: [{ section: 'history', field: 'story', blockType: 'richtext', value: '<p>How it began.</p>' }],
      details: [{ section: 'details', field: 'body', blockType: 'text', value: 'Details body' }],
    };
  });

  it('draws the whole section, heading and list, on the first render when it holds no block', () => {
    // The seed gives the section no block, so on a new client's site the
    // list is all the section has.
    sectionBlocks = { ...sectionBlocks, history: [] };
    render(<Home />);
    const section = screen.getByRole('region', { name: 'History' });
    expect(within(section).getByRole('heading', { level: 2, name: 'History' })).toBeInTheDocument();
    expect([...section.querySelectorAll('ol > li h3')].map((h) => h.textContent)).toEqual([
      'The first meeting',
      'Two workshop tracks',
    ]);
  });

  it('lists the editions under the section’s own label, after its blocks', async () => {
    render(<Home />);
    const section = await historySection();
    expect(within(section).getByRole('heading', { level: 2, name: 'History' })).toBeInTheDocument();
    const story = within(section).getByText('How it began.');
    expect(story.compareDocumentPosition(section.querySelector('ol')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('draws the editions as an ordered list, oldest first, each year a <time> beside its title', async () => {
    render(<Home />);
    const section = await historySection();
    const entries = [...section.querySelector('ol').children];
    expect(entries.map((entry) => entry.tagName)).toEqual(['LI', 'LI']);
    expect(entries.map((entry) => entry.querySelector('h3').textContent)).toEqual([
      'The first meeting',
      'Two workshop tracks',
    ]);
    const time = entries[0].querySelector('time');
    expect(time).toHaveAttribute('dateTime', '2024');
    expect(time.textContent).toBe('2024');
    const heading = entries[0].querySelector('h3');
    expect(heading.parentElement).toBe(time.closest('p').parentElement);
    expect(heading.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('prints no number in an entry but its year: no counter, no sequence', async () => {
    render(<Home />);
    const section = await historySection();
    for (const entry of section.querySelectorAll('ol > li')) {
      const year = entry.querySelector('time').textContent;
      expect(entry.textContent.match(/\d+/g)).toEqual([year]);
    }
  });

  it('sets the blocks on the stage on a grid page and on a list page', async () => {
    const grid = render(<Home />);
    let section = await historySection();
    expect(section.querySelector('ol').parentElement.className).toBe('mt-md');
    grid.unmount();

    pageDoc = { ...pageDoc, layout: { arrangement: 'list' } };
    render(<Home />);
    section = await historySection();
    expect(section.querySelector('ol').parentElement.className).toBe('mt-md');
  });

  it('moves when an operator reorders the section', async () => {
    pageDoc = { ...pageDoc, sections: [other, history] };
    const before = render(<Home />);
    await historySection();
    expect(headings(before.container)).toEqual(['Details', 'History']);
    before.unmount();

    pageDoc = { ...pageDoc, sections: [history, other] };
    const after = render(<Home />);
    await historySection();
    expect(headings(after.container)).toEqual(['History', 'Details']);
  });

  it('draws nothing when an operator has deleted the section from the page', async () => {
    pageDoc = { ...pageDoc, sections: [other] };
    render(<Home />);
    await screen.findByRole('region', { name: 'Details' });
    expect(screen.queryByRole('region', { name: 'History' })).toBeNull();
    expect(screen.queryByText('The first meeting')).toBeNull();
  });
});

// The home page's edit links (issue #198): one per section the page draws,
// each opening that section's blocks in the admin, and only for a signed-in
// admin. The lead is the core, so its link sits last in the lead.
describe('Home section edit links', () => {
  const renderAs = (auth) =>
    testingRender(
      <MemoryRouter>
        <AuthContext.Provider value={auth}>
          <Home />
        </AuthContext.Provider>
      </MemoryRouter>,
    );
  const editLinks = (container) =>
    [...container.querySelectorAll('a')].filter((link) => link.textContent === 'Edit section');

  beforeEach(() => {
    eventConfig = { name: 'Demo Event', days: [] };
    features = { sponsors: true };
    organizationsData = [
      { id: 'one', name: 'First Supporter', tier: 'Presenting', url: 'https://one.example.org', visible: true },
    ];
    heroBlocks = [
      { section: 'hero', field: 'title', blockType: 'text', value: 'The headline' },
      { section: 'hero', field: 'subtitle', blockType: 'text', value: 'The line under it' },
    ];
    infoBlocks = [{ section: 'info', field: 'where', blockType: 'fact', label: 'Where', value: 'The hall' }];
    sectionBlocks = {
      details: [
        { section: 'details', field: 'one', blockType: 'text', value: 'First paragraph' },
        { section: 'details', field: 'two', blockType: 'text', value: 'Second paragraph' },
      ],
    };
    pageDoc = {
      id: 'home',
      path: '/',
      label: 'Home',
      sections: [
        { id: 'hero', label: 'Hero' },
        { id: 'info', label: 'Key facts' },
        { id: 'details', label: 'Details' },
        { id: 'empty', label: 'Nothing yet' },
        { id: 'sponsors', label: 'Sponsors' },
      ],
    };
  });

  it('gives the lead, the key facts, a default section and the sponsor strip one link each, never one per block', () => {
    const { container } = renderAs({ adminStatus: 'admin', adminTier: 'staff' });
    // Four drawn sections and six blocks: the count is the sections'.
    expect(editLinks(container).map((link) => link.getAttribute('href'))).toEqual([
      '/admin/pages/home?section=hero',
      '/admin/pages/home?section=info',
      '/admin/pages/home?section=details',
      '/admin/pages/home?section=sponsors',
    ]);
    // The lead's link is its last child, after the action row and the line.
    const lead = screen.getByRole('heading', { level: 1, name: 'The headline' }).parentElement;
    expect(lead.lastElementChild).toBe(screen.getByRole('link', { name: 'Edit section: Hero' }));
    // Every other link sits in its own section's head, after the heading.
    for (const label of ['Key facts', 'Details', 'Sponsors']) {
      const head = screen.getByRole('heading', { level: 2, name: label }).parentElement;
      expect(within(head).getByRole('link', { name: `Edit section: ${label}` })).toBeInTheDocument();
    }
    // An empty section is not drawn, so it has no link.
    expect(screen.queryByRole('link', { name: 'Edit section: Nothing yet' })).toBeNull();
  });

  it('gives the History section its link in its own head, like every other drawn section', () => {
    timeline = [{ id: 'edition-2024', year: 2024, title: 'The first meeting', description: null, visible: true }];
    pageDoc = { ...pageDoc, sections: [{ id: 'history', label: 'History' }] };
    renderAs({ adminStatus: 'admin', adminTier: 'staff' });
    const head = screen.getByRole('heading', { level: 2, name: 'History' }).parentElement;
    expect(within(head).getByRole('link', { name: 'Edit section: History' })).toHaveAttribute(
      'href',
      '/admin/pages/home?section=history',
    );
  });

  // Codex review on #290: a key facts section with no card still draws the
  // row's dates, in its own place, so it keeps its one link.
  it('keeps the key facts link after the row when the section draws dates but no card', () => {
    eventConfig = { name: 'Demo Event', days: [{ id: 'day-1', label: 'Day one', date: '2026-10-01' }] };
    infoBlocks = [{ section: 'info', field: 'note', blockType: 'richtext', value: '<p>Not a card.</p>' }];
    pageDoc = { ...pageDoc, sections: [{ id: 'info', label: 'Key facts' }] };
    renderAs({ adminStatus: 'admin', adminTier: 'staff' });
    expect(screen.getByRole('heading', { level: 2, name: 'Dates' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Key facts' })).toBeNull();
    const link = screen.getByRole('link', { name: 'Edit section: Key facts' });
    expect(link).toHaveAttribute('href', '/admin/pages/home?section=info');
    // After the row, never inside one of its cells.
    const row = screen.getByRole('heading', { level: 2, name: 'Dates' }).closest('.stage-row');
    expect(row.contains(link)).toBe(false);
    expect(row.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('keeps the key facts link when the section draws only the figures', () => {
    theme = { homeLook: 'centered' };
    features = { schedule: true };
    publicPages = ['schedule'];
    eventConfig = { name: 'Demo Event', days: [{ id: 'day-1', label: 'Day one', date: '2020-10-01' }] };
    infoBlocks = [];
    const facts = { ...pageDoc, hideDates: true, sections: [{ id: 'info', label: 'Key facts' }] };
    const link = () => screen.queryByRole('link', { name: 'Edit section: Key facts' });
    pageDoc = facts;
    scheduleData = ['a', 'b'].map((id) => ({ id, title: id, visible: true, type: 'session' }));
    const { unmount } = renderAs({ adminStatus: 'admin', adminTier: 'staff' });
    expect(link().previousElementSibling.querySelector('.home-figures')).not.toBeNull();
    unmount();
    scheduleData = [];
    renderAs({ adminStatus: 'admin', adminTier: 'staff' });
    expect(link()).toBeNull();
    theme = undefined;
  });

  it('draws no hero link where the page states no hero section', () => {
    pageDoc = { ...pageDoc, sections: pageDoc.sections.filter((section) => section.id !== 'hero') };
    renderAs({ adminStatus: 'admin' });
    expect(screen.getByRole('heading', { level: 1, name: 'The headline' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Edit section: Hero' })).toBeNull();
  });

  it('draws no link at all for a signed-out reader or a signed-in non-admin', () => {
    for (const auth of [null, { adminStatus: 'unknown' }, { adminStatus: 'denied' }]) {
      const { container, unmount } = renderAs(auth);
      expect(screen.getByRole('heading', { level: 2, name: 'Details' })).toBeInTheDocument();
      expect(editLinks(container)).toHaveLength(0);
      unmount();
    }
  });
});

// Launch rehearsal: "Explore the program → /schedule" saved with the
// schedule off, drew in the lead, and led to "This event doesn't have a
// public schedule". A link to a section that is off is not drawn.
describe('Home links to a section that is off', () => {
  beforeEach(() => {
    eventConfig = { name: 'Demo Event', days: [] };
    features = { schedule: false, speakers: true };
  });

  it('draws no lead action that leads to a section that is off, and keeps the others', () => {
    heroBlocks = [
      { section: 'hero', field: 'program', blockType: 'cta', label: 'Explore the program', url: '/schedule' },
      { section: 'hero', field: 'people', blockType: 'cta', label: 'Meet the speakers', url: '/speakers' },
    ];
    render(<Home />);
    expect(screen.queryByRole('link', { name: 'Explore the program' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Meet the speakers' })).toHaveAttribute('href', '/speakers');
  });

  it('draws the action once the section is on again', () => {
    features = { schedule: true };
    heroBlocks = [
      { section: 'hero', field: 'program', blockType: 'cta', label: 'Explore the program', url: '/schedule' },
    ];
    render(<Home />);
    expect(screen.getByRole('link', { name: 'Explore the program' })).toHaveAttribute('href', '/schedule');
  });

  it('leaves no empty action row when every lead action leads to a section that is off', () => {
    heroBlocks = [
      { section: 'hero', field: 'program', blockType: 'cta', label: 'Explore the program', url: '/schedule' },
    ];
    const { container } = render(<Home />);
    expect(container.querySelector('.event-hero .no-print.flex')).toBeNull();
    expect(within(container).queryAllByRole('link')).toHaveLength(0);
  });

  it('draws no link group item, and no heading over nothing, in a body section', () => {
    pageDoc = { id: 'home', sections: [{ id: 'more', label: 'More from the event' }] };
    sectionBlocks = {
      more: [
        { section: 'more', field: 'program', blockType: 'link_group', group: 'Program', label: 'Browse the schedule', url: '/schedule/abc' },
      ],
    };
    render(<Home />);
    expect(screen.queryByRole('link', { name: 'Browse the schedule' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'More from the event' })).toBeNull();
  });
});

// The seed's `footer` section is "Grouped links, text and images
// rendered in the page footer" (scripts/lib/seed.cjs). The home body drew it again under a
// "Footer links" heading (rehearsal v1280-home.png).
describe('Home footer section', () => {
  it('leaves the footer section to the site footer', () => {
    eventConfig = { name: 'Demo Event', days: [] };
    pageDoc = {
      id: 'home',
      sections: [
        { id: 'details', label: 'Details' },
        { id: 'footer', label: 'Footer links' },
      ],
    };
    sectionBlocks = {
      details: [{ section: 'details', field: 'body', blockType: 'text', value: 'Details body' }],
      footer: [{ section: 'footer', field: 'contact_link', blockType: 'link_group', group: 'About', label: 'Contact the organizers', url: 'mailto:help@example.org' }],
    };
    render(<Home />);
    expect(screen.getByRole('heading', { name: 'Details' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Footer links' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Contact the organizers' })).toBeNull();
  });
});

describe('Home in the centered look (issue 2055)', () => {
  const session = (id, extra) => ({ id, visible: true, dayId: 'd1', title: id, type: 'panel', ...extra });
  beforeEach(() => {
    heroBlocks = [];
    infoBlocks = [];
    sectionBlocks = {};
    eventConfig = { name: 'Demo Event', days: [
      { id: 'd1', label: 'Day 1', date: '2099-03-15', startTime: '09:00', endTime: '17:00' },
      { id: 'd2', label: 'Day 2', date: '2099-03-16' },
    ] };
    features = { schedule: true, speakers: true, sponsors: true };
    theme = { homeLook: 'centered' };
    pageDoc = { id: 'home', sections: [{ id: 'history', label: 'History' }, { id: 'sponsors', label: 'Sponsors' }] };
    timeline = [{ id: 't1', title: 'First summit', year: 2020, description: 'It began.' }];
    organizationsData = [{ id: 'one', name: 'First Supporter', tier: 'Gold', visible: true }];
    scheduleData = [session('a'), session('b')];
    speakers = [{ id: 's1' }, { id: 's2' }, { id: 's3' }];
    speakersPending = false;
    publicPages = ['schedule', 'speakers'];
  });
  afterEach(() => { theme = undefined; });
  const figures = (container) => [...container.querySelectorAll('.home-figures > div')]
    .map((figure) => `${figure.querySelector('dt').textContent} ${figure.querySelector('dd').textContent}`);

  it('draws the same words, in the same order, as the plain look', () => {
    publicPages = [];
    const centered = render(<Home />);
    expect(centered.container.querySelector('article')).toHaveAttribute('data-home-look', 'centered');
    const names = () => screen.getAllByRole('heading').map((heading) => `${heading.tagName} ${heading.textContent}`);
    const drawn = names();
    expect(centered.container.querySelectorAll('.site-card')).toHaveLength(4);
    centered.unmount();
    theme = {};
    const plain = render(<Home />);
    expect(plain.container.querySelector('article')).not.toHaveAttribute('data-home-look');
    expect(plain.container.querySelectorAll('.site-card, .home-day, .home-figures')).toHaveLength(0);
    expect(names()).toEqual(drawn);
  });

  it('counts days, public sessions and speakers, without breaks and cancelled sessions', () => {
    scheduleData.push(session('lunch', { type: 'Lunch' }), session('dinner', { type: 'Dinner' }), session('off', { cancelled: true }), session('hidden', { visible: false }));
    const { container } = render(<Home />);
    expect(figures(container)).toEqual(['Days 2', 'Sessions 2', 'Speakers 3']);
  });

  it('tells a break by its short title where the entry has no type', () => {
    scheduleData = ['Lunch', 'Coffee break', 'Check-in', 'Almuerzo', 'Budget basics', 'How to break news about breakfast programs']
      .map((title, index) => session(`t${index}`, { title, type: undefined }));
    expect(figures(render(<Home />).container)).toEqual(['Days 2', 'Sessions 2', 'Speakers 3']);
  });

  it('counts the talks inside a block, and not the block as one more', () => {
    scheduleData = [session('block'), session('t1', { parentId: 'block' }), session('t2', { parentId: 'block' }), session('t3', { parentId: 'block' })];
    const talks = render(<Home />);
    expect(figures(talks.container)).toEqual(['Days 2', 'Sessions 3', 'Speakers 3']);
    talks.unmount();
    scheduleData = scheduleData.map((one) => (one.parentId ? { ...one, cancelled: true } : one)).concat(session('a'), session('b'));
    expect(figures(render(<Home />).container)).toEqual(['Days 2', 'Sessions 2', 'Speakers 3']);
  });

  it('leaves out a figure under two, and every figure until the schedule is public', () => {
    scheduleData = [session('a')];
    publicPages = ['schedule'];
    const one = render(<Home />);
    expect(figures(one.container)).toEqual(['Days 2']);
    one.unmount();
    publicPages = ['speakers'];
    const none = render(<Home />);
    expect(none.container.querySelector('.home-figures')).toBeNull();
    none.unmount();
    publicPages = ['schedule', 'speakers'];
    scheduleData = [session('hidden', { visible: false })];
    expect(render(<Home />).container.querySelector('.home-figures')).toBeNull();
  });

  it('draws the figures in a row of their own when nothing stands beside them', () => {
    pageDoc.hideDates = true;
    eventConfig.days = eventConfig.days.map((day) => ({ ...day, date: '2020-03-15' }));
    const { container, unmount } = render(<Home />);
    expect(figures(container)).toEqual(['Sessions 2', 'Speakers 3']);
    expect(container.querySelector('.home-figures').parentElement.children).toHaveLength(1);
    unmount();
    scheduleData = [session('a')];
    expect(render(<Home />).container.querySelector('.stage-row')).toBeNull();
  });

  it('loads the built speakers only on a saved copy of the page', () => {
    render(<Home />).unmount();
    expect(loadSpeakerSnapshot).not.toHaveBeenCalled();
    document.head.insertAdjacentHTML('beforeend', '<meta name="eventrunner-saved-build" content="a|b|c">');
    render(<Home />);
    expect(loadSpeakerSnapshot).toHaveBeenCalledOnce();
    document.querySelector('meta[name="eventrunner-saved-build"]').remove();
  });

  it('holds the place of the speakers until they arrive', () => {
    speakers = [];
    speakersPending = true;
    const { container } = render(<Home />);
    const places = container.querySelectorAll('.home-figures > div');
    expect(places).toHaveLength(3);
    expect(places[2]).toHaveClass('invisible');
  });

  it('draws no row for the speakers alone, so their arrival moves nothing', () => {
    eventConfig.days = eventConfig.days.slice(0, 1);
    scheduleData = [session('a')];
    for (const [arrived, pending] of [[[], true], [[], false], [[{ id: 's1' }], false], [[{ id: 's1' }, { id: 's2' }], false]]) {
      speakers = arrived;
      speakersPending = pending;
      const view = render(<Home />);
      expect(view.container.querySelector('.home-figures')).toBeNull();
      view.unmount();
    }
  });

  it('keeps no empty room for a logo in a card, and the plain wall keeps its frame', () => {
    stubManifests({});
    organizationsData = [
      { id: 'one', name: 'First Supporter', tier: 'Gold', visible: true, logoPath: 'cms-images/a1/one.png' },
      { id: 'two', name: 'Second Supporter', tier: 'Gold', visible: true },
    ];
    const marks = () => [...document.querySelectorAll('.logo-wall > li')].map((li) => li.querySelectorAll('.logo-wall__mark').length);
    const cards = render(<Home />);
    expect(marks()).toEqual([1, 0]);
    cards.unmount();
    theme = {};
    render(<Home />);
    expect(marks()).toEqual([1, 1]);
  });

  it('numbers the days only where no label has another number', () => {
    const numbered = () => {
      const view = render(<Home />);
      const answer = view.container.querySelector('.home-days').hasAttribute('data-numbered');
      view.unmount();
      return answer;
    };
    expect(numbered()).toBe(true);
    eventConfig.days = eventConfig.days.map((day, index) => ({ ...day, label: ['Friday', 'Saturday'][index] }));
    expect(numbered()).toBe(true);
    eventConfig.days = eventConfig.days.map((day, index) => ({ ...day, label: ['Preconference', 'Day 1'][index] }));
    expect(numbered()).toBe(false);
  });

  it('gives a style the day of the month, and says which names came from setup (issue 1903)', () => {
    eventConfig.timezone = 'America/New_York';
    eventConfig.days = [
      { id: 'a', label: 'Day 1', date: '2026-10-09', startTime: '09:00', endTime: '17:00' },
      { id: 'b', label: 'Workshops', date: '2026-10-10' },
      { id: 'c', label: 'Party', date: 'soon' },
    ];
    render(<Home />);
    const days = [...document.querySelectorAll('.home-day')];
    expect(days.map((day) => day.style.getPropertyValue('--day'))).toEqual(['9', '10', '']);
    expect(days.map((day) => day.querySelector('h3').hasAttribute('data-setup-label'))).toEqual([true, false, false]);
    expect(days.map((day) => day.querySelector('time').textContent)).toEqual(['Friday, October 9', 'Saturday, October 10', 'soon']);
  });
});
