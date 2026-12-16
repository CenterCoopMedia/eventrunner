import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countUpPlan, startSiteMotion } from './siteMotion.js';
import { watchSiteMotion } from './siteMotionWatch.js';

// A hand-driven IntersectionObserver: the test says what is on screen.
let observers;
class FakeObserver {
  constructor(callback) { this.callback = callback; this.targets = new Set(); observers.push(this); }
  observe(target) { this.targets.add(target); }
  unobserve(target) { this.targets.delete(target); }
  disconnect() { this.targets.clear(); }
  // An element not on screen sits far below it unless the test gives its top.
  report(entries) {
    this.callback(entries.map(([target, isIntersecting, top = isIntersecting ? 0 : 5000]) => ({
      target, isIntersecting, boundingClientRect: { top, bottom: top + 100 },
    })));
  }
}
const observing = (element) => observers.find((observer) => observer.targets.has(element));

function allowMotion(allowed) {
  window.matchMedia = vi.fn((query) => ({ matches: query.includes('no-preference') ? allowed : !allowed, media: query }));
}

let stop = () => {};
beforeEach(() => {
  observers = [];
  window.IntersectionObserver = FakeObserver;
  allowMotion(true);
  document.body.innerHTML = `
    <header id="site-top"></header>
    <main>
      <section data-reveal id="first"></section>
      <div data-reveal-group><div id="a"></div><div id="b"></div><div id="c"></div></div>
      <p data-count-up id="figure">1,200+ people</p>
    </main>`;
});
afterEach(() => { stop(); stop = () => {}; });

describe('startSiteMotion reveals', () => {
  it('hides nothing until its observer has seen the element off screen', () => {
    stop = startSiteMotion(document.documentElement);
    expect(document.querySelectorAll('[data-reveal-state]')).toHaveLength(0);
  });

  it('leaves what is already on screen alone, and settles the rest in turn', () => {
    stop = startSiteMotion(document.documentElement);
    const first = document.getElementById('first');
    const [a, b, c] = ['a', 'b', 'c'].map((id) => document.getElementById(id));
    const reveals = observing(first);
    reveals.report([[first, true], [a, false], [b, false], [c, false]]);
    expect(first.dataset.revealState).toBeUndefined();
    expect([a, b, c].map((el) => el.dataset.revealState)).toEqual(['waiting', 'waiting', 'waiting']);

    reveals.report([[a, true], [b, true], [c, true]]);
    expect([a, b, c].map((el) => el.dataset.revealState)).toEqual(['shown', 'shown', 'shown']);
    expect([a, b, c].map((el) => el.style.getPropertyValue('--reveal-step'))).toEqual(['0', '1', '2']);
    expect(reveals.targets.has(a)).toBe(false);
  });

  it('never hides an element showing in the strip at the bottom of the screen', () => {
    stop = startSiteMotion(document.documentElement);
    const a = document.getElementById('a');
    const reveals = observing(a);
    reveals.report([[a, false, window.innerHeight - 40]]);
    expect(a.dataset.revealState).toBeUndefined();
    expect(reveals.targets.has(a)).toBe(false);
  });

  it('moves nothing under reduced motion, but still follows the sticky header', () => {
    allowMotion(false);
    stop = startSiteMotion(document.documentElement);
    const sentinel = document.querySelector('[data-scroll-sentinel]');
    expect(observers.map((observer) => [...observer.targets])).toEqual([[sentinel]]);
    expect(document.documentElement.style.getPropertyValue('--site-header-block')).toMatch(/px$/);
    stop();
    stop = () => {};
    expect(document.querySelector('[data-scroll-sentinel]')).toBeNull();
  });

  it('marks the page scrolled when the line above the header leaves the screen', () => {
    stop = startSiteMotion(document.documentElement);
    const sentinel = document.querySelector('[data-scroll-sentinel]');
    observing(sentinel).report([[sentinel, false]]);
    expect(document.documentElement.hasAttribute('data-scrolled')).toBe(true);
    observing(sentinel).report([[sentinel, true]]);
    expect(document.documentElement.hasAttribute('data-scrolled')).toBe(false);
  });

  it('puts everything back when stopped', () => {
    stop = startSiteMotion(document.documentElement);
    const a = document.getElementById('a');
    observing(a).report([[a, false]]);
    stop();
    stop = () => {};
    expect(a.dataset.revealState).toBeUndefined();
    expect(document.querySelector('[data-scroll-sentinel]')).toBeNull();
  });
});

describe('count-up', () => {
  it('prints the numbers on the way in the figure\'s own form', () => {
    const plan = countUpPlan('1,200+ people');
    expect(plan.target).toBe(1200);
    expect(plan.format(600)).toBe('600+ people');
    expect(plan.format(1200)).toBe('1,200+ people');
    expect(countUpPlan('4.5 stars').format(2.25)).toBe('2.3 stars');
    expect(countUpPlan('No figure')).toBeNull();
    expect(countUpPlan('0 left')).toBeNull();
  });

  it('counts up once it is on screen and ends on the printed value', () => {
    const frames = [];
    window.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
    stop = startSiteMotion(document.documentElement);
    const figure = document.getElementById('figure');
    observing(figure).report([[figure, true]]);
    frames.shift()(1000);
    expect(figure.textContent).toBe('0+ people');
    frames.shift()(1500);
    expect(figure.textContent).not.toBe('1,200+ people');
    frames.shift()(10000);
    expect(figure.textContent).toBe('1,200+ people');
    expect(figure.dataset.countUp).toBe('done');
  });

  it('keeps a live edit that lands on the text the count last wrote', async () => {
    const frames = [];
    window.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
    stop = startSiteMotion(document.documentElement);
    const figure = document.getElementById('figure');
    observing(figure).report([[figure, true]]);
    frames.shift()(1000);
    frames.shift()(1500);
    const shown = figure.firstChild.nodeValue;
    figure.firstChild.nodeValue = shown; // the new published figure
    await Promise.resolve();
    frames.shift()?.(10000);
    expect(figure.textContent).toBe(shown);
    expect(figure.dataset.countUp).toBe('done');
  });

  it('ends a count on the printed value when the reader turns on reduced motion', () => {
    const frames = [];
    window.requestAnimationFrame = (callback) => { frames.push(callback); return frames.length; };
    window.cancelAnimationFrame = vi.fn();
    let changed;
    window.matchMedia = vi.fn((query) => ({
      matches: query.includes('no-preference'),
      media: query,
      addEventListener: (type, listener) => { changed = listener; },
      removeEventListener: vi.fn(),
    }));
    stop = startSiteMotion(document.documentElement);
    const figure = document.getElementById('figure');
    observing(figure).report([[figure, true]]);
    frames.shift()(1000);
    frames.shift()(1500);
    expect(figure.textContent).not.toBe('1,200+ people');
    changed({ matches: false });
    expect(figure.textContent).toBe('1,200+ people');
    expect(window.cancelAnimationFrame).toHaveBeenCalled();
    // The header is layout, not motion, so it is still followed.
    expect(document.querySelector('[data-scroll-sentinel]')).not.toBeNull();
  });
});

describe('watchSiteMotion', () => {
  it('starts when the page turns movement on and stops when it goes', async () => {
    const main = document.querySelector('main');
    stop = watchSiteMotion(main);
    expect(document.querySelector('[data-scroll-sentinel]')).toBeNull();
    document.documentElement.dataset.movement = 'gentle';
    await vi.waitFor(() => expect(document.querySelector('[data-scroll-sentinel]')).not.toBeNull());
    delete document.documentElement.dataset.movement;
    await vi.waitFor(() => expect(document.querySelector('[data-scroll-sentinel]')).toBeNull());
  });
});
