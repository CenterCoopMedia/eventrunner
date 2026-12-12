// The page's lazy block code starts with its route code, and the page's
// loader holds until each renderer has loaded or failed (#1580).
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ContentContext from '../contexts/ContentContext.jsx';
import { loadBlockRenderers } from './blocks/registry.jsx';
import DeferredPage from './DeferredPage.jsx';

vi.mock('./blocks/registry.jsx', () => ({ loadBlockRenderers: vi.fn() }));

const content = {
  pages: [],
  getPublicPage: (path) => (path.startsWith('/sponsors') ? { sections: [{ id: 'intro' }, { id: 'tiers' }] } : null),
  getSectionBlocks: (section) => (section === 'intro'
    ? [{ blockType: 'banner' }, { blockType: 'text' }]
    : [{ blockType: 'sponsor_package' }, { blockType: 'sponsor_package' }]),
};
const features = {};
// The released path is module state; each test opens its own page.
let pagePath;
beforeEach(() => { pagePath = `/sponsors-${Math.random()}`; });
const Page = () => <h1>Sponsors</h1>;

function tree(value = content, path = pagePath, config = { features }) {
  return (
    <ContentContext.Provider value={value}>
      <DeferredPage component={Page} label="sponsors" pagePath={path} features={config.features} />
    </ContentContext.Provider>
  );
}
const renderPage = (path) => render(tree(content, path));

afterEach(() => {
  vi.useRealTimers();
  loadBlockRenderers.mockReset();
});

describe('DeferredPage block code', () => {
  it('starts every block type on the page in its first render and holds the loader until they settle', async () => {
    let settle;
    loadBlockRenderers.mockReturnValue(new Promise((resolve) => { settle = resolve; }));
    renderPage();
    expect(loadBlockRenderers).toHaveBeenCalledWith(['banner', 'text', 'sponsor_package', 'sponsor_package']);
    expect(screen.getByText('Loading sponsors…')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Sponsors' })).toBeNull();
    await act(async () => settle());
    expect(screen.getByRole('heading', { name: 'Sponsors' })).toBeInTheDocument();
  });

  it('waits for nothing when no block code is outstanding', () => {
    loadBlockRenderers.mockReturnValue(null);
    renderPage();
    expect(screen.getByRole('heading', { name: 'Sponsors' })).toBeInTheDocument();
  });

  it('does not wait on a page without a content document', () => {
    loadBlockRenderers.mockReturnValue(null);
    renderPage('/schedule');
    expect(loadBlockRenderers).toHaveBeenCalledWith([]);
    expect(screen.getByRole('heading', { name: 'Sponsors' })).toBeInTheDocument();
  });

  it('draws the page at the loader\'s prolonged stage while block code is still outstanding', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    loadBlockRenderers.mockReturnValue(new Promise(() => {}));
    renderPage();
    await act(async () => vi.advanceTimersByTime(59_999));
    expect(screen.queryByRole('heading', { name: 'Sponsors' })).toBeNull();
    await act(async () => vi.advanceTimersByTime(1));
    expect(screen.getByRole('heading', { name: 'Sponsors' })).toBeInTheDocument();
  });

  it('keeps the page up when a live edit adds a block type after the reveal', async () => {
    loadBlockRenderers.mockReturnValue(null);
    const view = renderPage();
    loadBlockRenderers.mockReturnValue(new Promise(() => {}));
    view.rerender(tree({ ...content }));
    expect(loadBlockRenderers).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Sponsors' })).toBeInTheDocument();
  });

  it('leaves out a block whose link leads to a switched-off section', () => {
    loadBlockRenderers.mockReturnValue(null);
    const linked = { ...content, getSectionBlocks: () => [{ blockType: 'link_group', group: 'More', label: 'Schedule', url: '/schedule' }] };
    render(tree(linked, pagePath, { features: { schedule: false } }));
    expect(loadBlockRenderers).toHaveBeenCalledWith([]);
  });

  it('releases the wait when published content no longer has the pending block', async () => {
    loadBlockRenderers.mockImplementation((types) => (types.includes('banner') ? new Promise(() => {}) : null));
    const view = render(tree());
    expect(screen.queryByRole('heading', { name: 'Sponsors' })).toBeNull();
    const published = { ...content, getSectionBlocks: () => [{ blockType: 'text' }] };
    await act(async () => view.rerender(tree(published)));
    expect(screen.getByRole('heading', { name: 'Sponsors' })).toBeInTheDocument();
  });
});
