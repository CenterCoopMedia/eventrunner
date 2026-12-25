// ContentProvider runtime behavior (ADR 0001, decision 4): snapshot-first
// rendering, published-collection overlays via fake snapshot callbacks, the
// draft read source for admin preview, and the block/page accessors.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

// Capture each collection subscription so tests can fire fake snapshots.
const { subscriptions, onScheduleSubscribed, streamAnswers, subscribeContentCollection, subscribeSpeakersPublic } = vi.hoisted(() => {
  const subscriptions = new Map();
  const onScheduleSubscribed = vi.fn();
  return {
    streamAnswers: vi.fn(() => false),
    subscriptions,
    onScheduleSubscribed,
    subscribeContentCollection: vi.fn((name, readSource, onNext, _onConfirmed, onSettled) => {
      const subscription = { readSource, onNext, onSettled };
      subscriptions.set(name, subscription);
      if (name === 'cmsSchedule') onScheduleSubscribed(subscription);
      return () => subscriptions.delete(name);
    }),
    // speakers_public is not under the publish model: no _drafts sibling,
    // no visibility clause, so its subscription takes no readSource.
    subscribeSpeakersPublic: vi.fn((onNext) => {
      subscriptions.set('speakers_public', { readSource: 'published', onNext });
      return () => subscriptions.delete('speakers_public');
    }),
  };
});

vi.mock('../lib/contentSource.js', () => ({
  streamAnswers,
  subscribeContentCollection,
  subscribeSpeakersPublic,
}));

import { ContentProvider, useContent } from './ContentContext.jsx';
import { loadSpeakerSnapshot } from '../lib/speakerSnapshot.js';
import EventConfigContext from './EventConfigContext.jsx';
import TimelineBlock from '../components/blocks/TimelineBlock.jsx';
import snapshotSiteContent from '@generated/siteContent.js';
import snapshotPages from '@generated/pagesData.js';
import snapshotScheduleData from '@generated/scheduleData.js';
import { speakers as snapshotScheduleSpeakers } from '@generated/speakersData.js';
import snapshotOrganizationsData from '@generated/organizationsData.js';
import snapshotTimelineData from '@generated/timelineData.js';

const firstSession = [...snapshotScheduleData].sort((a, b) => (a.id < b.id ? -1 : 1))[0];

function Probe() {
  const {
    source, contentSource, getBlock, getSectionBlocks, scheduleData, organizationsData, speakers,
    pages, getPage, getPublicPage,
  } = useContent();
  const heroTitle = getBlock('hero', 'title');
  return (
    <>
      <span data-testid="source">{source}</span>
      <span data-testid="content-source">{contentSource}</span>
      <span data-testid="hero-title">{heroTitle?.value ?? ''}</span>
      <span data-testid="hero-title-via-getblock">{getBlock('hero', 'title')?.value ?? ''}</span>
      <span data-testid="hero-title-seeded">{String(getBlock('hero', 'title')?.seeded ?? 'absent')}</span>
      <span data-testid="hero-title-publisher">{String(getBlock('hero', 'title')?.publishedBy ?? 'absent')}</span>
      <span data-testid="hero-block-count">{getSectionBlocks('hero').length}</span>
      <span data-testid="page-count">{pages.length}</span>
      <span data-testid="faq-page-label">{getPage('faq')?.label ?? ''}</span>
      <span data-testid="faq-public-label">{getPublicPage('/faq', {})?.label ?? ''}</span>
      <span data-testid="schedule-count">{scheduleData.length}</span>
      <span data-testid="schedule-first-title">{scheduleData[0]?.title ?? ''}</span>
      <span data-testid="organizations-count">{organizationsData.length}</span>
      <span data-testid="organizations-first-name">{organizationsData[0]?.name ?? ''}</span>
      <span data-testid="speakers-count">{speakers.length}</span>
      <span data-testid="speakers-names">{speakers.map((s) => s.displayName).join('|')}</span>
    </>
  );
}

beforeEach(() => {
  subscriptions.clear();
  onScheduleSubscribed.mockReset();
  streamAnswers.mockImplementation(() => false);
  subscribeContentCollection.mockClear();
  subscribeSpeakersPublic.mockClear();
});

describe('ContentProvider', () => {
  it('waits for the current route’s first live answers or fallbacks', () => {
    streamAnswers.mockImplementation((name) => ['cmsContent', 'cmsPages', 'cmsUpdates'].includes(name));
    function Ready() {
      const { liveDataReady, getBlock } = useContent();
      return <div role="status">{`${liveDataReady}: ${getBlock('hero', 'title')?.value}`}</div>;
    }
    const page = (pathname) => <ContentProvider pathname={pathname}><Ready /></ContentProvider>;
    const view = render(page('/'));
    expect(screen.getByRole('status')).toHaveTextContent(/^false:/);

    act(() => {
      const content = subscriptions.get('cmsContent');
      content.onNext([{ id: 'hero__title', value: 'A live title', visible: true }]);
      content.onSettled();
    });
    expect(screen.getByRole('status')).toHaveTextContent('false: A live title');
    act(() => subscriptions.get('cmsPages').onSettled());
    expect(screen.getByRole('status')).toHaveTextContent('true: A live title');

    view.rerender(page('/updates'));
    expect(screen.getByRole('status')).toHaveTextContent('false: A live title');
    act(() => subscriptions.get('cmsUpdates').onSettled());
    expect(screen.getByRole('status')).toHaveTextContent('true: A live title');
  });

  it('takes word that the copy is current as the live answer, and still shows a later edit', () => {
    streamAnswers.mockImplementation(() => true);
    function State() {
      const { isPending, liveDataReady, languageRecordsReady } = useContent();
      return <div role="status">{`${isPending('cmsContent')} ${liveDataReady} ${languageRecordsReady}`}</div>;
    }
    render(<ContentProvider pathname="/faq/none"><Probe /><State /></ContentProvider>);
    const title = screen.getByTestId('hero-title').textContent;
    expect(screen.getByRole('status')).toHaveTextContent('true false false');
    act(() => {
      for (const call of subscribeContentCollection.mock.calls) { call[5](); call[4](); }
      const [, settled, current] = subscribeSpeakersPublic.mock.calls[0];
      current();
      settled();
    });
    expect(screen.getByRole('status')).toHaveTextContent('false true true');
    expect(screen.getByTestId('content-source')).toHaveTextContent('live');
    expect(screen.getByTestId('hero-title')).toHaveTextContent(title);
    act(() => subscriptions.get('cmsContent').onNext([{ id: 'hero__title', section: 'hero', field: 'title', blockType: 'text', value: 'Edited', visible: true }]));
    expect(screen.getByTestId('hero-title')).toHaveTextContent('Edited');
  });

  it('lists the copy in document id order, the order of a live answer', () => {
    let content;
    function Order() { content = useContent(); return null; }
    render(<ContentProvider pathname="/schedule"><Order /></ContentProvider>);
    for (const [docs, copy] of [[content.scheduleData, snapshotScheduleData], [content.organizationsData, snapshotOrganizationsData]]) {
      expect(docs.map((doc) => doc.id)).toEqual(copy.map((doc) => doc.id).sort());
    }
    expect(Object.keys(content.siteContent)).toEqual(Object.keys(snapshotSiteContent).sort());
  });

  it('holds a route stream pending until its live answer arrives, and retries it', () => {
    // cmsSchedule has no live answer coming, as in the demo build.
    streamAnswers.mockImplementation((name) => name !== 'cmsSchedule');
    function Pending() {
      const { isPending, retry } = useContent();
      return (
        <>
          <span data-testid="updates">{String(isPending('cmsUpdates'))}</span>
          <span data-testid="schedule">{String(isPending('cmsSchedule'))}</span>
          <span data-testid="speakers">{String(isPending('speakers_public'))}</span>
          <button type="button" onClick={() => retry('cmsUpdates')}>Retry</button>
        </>
      );
    }
    render(<ContentProvider pathname="/updates" publicTools><Pending /></ContentProvider>);
    expect(screen.getByTestId('updates')).toHaveTextContent('true');
    // Subscribed, but no answer will come.
    expect(screen.getByTestId('schedule')).toHaveTextContent('false');
    // This route does not subscribe it.
    expect(screen.getByTestId('speakers')).toHaveTextContent('false');

    const first = subscriptions.get('cmsUpdates');
    act(() => screen.getByRole('button', { name: 'Retry' }).click());
    expect(subscriptions.get('cmsUpdates')).not.toBe(first);
    expect(screen.getByTestId('updates')).toHaveTextContent('true');

    // An empty answer is an answer.
    act(() => subscriptions.get('cmsUpdates').onNext([]));
    expect(screen.getByTestId('updates')).toHaveTextContent('false');
  });

  it('reads the live schedule for a home page that lists what is on, while the event runs (issue 2379)', () => {
    render(<ContentProvider pathname="/" publicTools={false} eventRunning><Probe /></ContentProvider>);
    act(() => subscriptions.get('cmsPages').onNext([{ id: 'home', path: '/', visible: true, sections: [], showNow: true }]));
    expect(subscriptions.has('cmsSchedule')).toBe(true);
  });

  it('does not read the live schedule for a home page with the switch off or before the event', () => {
    const view = (eventRunning) => <ContentProvider pathname="/" publicTools={false} eventRunning={eventRunning}><Probe /></ContentProvider>;
    const { rerender } = render(view(false));
    act(() => subscriptions.get('cmsPages').onNext([{ id: 'home', path: '/', visible: true, sections: [], showNow: true }]));
    expect(subscriptions.has('cmsSchedule')).toBe(false);
    act(() => subscriptions.get('cmsPages').onNext([{ id: 'home', path: '/', visible: true, sections: [] }]));
    rerender(view(true));
    expect(subscriptions.has('cmsSchedule')).toBe(false);
  });

  it('reads the schedule and speakers for the home figures, and an old copy waits for the schedule only (issue 2055)', () => {
    streamAnswers.mockImplementation(() => true);
    function Ready() {
      return <span data-testid="ready">{String(useContent().liveDataReady)}</span>;
    }
    const view = (pathname) => <ContentProvider pathname={pathname} publicTools={false} homeFigures><Ready /></ContentProvider>;
    const other = render(view('/sponsors'));
    expect(subscriptions.has('speakers_public')).toBe(false);
    other.unmount();
    render(view('/'));
    act(() => subscriptions.get('cmsPages').onNext([{ id: 'home', path: '/', visible: true, sections: [] }]));
    expect(subscriptions.has('cmsSchedule')).toBe(true);
    expect(subscriptions.has('speakers_public')).toBe(true);
    for (const name of ['cmsContent', 'cmsPages', 'cmsOrganizations', 'cmsTimeline']) act(() => subscriptions.get(name).onSettled?.());
    expect(screen.getByTestId('ready')).toHaveTextContent('false');
    act(() => subscriptions.get('cmsSchedule').onSettled?.());
    expect(screen.getByTestId('ready')).toHaveTextContent('true');
  });

  it('adds new route streams once, keeps them on return, and receives a publish without a reload', () => {
    const view = (pathname) => <ContentProvider pathname={pathname} publicTools={false}><Probe /></ContentProvider>;
    const { rerender, unmount } = render(view('/'));
    expect([...subscriptions.keys()].sort()).toEqual(['cmsContent', 'cmsOrganizations', 'cmsPages', 'cmsTimeline']);
    const original = new Map(subscriptions);
    rerender(view('/schedule'));
    expect(subscriptions.size).toBe(6);
    for (const [name, listener] of original) expect(subscriptions.get(name)).toBe(listener);
    const schedule = subscriptions.get('cmsSchedule');
    rerender(view('/'));
    rerender(view('/schedule'));
    expect(subscriptions.get('cmsSchedule')).toBe(schedule);
    expect(subscribeContentCollection.mock.calls.filter(([name]) => name === 'cmsSchedule')).toHaveLength(1);
    expect(subscribeSpeakersPublic).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('schedule-first-title')).toHaveTextContent(firstSession.title);
    act(() => schedule.onNext([{ id: 'published-now', title: 'Published while this page is open', visible: true }]));
    expect(screen.getByTestId('schedule-first-title')).toHaveTextContent('Published while this page is open');
    act(() => schedule.onNext([]));
    expect(screen.getByTestId('schedule-count')).toHaveTextContent('0');
    unmount();
    expect(subscriptions.size).toBe(0);
  });

  it('activates the public schedule stream when the existing tool feature becomes enabled', () => {
    const view = (publicTools) => <ContentProvider pathname="/signin" publicTools={publicTools}><Probe /></ContentProvider>;
    const { rerender } = render(view(false));
    expect(subscriptions.has('cmsSchedule')).toBe(false);
    rerender(view(true));
    const schedule = subscriptions.get('cmsSchedule');
    expect(schedule).toBeDefined();
    rerender(view(false));
    expect(subscriptions.get('cmsSchedule')).toBe(schedule);
  });

  it('keeps Timeline links in sync with the public schedule and pages', async () => {
    render(
      <MemoryRouter>
        <EventConfigContext.Provider value={{ features: { schedule: true } }}>
          <ContentProvider pathname="/" publicTools={false}>
            <TimelineBlock />
          </ContentProvider>
        </EventConfigContext.Provider>
      </MemoryRouter>,
    );
    expect(subscriptions.has('cmsSchedule')).toBe(false);
    const scheduleSubscribed = Promise.withResolvers();
    onScheduleSubscribed.mockImplementationOnce(scheduleSubscribed.resolve);
    act(() => {
      subscriptions.get('cmsPages').onNext([
        { id: 'archive', path: '/archive', visible: true },
        { id: 'hidden', path: '/hidden', visible: false },
      ]);
      subscriptions.get('cmsTimeline').onNext([
        { year: 2021, title: 'Published session', url: '/schedule/linked?lang=es#session-materials' },
        { year: 2022, title: 'Deleted session', url: '/schedule/deleted' },
        { year: 2023, title: 'Invalid schedule path', url: '/schedule/linked/extra' },
        { year: 2024, title: 'Event archive', url: '/archive' },
        { year: 2025, title: 'Hidden archive', url: '/hidden' },
        { year: 2026, title: 'Past event website', url: 'https://example.org/edition' },
        { year: 2026, title: 'Personal schedule', url: '/schedule/mine' },
        { year: 2026, title: 'Full schedule', url: '/schedule' },
      ]);
    });
    expect(await screen.findByRole('link', { name: 'Full schedule' })).toHaveAttribute('href', '/schedule');
    const schedule = await scheduleSubscribed.promise;
    act(() => schedule.onNext([{ id: 'linked', visible: true }]));
    const link = await screen.findByRole('link', { name: 'Published session' });
    expect(link).toHaveAttribute('href', '/schedule/linked?lang=es#session-materials');
    expect(screen.getByRole('link', { name: 'Event archive' })).toHaveAttribute('href', '/archive');
    expect(screen.getByRole('link', { name: /Past event website/ })).toHaveAttribute('href', 'https://example.org/edition');
    for (const name of ['Deleted session', 'Invalid schedule path', 'Hidden archive', 'Personal schedule']) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
      expect(screen.queryByRole('link', { name })).toBeNull();
    }
    act(() => schedule.onNext([]));
    expect(screen.getByRole('heading', { name: 'Published session' })).toBeInTheDocument();
    expect(link).not.toBeInTheDocument();
  });

  it('loads entries for a placed Timeline block on a known route and hides the empty section', () => {
    function Editions() {
      const { getSectionBlocks } = useContent();
      if (!getSectionBlocks('past-editions').length) return null;
      return <section aria-label="Past editions"><TimelineBlock /></section>;
    }
    render(
      <MemoryRouter initialEntries={['/schedule']}>
        <ContentProvider pathname="/schedule" publicTools={false}>
          <Editions />
        </ContentProvider>
      </MemoryRouter>,
    );
    expect(subscriptions.has('cmsTimeline')).toBe(false);
    act(() => {
      subscriptions.get('cmsPages').onNext([{ id: 'schedule', path: '/schedule', visible: true, sections: [{ id: 'past-editions' }] }]);
      subscriptions.get('cmsContent').onNext([{ id: 'past-editions__timeline', section: 'past-editions', blockType: 'timeline', visible: true }]);
    });
    const listener = subscriptions.get('cmsTimeline');
    act(() => listener.onNext([]));
    expect(screen.queryByRole('region', { name: 'Past editions' })).toBeNull();
    act(() => listener.onNext([{ id: 'new-edition', year: 2025, title: 'A new edition', visible: true }]));
    expect(screen.getByRole('heading', { name: 'A new edition' })).toBeInTheDocument();
    act(() => listener.onNext([{ id: 'new-edition', year: 2025, title: 'A new edition', visible: false }]));
    expect(screen.queryByRole('region', { name: 'Past editions' })).toBeNull();
    expect(subscriptions.get('cmsTimeline')).toBe(listener);
  });

  it('rebinds the session streams on a source change and ignores stopped draft callbacks', () => {
    const rendered = [];
    function SourceProbe() {
      const { readSource, scheduleData } = useContent();
      rendered.push({ readSource, title: scheduleData[0]?.title });
      return <Probe />;
    }
    const view = (readSource) => (
      <ContentProvider pathname="/schedule" search={readSource === 'draft' ? '?preview=1' : ''} readSource={readSource} publicTools={false}>
        <SourceProbe />
      </ContentProvider>
    );
    const { rerender } = render(view('draft'));
    expect(subscriptions.size).toBe(7);
    const draft = new Map(subscriptions);
    act(() => draft.get('cmsSchedule').onNext([{ id: 'private', title: 'Private draft', visible: true }]));
    const afterDraft = rendered.length;
    rerender(view('published'));
    expect(subscriptions.size).toBe(7);
    expect(rendered.slice(afterDraft).some(({ title }) => title === 'Private draft')).toBe(false);
    for (const [name, listener] of subscriptions) {
      expect(listener).not.toBe(draft.get(name));
      expect(listener.readSource).toBe('published');
    }
    act(() => draft.get('cmsSchedule').onNext([{ id: 'late', title: 'Late private draft', visible: true }]));
    expect(screen.getByTestId('schedule-first-title')).toHaveTextContent(firstSession.title);
    act(() => subscriptions.get('cmsSchedule').onNext([{ id: 'public', title: 'Current public program', visible: true }]));
    expect(screen.getByTestId('schedule-first-title')).toHaveTextContent('Current public program');
  });

  it('reports content readiness only after the content listener delivers', () => {
    const { rerender } = render(<ContentProvider><Probe /></ContentProvider>);
    expect(screen.getByTestId('content-source')).toHaveTextContent('snapshot');

    act(() => subscriptions.get('cmsPages').onNext([]));
    expect(screen.getByTestId('source')).toHaveTextContent('live');
    expect(screen.getByTestId('content-source')).toHaveTextContent('snapshot');

    act(() => subscriptions.get('cmsContent').onNext([]));
    expect(screen.getByTestId('content-source')).toHaveTextContent('live');

    rerender(<ContentProvider readSource="draft"><Probe /></ContentProvider>);
    expect(screen.getByTestId('content-source')).toHaveTextContent('snapshot');
  });

  it('serves the snapshot first and subscribes to the runtime collections', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    expect(screen.getByTestId('source')).toHaveTextContent('snapshot');
    expect(screen.getByTestId('hero-title')).toHaveTextContent(
      snapshotSiteContent.hero__title.value,
    );
    expect(screen.getByTestId('page-count')).toHaveTextContent(
      String(snapshotPages.length),
    );
    expect([...subscriptions.keys()].sort()).toEqual([
      'cmsContent',
      'cmsOrganizations',
      'cmsPages',
      'cmsSchedule',
      'cmsTimeline',
      'cmsUpdates',
      'speakers_public',
    ]);
    for (const { readSource } of subscriptions.values()) {
      expect(readSource).toBe('published');
    }
    expect(screen.getByTestId('schedule-count')).toHaveTextContent(
      String(snapshotScheduleData.length),
    );
    expect(screen.getByTestId('organizations-count')).toHaveTextContent(
      String(snapshotOrganizationsData.length),
    );
  });

  it("readSource 'draft' points subscriptions at the draft revision", () => {
    render(
      <ContentProvider readSource="draft">
        <Probe />
      </ContentProvider>,
    );
    for (const [name, { readSource }] of subscriptions.entries()) {
      // speakers_public has no draft revision to preview — the canonical
      // speaker record is not under the publish model (ADR 0001, decision 8) — so its
      // subscription is the same in either mode.
      expect(readSource).toBe(name === 'speakers_public' ? 'published' : 'draft');
    }
  });

  // Without a runtime subscription the directory sat on the deploy-time
  // snapshot forever: a speaker added, edited, or removed after the last
  // build would never appear or disappear.
  it('overlays a live speakers_public set wholesale, sorted by display name', async () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    // A speaker route loads the snapshot beside its page (routes.jsx).
    await act(() => loadSpeakerSnapshot());
    expect(screen.getByTestId('speakers-count')).toHaveTextContent(
      String(snapshotScheduleSpeakers.length),
    );

    act(() => {
      subscriptions.get('speakers_public').onNext([
        { id: 'b', displayName: 'Zoe Last', jobTitle: '', organization: '', bio: '' },
        { id: 'a', displayName: 'Ada First', jobTitle: '', organization: '', bio: '' },
      ]);
    });

    expect(screen.getByTestId('source')).toHaveTextContent('live');
    expect(screen.getByTestId('speakers-count')).toHaveTextContent('2');
    expect(screen.getByTestId('speakers-names')).toHaveTextContent('Ada First|Zoe Last');
  });

  it('empties the directory when the live speaker set is empty', () => {
    // An empty live result is a real answer — every speaker removed or
    // unapproved — and must not fall back to stale snapshot speakers.
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('speakers_public').onNext([]);
    });
    expect(screen.getByTestId('speakers-count')).toHaveTextContent('0');
  });

  it('keeps the snapshot speakers while no live result has arrived', async () => {
    // Fail soft: a rules-denied or still-connecting listener never reports,
    // so the committed snapshot keeps rendering.
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    await act(() => loadSpeakerSnapshot());
    expect(screen.getByTestId('speakers-count')).toHaveTextContent(
      String(snapshotScheduleSpeakers.length),
    );
    expect(screen.getByTestId('source')).toHaveTextContent('snapshot');
  });

  it('drops a speaker whose rendered fields are not renderable', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('speakers_public').onNext([
        { id: 'ok', displayName: 'Fine Person', jobTitle: '', organization: '', bio: '' },
        { id: 'bad', displayName: { unexpected: true }, jobTitle: '', organization: '', bio: '' },
      ]);
    });
    expect(screen.getByTestId('speakers-count')).toHaveTextContent('1');
    expect(screen.getByTestId('speakers-names')).toHaveTextContent('Fine Person');
  });

  it('overlays a live published cmsContent set wholesale', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('cmsContent').onNext([
        {
          id: 'hero__title',
          section: 'hero',
          field: 'title',
          blockType: 'text',
          value: 'Live headline',
          visible: true,
          order: 0,
        },
      ]);
    });
    expect(screen.getByTestId('source')).toHaveTextContent('live');
    expect(screen.getByTestId('hero-title')).toHaveTextContent('Live headline');
    // Wholesale replace: the snapshot's other hero blocks are gone.
    expect(screen.getByTestId('hero-block-count')).toHaveTextContent('1');
  });

  it('leaves a switched-off section and its blocks out of a draft preview', () => {
    function SectionProbe() {
      const { getPage } = useContent();
      return <span data-testid="faq-sections">{(getPage('faq')?.sections ?? []).map((section) => section.id).join('|')}</span>;
    }
    render(
      <ContentProvider readSource="draft">
        <Probe />
        <SectionProbe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('cmsPages').onNext([{
        id: 'faq', label: 'FAQ', path: '/faq', visible: true, order: 1,
        sections: [{ id: 'hero', label: 'Not yet', visible: false }, { id: 'questions', label: 'Questions' }],
      }]);
      subscriptions.get('cmsContent').onNext([
        { id: 'hero__title', section: 'hero', field: 'title', blockType: 'text', value: 'Secret', visible: true, order: 0 },
      ]);
    });
    expect(screen.getByTestId('faq-sections')).toHaveTextContent(/^questions$/);
    expect(screen.getByTestId('hero-title')).toHaveTextContent('');
    expect(screen.getByTestId('hero-block-count')).toHaveTextContent('0');
  });

  it('reads a live block’s seeded flag by who published it, and drops the publisher', () => {
    // The live listener hands the page raw documents. A deployment from
    // before the CMS cleared the flag on edit holds edited blocks that still
    // say seeded: true; the operator's publish decides (shared/seed).
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    const block = {
      id: 'hero__title', section: 'hero', field: 'title', blockType: 'text',
      value: 'Our real headline', visible: true, order: 0, seeded: true,
    };
    act(() => {
      subscriptions.get('cmsContent').onNext([{ ...block, publishedBy: 'admin-uid' }]);
    });
    expect(screen.getByTestId('hero-title-seeded')).toHaveTextContent('absent');
    expect(screen.getByTestId('hero-title-publisher')).toHaveTextContent('absent');
    act(() => {
      subscriptions.get('cmsContent').onNext([{ ...block, publishedBy: 'init-event-script' }]);
    });
    expect(screen.getByTestId('hero-title-seeded')).toHaveTextContent('true');
  });

  it('keeps the snapshot before any live result has arrived (pre-connection null)', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    // No onNext fired yet for any collection — overlay slots are still null,
    // so the snapshot stands (fail soft: nothing has connected yet).
    expect(screen.getByTestId('source')).toHaveTextContent('snapshot');
    expect(screen.getByTestId('hero-title')).toHaveTextContent(
      snapshotSiteContent.hero__title.value,
    );
    expect(screen.getByTestId('schedule-count')).toHaveTextContent(
      String(snapshotScheduleData.length),
    );
    expect(screen.getByTestId('organizations-count')).toHaveTextContent(
      String(snapshotOrganizationsData.length),
    );
  });

  it('empties out when a live result reports zero docs — an empty publish replaces the snapshot, it does not fall back to it', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('cmsContent').onNext([]);
      subscriptions.get('cmsPages').onNext([]);
      subscriptions.get('cmsSchedule').onNext([]);
      subscriptions.get('cmsOrganizations').onNext([]);
    });
    // A live result arrived (even though it's empty) — that's authoritative,
    // not a signal to keep showing stale snapshot content.
    expect(screen.getByTestId('source')).toHaveTextContent('live');
    expect(screen.getByTestId('hero-title')).toHaveTextContent('');
    expect(screen.getByTestId('page-count')).toHaveTextContent('0');
    expect(screen.getByTestId('schedule-count')).toHaveTextContent('0');
    expect(screen.getByTestId('organizations-count')).toHaveTextContent('0');
  });

  it('a listener error leaves last-known values in charge, not the snapshot, once live data was already showing', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('cmsSchedule').onNext([
        {
          id: 'live-session',
          dayId: 'day-1',
          startTime: '09:00',
          endTime: '09:30',
          title: 'Live-published session',
          visible: true,
          order: 0,
        },
      ]);
    });
    // subscribeContentCollection never calls onNext on error (contentSource.js
    // fails soft internally) — simulate that by simply not firing onNext
    // again. The overlay slot keeps its last value, so nothing resets.
    expect(screen.getByTestId('source')).toHaveTextContent('live');
    expect(screen.getByTestId('schedule-count')).toHaveTextContent('1');
    expect(screen.getByTestId('schedule-first-title')).toHaveTextContent(
      'Live-published session',
    );
  });

  it('overlays a live published cmsSchedule set wholesale', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('cmsSchedule').onNext([
        {
          id: 'live-session',
          dayId: 'day-1',
          startTime: '09:00',
          endTime: '09:30',
          title: 'Live-published session',
          visible: true,
          order: 0,
        },
      ]);
    });
    expect(screen.getByTestId('source')).toHaveTextContent('live');
    expect(screen.getByTestId('schedule-count')).toHaveTextContent('1');
    expect(screen.getByTestId('schedule-first-title')).toHaveTextContent(
      'Live-published session',
    );
  });

  it('overlays a live published cmsOrganizations set wholesale', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('cmsOrganizations').onNext([
        {
          id: 'live-org',
          name: 'Live-published organization',
          tier: 'presenting',
          visible: true,
          order: 0,
        },
      ]);
    });
    expect(screen.getByTestId('source')).toHaveTextContent('live');
    expect(screen.getByTestId('organizations-count')).toHaveTextContent('1');
    expect(screen.getByTestId('organizations-first-name')).toHaveTextContent(
      'Live-published organization',
    );
  });

  it('drops a live cmsOrganizations doc with a non-primitive renderable field, keeping the rest wholesale', () => {
    // Regression test: the generic content writer (functions/src/cms/
    // content.cjs) now refuses a non-text name at the save (issue #192),
    // but a script or the console can still store e.g.
    // name: { unexpected: true }, so this drop is kept as the second layer.
    // Sponsors.jsx renders name/tier/description directly as JSX children —
    // an object there would make React throw and blank the whole route the
    // moment this listener fires. The malformed doc must be dropped, not
    // rendered, while a same-batch valid doc still comes through.
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('cmsOrganizations').onNext([
        {
          id: 'malformed-org',
          name: { unexpected: true },
          tier: 'presenting',
          visible: true,
          order: 0,
        },
        {
          id: 'valid-org',
          name: 'Valid organization',
          tier: 'supporting',
          visible: true,
          order: 1,
        },
      ]);
    });
    expect(screen.getByTestId('source')).toHaveTextContent('live');
    expect(screen.getByTestId('organizations-count')).toHaveTextContent('1');
    expect(screen.getByTestId('organizations-first-name')).toHaveTextContent(
      'Valid organization',
    );
  });

  it('drops a live cmsOrganizations doc whose tier or description is a non-primitive value', () => {
    // The save refuses these too (issue #192); this guards what reaches the
    // collection without passing through it.
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('cmsOrganizations').onNext([
        { id: 'bad-tier', name: 'Bad tier org', tier: ['not', 'a', 'string'], visible: true },
        {
          id: 'bad-description',
          name: 'Bad description org',
          description: { unexpected: true },
          visible: true,
        },
      ]);
    });
    expect(screen.getByTestId('organizations-count')).toHaveTextContent('0');
  });

  it('a cmsOrganizations listener error leaves last-known values in charge, not the snapshot, once live data was already showing', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('cmsOrganizations').onNext([
        {
          id: 'live-org',
          name: 'Live-published organization',
          tier: 'presenting',
          visible: true,
          order: 0,
        },
      ]);
    });
    // subscribeContentCollection never calls onNext on error (contentSource.js
    // fails soft internally) — simulate that by simply not firing onNext
    // again. The overlay slot keeps its last value, so nothing resets.
    expect(screen.getByTestId('source')).toHaveTextContent('live');
    expect(screen.getByTestId('organizations-count')).toHaveTextContent('1');
    expect(screen.getByTestId('organizations-first-name')).toHaveTextContent(
      'Live-published organization',
    );
  });

  // cmsTimeline (issue #194): the home page's History section lists these,
  // so the snapshot is served on first paint and a live set replaces it.
  describe('cmsTimeline', () => {
    function TimelineProbe() {
      const { timeline, source } = useContent();
      return (
        <>
          <span data-testid="timeline-source">{source}</span>
          <span data-testid="timeline-ids">{timeline.map((entry) => entry.id).join('|') || 'empty'}</span>
        </>
      );
    }

    const renderTimeline = (props = {}) =>
      render(
        <ContentProvider {...props}>
          <TimelineProbe />
        </ContentProvider>,
      );
    const entry = (id, year, title, extra = {}) => ({ id, year, title, description: null, visible: true, ...extra });

    it('serves the historical demo’s empty snapshot before the listener reports', () => {
      renderTimeline();
      expect(snapshotTimelineData).toEqual([]);
      expect(screen.getByTestId('timeline-ids')).toHaveTextContent(/^empty$/);
      expect(screen.getByTestId('timeline-source')).toHaveTextContent('snapshot');
      expect(subscriptions.get('cmsTimeline').readSource).toBe('published');
    });

    it('replaces the snapshot wholesale with a live set, sorted, and turns the source live', () => {
      renderTimeline();
      act(() => {
        subscriptions.get('cmsTimeline').onNext([entry('b', 2025, 'Second'), entry('a', 2019, 'First')]);
      });
      expect(screen.getByTestId('timeline-source')).toHaveTextContent('live');
      expect(screen.getByTestId('timeline-ids')).toHaveTextContent(/^a\|b$/);
    });

    it('empties the list when the live set is empty: the published set is the truth', () => {
      renderTimeline();
      act(() => {
        subscriptions.get('cmsTimeline').onNext([]);
      });
      expect(screen.getByTestId('timeline-ids')).toHaveTextContent('empty');
    });

    it('a listener error leaves the last live set in charge, not the snapshot', () => {
      renderTimeline();
      act(() => {
        subscriptions.get('cmsTimeline').onNext([entry('a', 2019, 'First')]);
      });
      // subscribeContentCollection never calls onNext on error (it fails soft
      // and retries), so the slot keeps its value.
      expect(screen.getByTestId('timeline-ids')).toHaveTextContent(/^a$/);
    });

    it('orders one year by title, then by id', () => {
      renderTimeline();
      act(() => {
        subscriptions.get('cmsTimeline').onNext([
          entry('z', 2024, 'Beta'),
          entry('y', 2024, 'Alpha'),
          entry('x', 2024, 'Alpha'),
          entry('w', 2020, 'Zeta'),
        ]);
      });
      expect(screen.getByTestId('timeline-ids')).toHaveTextContent(/^w\|x\|y\|z$/);
    });

    it('drops an entry the page cannot draw, and keeps the rest', () => {
      renderTimeline();
      act(() => {
        subscriptions.get('cmsTimeline').onNext([
          entry('ok', 2024, 'Kept'),
          entry('title-object', 2024, { text: 'x' }),
          entry('title-blank', 2024, '   '),
          entry('year-string', '2024', 'Year as text'),
          entry('year-fraction', 2024.5, 'Half a year'),
          entry('description-object', 2024, 'Description object', { description: { html: '<b>x</b>' } }),
          entry('hidden', 2024, 'Hidden', { visible: false }),
        ]);
      });
      expect(screen.getByTestId('timeline-ids')).toHaveTextContent(/^ok$/);
    });

    it('points the timeline listener at the drafts in preview', () => {
      renderTimeline({ readSource: 'draft' });
      expect(subscriptions.get('cmsTimeline').readSource).toBe('draft');
    });
  });

  it('hides blocks and pages marked visible: false', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    act(() => {
      subscriptions.get('cmsContent').onNext([
        {
          id: 'hero__title',
          section: 'hero',
          field: 'title',
          blockType: 'text',
          value: 'Hidden headline',
          visible: false,
          order: 0,
        },
      ]);
      subscriptions.get('cmsPages').onNext([
        { id: 'faq', label: 'Hidden page', path: '/faq', visible: false, systemPage: false, order: 0, sections: [] },
      ]);
    });
    expect(screen.getByTestId('hero-title')).toHaveTextContent('');
    expect(screen.getByTestId('hero-block-count')).toHaveTextContent('0');
    expect(screen.getByTestId('faq-page-label')).toHaveTextContent('');
  });

  it('serves a page to a reader only when it says it is visible', () => {
    // The route lookup and the navigation now answer the same question the
    // same way (shared/page isPublicPage): a page that is not linked
    // anywhere must not still open when its address is typed. `visible`
    // absent is the case that used to slip through — the old read was
    // `visible !== false`, so a document mid-write, hand-written straight
    // into Firestore, or older than the field, was unlinked and reachable.
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    const faq = snapshotPages.find((p) => p.id === 'faq');
    expect(screen.getByTestId('faq-public-label')).toHaveTextContent(faq.label);

    const { visible, ...noVisibleField } = faq;
    expect(visible).toBe(true);
    act(() => {
      subscriptions.get('cmsPages').onNext([noVisibleField]);
    });
    expect(screen.getByTestId('faq-public-label')).toHaveTextContent('');

    act(() => {
      subscriptions.get('cmsPages').onNext([{ ...faq, visible: false }]);
    });
    expect(screen.getByTestId('faq-public-label')).toHaveTextContent('');

    act(() => {
      subscriptions.get('cmsPages').onNext([{ ...faq, visible: true }]);
    });
    expect(screen.getByTestId('faq-public-label')).toHaveTextContent(faq.label);
  });

  it('resolves pages by id or path via getPage', () => {
    render(
      <ContentProvider>
        <Probe />
      </ContentProvider>,
    );
    const faq = snapshotPages.find((p) => p.id === 'faq');
    expect(screen.getByTestId('faq-page-label')).toHaveTextContent(faq.label);
  });
});
