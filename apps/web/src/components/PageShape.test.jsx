import { lazy } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';

let pages = {};
let blocks = {};
let profileStatus = 'ready';
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ status: profileStatus }) }));
let scheduleData = [];
let speakers = [];
vi.mock('../contexts/ContentContext.jsx', () => ({
  useContent: () => ({ scheduleData, speakers, getPage: (id) => pages[id] ?? null, getSectionBlocks: (id) => blocks[id] ?? [] }),
}));
// A direct load: the speakers chunk has not arrived, and the shelf in the
// initial snapshot says how many plates to draw.
let snapshotLoaded = false;
vi.mock('../lib/speakerSnapshot.js', async (importOriginal) => ({
  readServedSpeaker: (await importOriginal()).readServedSpeaker,
  readSpeakerSnapshot: () => (snapshotLoaded ? [] : null),
  subscribeSpeakerSnapshot: () => () => {},
  loadSpeakerSnapshot: () => Promise.resolve(),
}));
let shelf = { count: 0, photos: 0, headshots: [] };
vi.mock('@generated/scheduleData.js', () => ({
  get speakerShelf() { return shelf; },
  scheduleData: [],
  default: [],
}));
let eventConfig = {};
const ALL_ON = { schedule: true, speakers: true, attendeeDirectory: true };
let features = { ...ALL_ON };
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig, features, theme: {} }),
}));

import PageShape from './PageShape.jsx';
import { eventStorageKey } from '../lib/eventBrowserState.js';
import DeferredPage from './DeferredPage.jsx';

const spanish = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (english, spanish) => spanish ?? english };
const STATUS = <div data-testid="status" role="status">Loading…</div>;

function draw(shape, language = englishLanguage) {
  return render(
    <MemoryRouter>
      <LanguageContext.Provider value={language}>
        <PageShape shape={shape} status={STATUS} />
      </LanguageContext.Provider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  localStorage.clear();
  pages = {};
  scheduleData = [];
  speakers = [];
  snapshotLoaded = false;
  shelf = { count: 0, photos: 0, headshots: [] };
  eventConfig = {};
  features = { ...ALL_ON };
  blocks = {};
  profileStatus = 'ready';
});

describe('PageShape', () => {
  it('titles the schedule as the page does and holds the status in its first row', () => {
    pages = { schedule: { id: 'schedule', label: 'Program', systemPage: true } };
    eventConfig = { days: [{ id: 'd1', label: 'Friday', date: '2027-03-15' }], timezone: 'America/New_York' };
    scheduleData = [{ id: 's1', dayId: 'd1', visible: true }];
    features = { ...ALL_ON, sessionBookmarks: true };
    const { container } = draw('schedule-page');
    // One heading at any time: the gray day head is not a heading to a reader.
    expect(screen.getAllByRole('heading')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: 'Program' })).toBeInTheDocument();
    const firstRow = container.querySelector('.schedule-route > .loading-state__row');
    expect(firstRow).toContainElement(screen.getByTestId('status'));
    // The gray words are generated text, hidden from assistive technology.
    for (const label of container.querySelectorAll('.page-shape__label')) {
      expect(label.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(label).toBeEmptyDOMElement();
    }
    expect(container.querySelector('[data-label="Sort sessions"]')).not.toBeNull();
    expect(container.querySelector('[data-label="My schedule"]')).not.toBeNull();
  });

  it('draws the facets an event offers, with their counts', () => {
    eventConfig = { days: [{ id: 'd1', label: 'Friday' }], tracks: [{ letter: 'a', name: 'Reporting' }, { letter: 'A' }, { letter: 'B' }] };
    scheduleData = [
      { id: 's1', dayId: 'd1', visible: true, type: 'panel', track: 'A' },
      { id: 's2', dayId: 'd1', visible: true, type: 'panel', track: 'b' },
      { id: 's3', dayId: 'd1', visible: false, type: 'workshop' },
    ];
    const { container } = draw('schedule-page');
    const options = [...container.querySelectorAll('.schedule-facets [data-label]')].map((node) => node.dataset.label);
    expect(options).toEqual(['Format', 'panel (2)', 'Track', 'A · Reporting (1)', 'B · Line B (1)']);
  });

  it('draws the view control and the picked view, so the page lands where its frame was', () => {
    eventConfig = { days: [{ id: 'd1', label: 'Friday' }], tracks: [{ letter: 'A', name: 'Reporting' }] };
    scheduleData = [
      { id: 's1', dayId: 'd1', visible: true, startTime: '09:00', location: 'Hall' },
      { id: 's2', dayId: 'd1', visible: true, startTime: '09:00', location: 'Library' },
    ];
    const labels = (container, selector) => [...container.querySelectorAll(`${selector} [data-label]`)].map((node) => node.dataset.label);
    const { container, unmount } = draw('schedule-page');
    expect(labels(container, '.segmented')).toEqual(['List', 'By track', 'By room']);
    unmount();
    localStorage.setItem(eventStorageKey('eventrunner:schedule-view'), 'room');
    expect(labels(draw('schedule-page').container, '.schedule-grid')).toEqual([' ', ' ']);
  });

  it('holds the time switch’s place for a reader in another zone', () => {
    const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'America/Los_Angeles' });
    eventConfig = { timezone: 'America/New_York', days: [{ id: 'd1', label: 'Friday', date: '2027-03-19' }] };
    const { container } = draw('schedule-page');
    zone.mockRestore();
    expect([...container.querySelectorAll('.segmented [data-label]')].map((node) => node.dataset.label))
      .toEqual(['Event time (ET)', 'Your time (PT)']);
  });

  it('draws a chip for each filter its link opens with', () => {
    eventConfig = { days: [{ id: 'd1', label: 'Friday' }], tracks: [{ letter: 'A', name: 'Reporting' }] };
    scheduleData = [{ id: 's1', dayId: 'd1', visible: true, type: 'panel', track: 'A' }];
    window.history.replaceState(null, '', '/schedule?format=panel,ghost&track=A');
    const { container } = draw('schedule-page');
    window.history.replaceState(null, '', '/');
    expect([...container.querySelectorAll('.schedule-chips [data-label]')].map((node) => node.dataset.label))
      .toEqual(['panel ×', 'A · Reporting ×', 'Clear all']);
  });

  it('shows the status alone when the schedule has no sessions', () => {
    eventConfig = { days: [{ id: 'd1', label: 'Friday' }] };
    const { container } = draw('schedule-page');
    expect(container.querySelector('.schedule-toolbar')).toBeNull();
    expect(screen.getByTestId('status')).toBeInTheDocument();
  });

  it('keeps the speakers title rule: the client title in both languages (issue 1900)', () => {
    pages = { speakers: { id: 'speakers', label: 'Featured guests', systemPage: true } };
    const { unmount } = draw('speakers');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Featured guests');
    unmount();
    draw('speakers', spanish);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Featured guests');
  });

  it('draws an unknown speaker name as a bar, not a heading', () => {
    shelf = { count: 2, photos: 1, headshots: [true, false] };
    const { container, unmount } = draw('speaker');
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByTestId('status')).toBeInTheDocument();
    expect(container.querySelector('.page-shape__name')).not.toBeNull();
    expect(container.querySelector('.h-14')).not.toBeNull();
    unmount();
    // No speaker has a photo, and the site draws no faces: no photo box.
    shelf = { count: 2, photos: 0, headshots: [false, false] };
    expect(draw('speaker').container.querySelector('.h-14')).toBeNull();
  });

  it('draws an unknown speaker\u2019s lines as most speakers\u2019 pages do (issue 1907)', () => {
    shelf = { count: 2, photos: 0, headshots: [false, false], pronouns: false, credit: true, links: false };
    const { container, unmount } = draw('speaker');
    expect(container.querySelectorAll('p.text-body')).toHaveLength(0);
    expect(container.querySelectorAll('p.font-data.text-caption')).toHaveLength(1);
    expect(container.querySelector('.mt-xs.flex')).toBeNull();
    unmount();
    shelf = { ...shelf, pronouns: true, credit: false, links: true };
    const other = draw('speaker').container;
    expect(other.querySelectorAll('p.text-body')).toHaveLength(1);
    expect(other.querySelectorAll('p.font-data.text-caption')).toHaveLength(0);
    expect(other.querySelector('.mt-xs.flex')).not.toBeNull();
  });

  it('draws as many speaker plates as the shelf counts, up to four, with a frame where a headshot shows', () => {
    shelf = { count: 2, headshots: [true, false] };
    const { container, unmount } = draw('speakers');
    expect(container.querySelectorAll('.portrait-shelf__plate')).toHaveLength(2);
    expect(container.querySelectorAll('.portrait-shelf__frame')).toHaveLength(1);
    expect(container.querySelector('.portrait-shelf__plate')).toContainElement(screen.getByTestId('status'));
    unmount();
    shelf = { count: 0, photos: 0, headshots: [] };
    const empty = draw('speakers');
    expect(empty.container.querySelector('.portrait-shelf')).toBeNull();
    expect(screen.getByTestId('status')).toBeInTheDocument();
  });

  it('counts the loaded speakers once they are there', () => {
    shelf = { count: 9, headshots: [true, true, true, true] };
    snapshotLoaded = true;
    speakers = [{ id: 'a', slug: 'ann', displayName: 'Ann', headshotPath: 'speakers/ann.jpg' }];
    const { container } = draw('speakers');
    expect(container.querySelectorAll('.portrait-shelf__plate')).toHaveLength(1);
  });

  it('draws a loaded speaker\u2019s name, credit and photo box, still not as a heading', () => {
    snapshotLoaded = true;
    speakers = [{ id: 'a', slug: 'ann', displayName: 'Ann Example', jobTitle: 'Editor', organization: 'Gazette', headshotPath: 'speakers/ann.jpg' }];
    const { container } = render(
      <MemoryRouter initialEntries={['/speakers/ann']}>
        <LanguageContext.Provider value={englishLanguage}>
          <Routes><Route path="/speakers/:slug" element={<PageShape shape="speaker" status={STATUS} />} /></Routes>
        </LanguageContext.Provider>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('heading')).toBeNull();
    expect(container.querySelector('[data-label="Ann Example"]')).not.toBeNull();
    expect(container.querySelector('[data-label="Editor, Gazette"]')).not.toBeNull();
    expect(container.querySelector('.page-shape__name')).toBeNull();
    expect(container.querySelector('.h-14')).not.toBeNull();
    // No pronouns: no line for them.
    expect(container.querySelectorAll('p.text-body')).toHaveLength(0);
  });

  it('draws a directly opened speaker from the record served in the page (issue 1907)', () => {
    const served = document.createElement('script');
    served.type = 'application/json';
    served.id = 'speaker-outline';
    served.textContent = JSON.stringify({ slug: 'ann', displayName: 'Ann Example', pronouns: 'she/her', jobTitle: 'Editor', socialHandles: { Bluesky: '@ann' } });
    document.head.append(served);
    const drawAt = (path) => render(
      <MemoryRouter initialEntries={[path]}>
        <LanguageContext.Provider value={englishLanguage}>
          <Routes><Route path="/speakers/:slug" element={<PageShape shape="speaker" status={STATUS} />} /></Routes>
        </LanguageContext.Provider>
      </MemoryRouter>,
    );
    try {
      const { container, unmount } = drawAt('/speakers/ann');
      for (const words of ['Ann Example', 'she/her', 'Editor', 'Bluesky: @ann']) {
        expect(container.querySelector(`[data-label="${words}"]`)).not.toBeNull();
      }
      expect(container.querySelector('.page-shape__name')).toBeNull();
      expect(screen.queryByRole('heading')).toBeNull();
      unmount();
      // Another speaker's record is not this page's.
      expect(drawAt('/speakers/bo').container.querySelector('.page-shape__name')).not.toBeNull();
    } finally {
      served.remove();
    }
  });

  // A client section above each page's core: one text block, so it draws.
  const withNotice = (id) => {
    pages = { [id]: { id, systemPage: true, sections: [{ id: 'notice', label: 'Notice', slot: 'above' }] } };
    blocks = { notice: [{ section: 'notice', field: 'body', blockType: 'text', value: 'Client notice', order: 0 }] };
  };

  it.each([
    ['schedule-page', 'schedule', 'schedule'],
    ['speakers', 'speakers', 'speakers'],
    ['speaker', 'speakers', 'speakers'],
    ['attendees', 'attendees', 'attendeeDirectory'],
  ])('draws only the status for %s when %s is switched off (PR 1906 review)', (shape, pageId, feature) => {
    withNotice(pageId);
    features = { ...ALL_ON, [feature]: false };
    const { container } = draw(shape);
    expect(screen.getByTestId('status')).toBeInTheDocument();
    expect(screen.queryByRole('heading')).toBeNull();
    expect(container.querySelector('article')).toBeNull();
    expect(screen.queryByText('Client notice')).toBeNull();
  });

  it('leaves a private directory\u2019s sections out until the reader is signed in (PR 1906 review)', () => {
    withNotice('attendees');
    features = { ...ALL_ON, publicAttendeeProfiles: false };
    profileStatus = 'signed-out';
    const { unmount } = draw('attendees');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Attendees');
    expect(screen.getByTestId('status')).toBeInTheDocument();
    expect(screen.queryByText('Client notice')).toBeNull();
    unmount();
    profileStatus = 'ready';
    draw('attendees');
    expect(screen.getByText('Client notice')).toBeInTheDocument();
  });

  it('holds the attendee index status in its first entry', () => {
    const { container } = draw('attendees');
    expect(screen.getByRole('heading', { level: 1, name: 'Attendees' })).toBeInTheDocument();
    expect(container.querySelector('.attendee-index__entry')).toContainElement(screen.getByTestId('status'));
    expect(container.querySelectorAll('.attendee-index__entry')).toHaveLength(10);
  });

  it('stands in for a route with one title, then hands over to the page', async () => {
    let finish;
    const Route = lazy(() => new Promise((resolve) => { finish = () => resolve({ default: () => <h1>Attendees</h1> }); }));
    const { container } = render(
      <MemoryRouter>
        <DeferredPage component={Route} label="attendees" shape="attendees" />
      </MemoryRouter>,
    );
    const state = container.querySelector('.loading-state');
    // The status sits in the first entry without its own block padding.
    expect(state).not.toHaveClass('py-xl');
    expect(state.closest('.attendee-index__entry')).not.toBeNull();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    await act(async () => finish());
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(container.querySelector('.attendee-index')).toBeNull();
  });
});
