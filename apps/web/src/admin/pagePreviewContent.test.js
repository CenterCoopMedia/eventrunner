// The page preview's content (#1451): the edited page from the unsaved form,
// its blocks from the newest saved draft, and the rest of the site as it is.
import { describe, expect, it } from 'vitest';
import { pagePreviewContent } from './pagePreviewContent.js';

const LIVE_ABOUT = {
  id: 'about', label: 'About', path: '/about', visible: true, order: 1,
  sections: [{ id: 'intro', label: 'Intro' }],
};
const OTHER = { id: 'travel', label: 'Travel', path: '/travel', visible: true, order: 2, sections: [{ id: 'getting_here' }] };

const site = {
  pages: [LIVE_ABOUT, OTHER],
  timeline: [],
  getPage: (idOrPath) => [LIVE_ABOUT, OTHER].find((page) => page.id === idOrPath || page.path === idOrPath) ?? null,
  getPublicPage: (idOrPath) => [LIVE_ABOUT, OTHER].find((page) => page.id === idOrPath || page.path === idOrPath) ?? null,
  getSectionBlocks: (section) => (section === 'getting_here' ? [{ id: 'getting_here__bus', section, field: 'bus' }] : []),
  getBlock: () => null,
  pageHasTimelineBlock: () => false,
};

const block = (fields) => ({ blockType: 'text', visible: true, ...fields });

describe('pagePreviewContent', () => {
  const page = {
    id: 'about', label: 'About us', path: '/about', visible: false, order: 1,
    sections: [
      { id: 'intro', label: 'Welcome', allowedBlocks: [] },
      { id: '', label: 'New section', allowedBlocks: [] },
    ],
  };
  const contentRows = [
    // A saved draft wins over the live block it changes.
    { current: block({ id: 'intro__lead', section: 'intro', field: 'lead', value: 'Draft words', order: 2 }) },
    { current: block({ id: 'intro__first', section: 'intro', field: 'first', value: 'First', order: 1 }) },
    { current: block({ id: 'intro__hidden', section: 'intro', field: 'hidden', value: 'Off', visible: false }) },
    { current: block({ id: 'getting_here__car', section: 'getting_here', field: 'car', value: 'Not this page' }) },
  ];
  const preview = pagePreviewContent(site, { page, path: '/about-us', contentRows });

  it('draws the unsaved page at its new address, even while it is hidden', () => {
    const edited = preview.getPublicPage('/about-us', {});
    expect(edited).toMatchObject({ id: 'about', label: 'About us', path: '/about-us', visible: true });
    expect(edited.sections.map((section) => section.label)).toEqual(['Welcome', 'New section']);
    expect(edited.sections[1].id).toBe('preview:2');
    expect(preview.getPage('about')).toBe(edited);
    expect(preview.pages.filter((entry) => entry.id === 'about')).toEqual([edited]);
  });

  it('takes the page’s blocks from the saved drafts, in order, without hidden ones', () => {
    expect(preview.getSectionBlocks('intro').map((entry) => entry.value)).toEqual(['First', 'Draft words']);
    expect(preview.getBlock('intro', 'lead')).toMatchObject({ value: 'Draft words' });
    expect(preview.getBlock('intro', 'hidden')).toBeNull();
  });

  it('leaves every other page as the site has it', () => {
    expect(preview.getPublicPage('/travel', {})).toBe(OTHER);
    expect(preview.getSectionBlocks('getting_here')).toEqual([{ id: 'getting_here__bus', section: 'getting_here', field: 'bus' }]);
  });

  it('leaves a switched-off section and its blocks out, as visitors will see it', () => {
    const offPage = { ...page, sections: [...page.sections, { id: 'getting_here', label: 'Soon', allowedBlocks: [], visible: false }] };
    const offPreview = pagePreviewContent(site, { page: offPage, path: '/about-us', contentRows });
    expect(offPreview.getPublicPage('/about-us', {}).sections.map((section) => section.label)).toEqual(['Welcome', 'New section']);
    // Neither its saved drafts nor the site's published blocks are drawn.
    expect(offPreview.getSectionBlocks('getting_here')).toEqual([]);
    expect(offPreview.getBlock('getting_here', 'car')).toBeNull();
  });
});
