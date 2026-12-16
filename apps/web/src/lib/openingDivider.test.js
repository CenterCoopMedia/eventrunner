import { describe, expect, it } from 'vitest';
import { clearOpening, markOpening, openingBlock, openingBoundaries } from './openingDivider.js';

// jsdom has no layout. Each element states its box in data-top and
// data-height (an element with no data-height is drawn, 10px tall), so a
// test can say which boundaries share a line and which are not drawn.
function page(html) {
  const main = document.createElement('main');
  main.innerHTML = html;
  for (const element of [main, ...main.querySelectorAll('*')]) {
    element.getBoundingClientRect = () => {
      const top = Number(element.dataset.top ?? 0);
      const height = element.dataset.height === undefined ? 10 : Number(element.dataset.height);
      return { top, height, bottom: top + height, left: 0, right: 100, width: 100, x: 0, y: top };
    };
  }
  return main;
}

const head = (top = 0, extra = '') => `<div class="section-boundary" data-top="${top}" ${extra}><div class="rule"></div><div class="section-head"><h2>Head</h2></div></div>`;

describe('the page’s opening block', () => {
  it('is the first section after an article’s page title', () => {
    const main = page(`<article><h1>Locations</h1><p>Intro.</p>
      <section id="venue">${head(100)}</section><section id="around">${head(300)}</section></article>`);
    expect(openingBlock(main).id).toBe('venue');
  });

  it('is the row after a hero, above both of its columns', () => {
    const main = page(`<article><section id="hero"><div><h1>Summit</h1><p>Tagline</p></div></section>
      <div class="stage-row" id="row"><section>${head(400)}</section><section>${head(400)}</section></div>
      <section id="details">${head(700)}</section></article>`);
    const block = openingBlock(main);
    expect(block.id).toBe('row');
    // The row's other columns give their rules up in index.css, from the
    // width where the row is laid out in columns.
    expect(openingBoundaries(block)).toHaveLength(1);
  });

  it('skips a section that draws nothing, so a hidden or empty first section passes it on', () => {
    const main = page(`<article><h1>Locations</h1>
      <section id="empty" data-height="0"></section>
      <section id="venue">${head(100)}</section></article>`);
    expect(openingBlock(main).id).toBe('venue');
  });

  it('follows the order the page drew, so a reordered page opens on its new first section', () => {
    const main = page(`<article><h1>Locations</h1>
      <section id="around">${head(100)}</section><section id="venue">${head(300)}</section></article>`);
    expect(openingBlock(main).id).toBe('around');
  });

  it('counts a section with no heading of its own (a page header, an intro) as part of the opening', () => {
    const main = page(`<article><h1>About</h1><section id="intro"><p>Words.</p></section>
      <section id="next">${head(300)}</section></article>`);
    const block = openingBlock(main);
    expect(block.id).toBe('next');
    expect(openingBoundaries(block)).toHaveLength(1);
  });

  it('is nothing on a page whose sections draw no heading', () => {
    const main = page('<article><h1>Speakers</h1><section id="grid"><p>Cards.</p></section></article>');
    expect(openingBlock(main)).toBeNull();
  });

  it('passes over the controls between a title and the content, such as a page filter', () => {
    const main = page(`<article><h1>FAQ</h1><div id="filter"><label>Filter</label><input></div>
      <section id="questions">${head(200)}</section></article>`);
    expect(openingBlock(main).id).toBe('questions');
  });

  it('is a page’s first boundary, at its row, when the page has no h1', () => {
    const main = page(`<div><div class="stage-row" id="row"><section>${head(50)}</section></div></div>`);
    expect(openingBlock(main).id).toBe('row');
  });

  it('is nothing on a page with a title and no content after it', () => {
    expect(openingBlock(page('<article><h1>Empty</h1><p>Nothing yet.</p></article>'))).toBeNull();
  });
});

describe('the boundaries the drawing stands for', () => {
  it('takes the block’s first boundary only, whatever the layout, so a resize cannot catch it mid-layout', () => {
    for (const second of [400, 650]) {
      const block = page(`<div class="stage-row"><section id="a">${head(400)}</section><section id="b">${head(second)}</section></div>`).firstElementChild;
      expect(openingBoundaries(block).map((boundary) => boundary.parentElement.id)).toEqual(['a']);
    }
  });

  it('takes the first boundary even when padding puts it below the block’s own top', () => {
    const block = page(`<section data-top="0"><div data-top="24">${head(24)}</div>${head(300)}</section>`).firstElementChild;
    expect(openingBoundaries(block)).toHaveLength(1);
  });
});

describe('marking the page', () => {
  it('marks one block and its first-line boundaries, and moves the mark when the first block changes', () => {
    const main = page(`<article><h1>Locations</h1>
      <section id="venue">${head(100)}</section><section id="around">${head(300)}</section></article>`);
    markOpening(main);
    expect([...main.querySelectorAll('[data-opening]')].map((element) => element.id)).toEqual(['venue']);
    expect(main.querySelectorAll('[data-opening-boundary]')).toHaveLength(1);
    expect(main.querySelector('#venue [data-opening-boundary]')).not.toBeNull();

    main.querySelector('#venue').dataset.height = '0';
    markOpening(main);
    expect([...main.querySelectorAll('[data-opening]')].map((element) => element.id)).toEqual(['around']);
    expect(main.querySelector('#venue [data-opening-boundary]')).toBeNull();
    expect(main.querySelector('#around [data-opening-boundary]')).not.toBeNull();
  });

  it('writes nothing on a second pass over a page that is already marked', () => {
    const main = page(`<article><h1>Locations</h1><section id="venue">${head(100)}</section></article>`);
    markOpening(main);
    const writes = [];
    new MutationObserver((records) => writes.push(...records)).observe(main, { attributes: true, subtree: true });
    markOpening(main);
    return Promise.resolve().then(() => expect(writes).toHaveLength(0));
  });

  it('clears every mark', () => {
    const main = page(`<article><h1>Locations</h1><section id="venue">${head(100)}</section></article>`);
    markOpening(main);
    clearOpening(main);
    expect(main.querySelector('[data-opening], [data-opening-boundary]')).toBeNull();
  });
});
