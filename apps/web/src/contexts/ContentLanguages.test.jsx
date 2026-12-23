import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { BrowserRouter, HashRouter } from 'react-router';
import { resolveContentVariant } from 'shared/contentLanguages';

const { config, collections } = vi.hoisted(() => ({ config: new Map(), collections: new Map() }));
vi.mock('../lib/configSource.js', () => ({ subscribeConfigDoc: (id, next) => {
  config.set(id, next); return () => config.delete(id);
} }));
vi.mock('../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: (name, _source, next) => { collections.set(name, next); return () => collections.delete(name); },
  subscribeSpeakersPublic: () => () => {},
}));
const fetchEventList = vi.fn();
vi.mock('../lib/organizerEvents.js', () => ({ fetchEventList: (...args) => fetchEventList(...args) }));
vi.mock('@generated/eventConfig.js', async (original) => {
  const data = await original();
  return { ...data, eventConfig: { ...data.eventConfig, contentLanguages: { default: 'es', available: ['en', 'es'] } } };
});
vi.mock('@generated/siteContent.js', () => ({ default: {
  hero__title: { section: 'hero', field: 'title', blockType: 'text', value: 'Welcome', visible: true,
    translations: { es: { value: 'Bienvenidos' } } },
} }));
vi.mock('@generated/pagesData.js', () => ({ default: [
  { id: 'visit', label: 'Visit', path: '/visit', sections: [], visible: true, translations: { es: { label: 'Visita' } } },
] }));
vi.mock('@generated/scheduleData.js', () => ({ default: [
  { id: 'talk', title: 'A talk', description: 'About the talk', visible: true,
    translations: { es: { title: 'Una charla', description: 'Sobre la charla' } } },
], speakers: [] }));

import { EventConfigProvider, useEventConfig } from './EventConfigContext.jsx';
import { ContentProvider, useContent } from './ContentContext.jsx';
import { PublicLanguageProvider, usePublicContent } from './PublicLanguageProvider.jsx';
import { usePublicLanguage } from './PublicLanguageContext.jsx';
import SectionBlocks from '../components/blocks/SectionBlocks.jsx';

function Probe() {
  const { eventConfig } = useEventConfig();
  const { getBlock, getPage, scheduleData } = useContent();
  const units = [['block', getBlock('hero', 'title')], ['page', getPage('visit')], ['session', scheduleData[0]]];
  return <>{units.map(([kind, record]) => {
    const result = resolveContentVariant(record, kind, 'es', eventConfig);
    return <output key={kind} data-testid={kind}>{JSON.stringify({ language: result.language,
      text: result.value?.value ?? result.value?.label ?? result.value?.title })}</output>;
  })}</>;
}

beforeEach(() => {
  config.clear();
  collections.clear();
  localStorage.clear();
  vi.stubGlobal('scrollTo', vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

it('newer live records without Spanish replace older translated snapshots for every paired record kind', () => {
  render(<EventConfigProvider><ContentProvider pathname="/schedule" publicTools={false}><Probe /></ContentProvider></EventConfigProvider>);
  for (const kind of ['block', 'page', 'session']) expect(screen.getByTestId(kind).textContent).toContain('"language":"es"');
  act(() => {
    collections.get('cmsContent')([{ id: 'hero__title', section: 'hero', field: 'title', blockType: 'text', value: 'New welcome', visible: true }]);
    collections.get('cmsPages')([{ id: 'visit', label: 'New visit', path: '/visit', sections: [], visible: true }]);
    collections.get('cmsSchedule')([{ id: 'talk', title: 'New talk', description: 'New description', visible: true }]);
  });
  for (const kind of ['block', 'page', 'session']) expect(screen.getByTestId(kind).textContent).toContain('"language":"en"');
  expect(screen.getByTestId('block')).toHaveTextContent('New welcome');
  expect(screen.getByTestId('page')).toHaveTextContent('New visit');
  expect(screen.getByTestId('session')).toHaveTextContent('New talk');
});

it('a removed event locale is not revived by an older snapshot language configuration', () => {
  render(<EventConfigProvider><ContentProvider pathname="/schedule" publicTools={false}><Probe /></ContentProvider></EventConfigProvider>);
  expect(screen.getByTestId('block').textContent).toContain('"language":"es"');
  act(() => config.get('event')({ name: 'English event' }));
  for (const kind of ['block', 'page', 'session']) expect(screen.getByTestId(kind).textContent).toContain('"language":"en"');
});

function ReaderProbe() {
  const { getSectionBlocks } = usePublicContent();
  const source = useContent();
  return <>
    <SectionBlocks blocks={getSectionBlocks('links')} />
    <output data-testid="source-label">{source.getBlock('links', 'visit')?.label}</output>
  </>;
}

it.each([
  ['browser', BrowserRouter, '/visit?lang=es', '/schedule?day=one&lang=es#morning'],
  ['hash', HashRouter, '/#/visit?lang=es', '#/schedule?day=one&lang=es#morning'],
])('keeps safe query-bearing CMS links in the %s router and leaves source copy intact', async (_name, Router, entry, expected) => {
  window.history.replaceState(null, '', entry);
  render(<Router><EventConfigProvider><ContentProvider pathname="/schedule">
    <PublicLanguageProvider><ReaderProbe /></PublicLanguageProvider>
  </ContentProvider></EventConfigProvider></Router>);
  act(() => {
    config.get('event')({ contentLanguages: { default: 'en', available: ['en', 'es'] } });
    collections.get('cmsContent')([
      { id: 'links__visit', field: 'visit', section: 'links', blockType: 'cta',
        label: 'Visit', url: '/schedule?day=one#morning', translations: { es: { label: 'Visitar' } } },
      { id: 'links__room', field: 'room', section: 'links', blockType: 'link_group',
        label: 'Find the room', url: '/schedule?day=one#morning' },
      { id: 'links__prose', field: 'prose', section: 'links', blockType: 'richtext',
        value: '<p><a href="/schedule?day=one#morning">Read more</a></p>' },
    ]);
  });
  expect(await screen.findByRole('link', { name: 'Visitar' })).toHaveAttribute('href', expected);
  expect(await screen.findByRole('link', { name: 'Find the room' })).toHaveAttribute('href', expected);
  expect(await screen.findByRole('link', { name: 'Read more' })).toHaveAttribute('href', expected);
  expect(screen.getByTestId('source-label')).toHaveTextContent('Visit');
});

// An account page comes from one English shell, so only its address asks for Spanish.
// A speaker page on a Spanish-first site is served as English for its record
// text, and names the language of its own words apart.
it.each([
  ['served in Spanish', 'es', '/schedule?lang=es'],
  ['from the English shell, with lang=es in its address', 'en', '/schedule?lang=es'],
  ['served as English record text with Spanish page words', 'en', '/schedule', 'es'],
])('a page %s draws nothing in English first (issue 2225)', async (_page, servedLang, address, pageLanguage) => {
  const drawn = [];
  function Words() {
    const { text } = usePublicLanguage();
    drawn.push(text('Search', 'Buscar'));
    return <p>{text('Search', 'Buscar')}</p>;
  }
  const show = () => render(<BrowserRouter><EventConfigProvider><ContentProvider pathname="/schedule">
    <PublicLanguageProvider><Words /></PublicLanguageProvider>
  </ContentProvider></EventConfigProvider></BrowserRouter>);
  history.replaceState(null, '', address);
  document.documentElement.lang = servedLang;
  if (pageLanguage) document.documentElement.dataset.pageLanguage = pageLanguage;
  try {
    show();
    expect(await screen.findByText('Buscar')).toBeInTheDocument();
    expect(drawn).not.toContain('Search');
  } finally {
    document.documentElement.lang = 'en';
    delete document.documentElement.dataset.pageLanguage;
    history.replaceState(null, '', '/');
  }
});

describe('the first visit of a Spanish browser to a site with small events (issue 2479)', () => {
  const list = (translations) => ({ flagship: null, upcoming: [{ id: 'clinic', title: 'Data clinic', translations }], past: [] });
  const saved = () => Object.entries(localStorage).filter(([key]) => key.startsWith('eventrunner:language:')).map(([, value]) => value);

  function Language() {
    const { language, available, localize } = usePublicLanguage();
    return <><output data-testid="language">{language}</output>{available.length > 1 ? <a href={localize('/events')}>Events</a> : null}</>;
  }

  /** The site offers Spanish, and none of its pages, blocks or sessions has any. */
  function visit(features = { events: true }) {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('es-MX');
    history.replaceState(null, '', '/');
    render(<BrowserRouter><EventConfigProvider><ContentProvider pathname="/">
      <PublicLanguageProvider><Language /></PublicLanguageProvider>
    </ContentProvider></EventConfigProvider></BrowserRouter>);
    act(() => {
      config.get('event')({ contentLanguages: { default: 'en', available: ['en', 'es'] } });
      config.get('features')(features);
      collections.get('cmsPages')([]);
      collections.get('cmsContent')([]);
      collections.get('cmsSchedule')?.([]);
    });
  }

  beforeEach(() => { fetchEventList.mockReset(); });
  afterEach(() => { vi.restoreAllMocks(); history.replaceState(null, '', '/'); });

  it('starts in Spanish when an event has a Spanish title', async () => {
    fetchEventList.mockResolvedValue(list({ es: { title: 'Taller de datos' } }));
    visit();
    await waitFor(() => expect(screen.getByTestId('language')).toHaveTextContent('es'));
    expect(saved()).toEqual(['es']);
    expect(fetchEventList).toHaveBeenCalledTimes(1);
  });

  it('starts in the site language when no event has one', async () => {
    fetchEventList.mockResolvedValue(list({ es: {} }));
    visit();
    await waitFor(() => expect(saved()).toEqual(['en']));
    expect(screen.getByTestId('language')).toHaveTextContent('en');
  });

  it('remembers nothing when the list did not load, so the next visit asks again', async () => {
    fetchEventList.mockRejectedValue(new Error('offline'));
    visit();
    // The page is ready in the site's language, and no address holds that choice.
    expect(await screen.findByRole('link', { name: 'Events' })).toHaveAttribute('href', '/events');
    expect(screen.getByTestId('language')).toHaveTextContent('en');
    expect(location.search).toBe('');
    expect(saved()).toEqual([]);
  });

  it('asks for no list on a site without small events', async () => {
    visit({ events: false });
    await waitFor(() => expect(saved()).toEqual(['en']));
    expect(fetchEventList).not.toHaveBeenCalled();
  });
});
