import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const html = readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../index.html'), 'utf8');

function mountBoot() {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  const boot = parsed.getElementById('app-boot');
  const status = boot.querySelector('[role="status"]');
  document.body.append(boot);
  new Function(boot.querySelector('script').textContent)();
  return { boot, status };
}

beforeEach(() => vi.useFakeTimers({
  toFake: ['setTimeout', 'clearTimeout', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'],
}));

afterEach(async () => {
  document.querySelector('meta[name="light-view"]')?.remove();
  document.getElementById('app-boot')?.remove();
  await Promise.resolve();
  delete window.__eventHeldUpBoot;
  vi.useRealTimers();
});

describe('the static boot fallback', () => {
  it('registers one empty region, then writes only one line at each deadline', () => {
    const { boot, status } = mountBoot();
    const mutations = new MutationObserver(() => {});
    mutations.observe(status, { childList: true });
    const copy = boot.querySelector('p');
    const reload = boot.querySelector('button');
    expect(boot.querySelectorAll('[aria-live]')).toHaveLength(1);
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(status).toHaveAttribute('aria-atomic', 'true');
    expect(status).toBeEmptyDOMElement();
    expect(copy).toHaveAttribute('aria-hidden', 'true');
    vi.advanceTimersByTime(999);
    expect(copy).toBeEmptyDOMElement();
    expect(mutations.takeRecords()).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(copy.textContent).toBe('Opening this site…');
    expect(reload.hidden).toBe(true);
    vi.advanceTimersByTime(50);
    expect(status.textContent).toBe('Opening this site…');
    expect(mutations.takeRecords()).toHaveLength(1);
    vi.advanceTimersByTime(8_949);
    expect(mutations.takeRecords()).toHaveLength(0);
    expect(reload.hidden).toBe(true);

    vi.advanceTimersByTime(1);
    const late = 'This site is taking longer than usual to open. You can keep waiting or reload this page.';
    expect(copy.textContent).toBe(late);
    expect(reload.hidden).toBe(false);
    vi.advanceTimersByTime(50);
    expect(status.textContent).toBe(late);
    expect(mutations.takeRecords()).toHaveLength(1);
    expect(boot.querySelector('[role="status"]')).toBe(status);
    mutations.disconnect();
  });

  it('offers the light version with the first message, only where the server names one', () => {
    const without = mountBoot().boot;
    vi.advanceTimersByTime(10_000);
    expect(without.querySelector('a').parentElement.hidden).toBe(true);
    without.remove();

    document.head.insertAdjacentHTML('beforeend', '<meta name="light-view" content="https://events.example.org/low-bandwidth">');
    vi.setSystemTime?.(0);
    const { boot } = mountBoot();
    const link = boot.querySelector('a');
    expect(link).toHaveAttribute('href', 'https://events.example.org/low-bandwidth');
    vi.advanceTimersByTime(1000);
    expect(link.parentElement.hidden).toBe(false);
  });

  it.each([
    ['es', undefined, true], ['en', 'es', true], ['es', 'en', false], ['en', undefined, false],
  ])('speaks the language of the page: lang %s, page language %s', (lang, pageLanguage, spanish) => {
    const root = document.documentElement;
    root.lang = lang;
    if (pageLanguage) root.dataset.pageLanguage = pageLanguage;
    try {
      const { boot, status } = mountBoot();
      const [copy] = boot.querySelectorAll('p');
      expect(boot.lang).toBe(spanish ? 'es' : 'en');
      vi.advanceTimersByTime(1050);
      expect(status.textContent).toBe(spanish ? 'Abriendo este sitio…' : 'Opening this site…');
      vi.advanceTimersByTime(9000);
      expect(copy.textContent).toMatch(spanish ? /^Este sitio está tardando/ : /^This site is taking/);
      expect(boot.querySelector('button').textContent).toBe(spanish ? 'Recargar esta página' : 'Reload this page');
      expect(boot.querySelector('a').textContent).toBe(spanish ? 'Abrir la versión ligera' : 'Open the light version');
    } finally {
      root.removeAttribute('lang');
      delete root.dataset.pageLanguage;
    }
  });

  it('cancels both boot announcements when the app replaces the shell at 300 ms', async () => {
    const { boot, status } = mountBoot();
    vi.advanceTimersByTime(300);
    boot.remove();
    await Promise.resolve();
    vi.advanceTimersByTime(10_000);
    expect(status).toBeEmptyDOMElement();
    expect(window.__eventHeldUpBoot).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('waits for the late controls message when parsing installs a demo snapshot after one second', () => {
    vi.advanceTimersByTime(1500);
    const { boot, status } = mountBoot();
    expect(boot.querySelector('p')).toHaveTextContent('Opening this site…');
    boot.dataset.snapshot = 'true';
    vi.advanceTimersByTime(50);
    expect(status).toBeEmptyDOMElement();
    expect(boot.querySelector('p')).toBeEmptyDOMElement();

    vi.advanceTimersByTime(8500);
    expect(status.textContent).toBe('The page controls have not loaded yet. Keep waiting or reload this page.');
    expect(boot.querySelector('button').hidden).toBe(false);
  });
});
