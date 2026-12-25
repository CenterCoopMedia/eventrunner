import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { listeners, detach, speakers } = vi.hoisted(() => ({ listeners: [], detach: vi.fn(), speakers: vi.fn() }));
vi.mock('@generated/contentVersions.js', () => ({
  contentVersions: { cmsPages: 'p1', cmsContent: '', speakers_public: 's1' },
}));
vi.mock('./speakerSnapshot.js', () => ({ loadSpeakerSnapshot: speakers }));
vi.mock('./firebaseLoader.js', () => ({
  subscribeToFirebase: (attach) => attach({
    db: {},
    doc: (_db, ...path) => path.join('/'),
    collection: (_db, name) => name,
    where: () => null,
    query: (name) => name,
    onSnapshot: (target, _options, next, error) => {
      const listener = { target, next, error };
      listeners.push(listener);
      return () => { detach(target); listeners.splice(listeners.indexOf(listener), 1); };
    },
  }),
}));

import { subscribeContentCollection, subscribeSpeakersPublic } from './contentSource.js';

const RECORD = 'config/content_versions';
const open = () => listeners.map(({ target }) => target);
const record = (data, fromCache = false) => listeners.find(({ target }) => target === RECORD)
  .next({ exists: () => data !== null, data: () => data, metadata: { fromCache } });
function read(name) {
  const calls = { next: vi.fn(), confirmed: vi.fn(), settled: vi.fn(), current: vi.fn() };
  calls.stop = subscribeContentCollection(name, 'published', calls.next, calls.confirmed, calls.settled, calls.current);
  return calls;
}
const stops = [];
const start = (name) => { const calls = read(name); stops.push(calls.stop); return calls; };

beforeEach(() => { detach.mockClear(); speakers.mockReset(); });
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  document.head.innerHTML = '';
  expect(open()).toEqual([]);
});

describe('published reads against the content versions', () => {
  it('reads one record, and no collection, while the copy is current', () => {
    const pages = start('cmsPages');
    const content = start('cmsContent');
    expect(open()).toEqual([RECORD]);
    record({ tracked: true, cmsPages: 'p1' });
    expect(open()).toEqual([RECORD]);
    for (const calls of [pages, content]) {
      expect(calls.current).toHaveBeenCalledOnce();
      expect(calls.confirmed).toHaveBeenLastCalledWith(true);
      expect(calls.settled).toHaveBeenCalledOnce();
      expect(calls.next).not.toHaveBeenCalled();
    }
    // A route opened later uses the answer that is already here.
    expect(start('cmsPages').current).toHaveBeenCalledOnce();
    expect(open()).toEqual([RECORD]);
  });

  it('reads only the collection that changed, also on an open page, and keeps it live', () => {
    const pages = start('cmsPages');
    start('cmsContent');
    record({ cmsPages: 'p1' });
    record({ cmsPages: 'p2' });
    expect(open()).toEqual([RECORD, 'cmsPages']);
    listeners[1].next({ docs: [{ id: 'faq', data: () => ({ label: 'New' }) }], metadata: { fromCache: false } });
    expect(pages.next).toHaveBeenCalledWith([{ id: 'faq', label: 'New' }]);
    record({ cmsPages: 'p3' });
    expect(open()).toEqual([RECORD, 'cmsPages']);
    record({ cmsPages: 'p3', cmsContent: 'c1' });
    // Nothing waits on the record any more.
    expect(open()).toEqual(['cmsPages', 'cmsContent']);
  });

  it('reads the collections at once when the copy has no version or the server names a change', () => {
    start('cmsUpdates');
    expect(open()).toEqual(['cmsUpdates']);
    document.head.innerHTML = `<meta name="eventrunner-content-versions" content='{"cmsPages":"p2"}'>`;
    start('cmsPages');
    expect(open()).toEqual(['cmsUpdates', 'cmsPages']);
    start('cmsContent');
    expect(open()).toEqual(['cmsUpdates', 'cmsPages', RECORD]);
  });

  it('reads the collections when the record is missing or refused', () => {
    start('cmsPages');
    record(null);
    expect(open()).toEqual(['cmsPages']);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    start('cmsContent');
    listeners.find(({ target }) => target === RECORD).error(new Error('denied'));
    expect(open()).toEqual(['cmsPages', 'cmsContent']);
  });

  it('takes no word from the cache of a device that lost the server', () => {
    const pages = start('cmsPages');
    record(null, true);
    expect(pages.current).not.toHaveBeenCalled();
    expect(open()).toEqual([RECORD]);
    record({ cmsPages: 'p1' });
    record({ cmsPages: 'p1' }, true);
    expect(pages.confirmed).toHaveBeenLastCalledWith(false);
    record({ cmsPages: 'p1' });
    expect(pages.confirmed).toHaveBeenLastCalledWith(true);
  });

  it('leads to the documents the device may hold when it last knew a newer version', () => {
    start('cmsPages');
    start('cmsContent');
    record({ cmsPages: 'p2' }, true);
    expect(open()).toEqual([RECORD, 'cmsPages']);
  });

  it('reads the collections of an open page when the record is deleted', () => {
    start('cmsPages');
    record({ cmsPages: 'p1' });
    record(null);
    expect(open()).toEqual(['cmsPages']);
  });

  it('leaves draft reads, and callers that need the documents, on the collection', () => {
    stops.push(subscribeContentCollection('cmsPages', 'draft', vi.fn(), undefined, undefined, vi.fn()));
    stops.push(subscribeContentCollection('cmsPages', 'published', vi.fn()));
    expect(open()).toEqual(['cmsPages_drafts', 'cmsPages']);
  });

  it('has the speakers in the page before it calls them current, and reads them when they cannot load', async () => {
    speakers.mockResolvedValueOnce();
    const current = vi.fn();
    stops.push(subscribeSpeakersPublic(vi.fn(), vi.fn(), current));
    record({ speakers_public: 's1' });
    expect(current).not.toHaveBeenCalled();
    await Promise.resolve();
    await Promise.resolve();
    expect(current).toHaveBeenCalledOnce();
    expect(open()).toEqual([RECORD]);

    speakers.mockRejectedValueOnce(new Error('chunk'));
    stops.push(subscribeSpeakersPublic(vi.fn(), vi.fn(), current));
    await Promise.resolve();
    await Promise.resolve();
    expect(open()).toEqual([RECORD, 'speakers_public']);
  });
});
