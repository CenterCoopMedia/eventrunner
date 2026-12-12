import { lazy } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';

let pages = {};
let scheduleData = [];
vi.mock('../contexts/ContentContext.jsx', () => ({
  useContent: () => ({ scheduleData, speakers: [], getPage: (id) => pages[id] ?? null, getSectionBlocks: () => [] }),
}));
let eventConfig = {};
let features = {};
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig, features, theme: {} }),
}));

import PageShape from './PageShape.jsx';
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
  pages = {};
  scheduleData = [];
  eventConfig = {};
  features = {};
});

describe('PageShape', () => {
  it('titles the schedule as the page does and holds the status in its first row', () => {
    pages = { schedule: { id: 'schedule', label: 'Program', systemPage: true } };
    eventConfig = { days: [{ id: 'd1', label: 'Friday', date: '2027-03-15' }], timezone: 'America/New_York' };
    scheduleData = [{ id: 's1', dayId: 'd1', visible: true }];
    features = { sessionBookmarks: true };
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

  it('shows the status alone when the schedule has no sessions', () => {
    eventConfig = { days: [{ id: 'd1', label: 'Friday' }] };
    const { container } = draw('schedule-page');
    expect(container.querySelector('.schedule-toolbar')).toBeNull();
    expect(screen.getByTestId('status')).toBeInTheDocument();
  });

  it('keeps the speakers title rule: the client title in Spanish only', () => {
    pages = { speakers: { id: 'speakers', label: 'Ponentes invitados', systemPage: true } };
    const { unmount } = draw('speakers');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Speakers');
    unmount();
    draw('speakers', spanish);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Ponentes invitados');
  });

  it('draws an unknown speaker name as a bar, not a heading', () => {
    draw('speaker');
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByTestId('status')).toBeInTheDocument();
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
