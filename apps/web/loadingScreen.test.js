import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import loadingScreen, { loadingScreenHtml } from './loadingScreen.js';

describe('loadingScreenHtml', () => {
  it('writes nothing for a site that has not turned it on', () => {
    expect(loadingScreenHtml({ theme: {}, eventName: 'Summit' })).toBe('');
    expect(loadingScreenHtml({ theme: { loadingScreen: 'off' }, eventName: 'Summit' })).toBe('');
  });

  it('shows the uploaded logo, from the bucket, above the name', () => {
    const html = loadingScreenHtml({
      theme: { loadingScreen: 'logo', logos: { primary: 'branding/abc/logo.png' } },
      eventName: 'Summit',
      bucket: 'site-bucket',
    });
    expect(html).toContain('src="https://firebasestorage.googleapis.com/v0/b/site-bucket/o/branding%2Fabc%2Flogo.png?alt=media"');
    expect(html).toContain('<span class="site-intro__name">Summit</span>');
    expect(html).toContain('onerror="this.remove()"');
    expect(html).toContain('aria-hidden="true"');
  });

  it('shows the name alone for a seeded placeholder logo, escaped', () => {
    const html = loadingScreenHtml({
      theme: { loadingScreen: 'logo', logos: { primary: 'branding/logo.svg' } },
      eventName: 'News <& Views>',
      bucket: 'site-bucket',
    });
    expect(html).not.toContain('<img');
    expect(html).toContain('News &#60;&#38; Views&#62;');
  });

  it('sets the visitor\'s mode before the intro paints, as the app would', () => {
    const run = (mode, dark) => {
      const html = loadingScreenHtml({ theme: { loadingScreen: 'logo', mode }, eventName: 'Summit' });
      expect(html.indexOf('<script>')).toBeLessThan(html.indexOf('<div id="site-intro"'));
      const root = { dataset: {}, style: {} };
      const script = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'));
      new Function('document', 'matchMedia', script)({ documentElement: root }, () => ({ matches: dark }));
      return [root.dataset.mode, root.style.colorScheme];
    };
    expect(run('dark', false)).toEqual(['dark', 'dark']);
    expect(run('system', true)).toEqual(['dark', 'dark']);
    expect(run('system', false)).toEqual(['light', 'light']);
    expect(run(undefined, true)).toEqual(['light', 'light']);
    expect(run('</script>', true)).toEqual(['light', 'light']);
  });

  it('waits for the app to replace its boot screen, even one not parsed yet', async () => {
    const html = loadingScreenHtml({ theme: { loadingScreen: 'logo' }, eventName: 'Summit' });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    document.body.innerHTML = `${html.replace(/<script>[\s\S]*?<\/script>/g, '')}<div id="root"></div>`;
    sessionStorage.clear();
    const savedMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = () => ({ matches: true });
    const readyState = Object.getOwnPropertyDescriptor(Document.prototype, 'readyState');
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'loading' });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    try {
      scripts.forEach((script) => new Function(script)());
      // The parser reaches the boot screen after the intro's script ran.
      document.getElementById('root').innerHTML = '<div id="app-boot"></div>';
      document.dispatchEvent(new Event('DOMContentLoaded'));
      const intro = () => document.getElementById('site-intro');
      const leaving = () => (intro() ? intro().dataset.introState : 'gone');
      await settle();
      expect(leaving()).toBeUndefined();
      document.getElementById('app-boot').remove();
      await settle();
      // jsdom runs no transitions, so the fade starts and stops there.
      expect(leaving()).toBe('leaving');
      // A scroll during the fade ends it at once.
      window.dispatchEvent(new Event('scroll'));
      expect(leaving()).toBe('gone');
    } finally {
      globalThis.matchMedia = savedMatchMedia;
      delete document.readyState;
      if (!readyState) Reflect.deleteProperty(document, 'readyState');
    }
  });

  it('shows the boot screen\'s late words and button while a stalled module holds the parse open', async () => {
    const html = loadingScreenHtml({ theme: { loadingScreen: 'logo' }, eventName: 'Summit' });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    document.body.innerHTML = `${html.replace(/<script>[\s\S]*?<\/script>/g, '')}<div id="root"></div>`;
    sessionStorage.clear();
    const savedMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = () => ({ matches: true });
    Object.defineProperty(document, 'readyState', { configurable: true, get: () => 'loading' });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    try {
      scripts.forEach((script) => new Function(script)());
      document.getElementById('root').innerHTML = '<div id="app-boot"><p aria-hidden="true"></p><button hidden>Reload this page</button></div>';
      await settle();
      // No DOMContentLoaded: the entry module has not arrived.
      document.querySelector('#app-boot > p').textContent = 'Opening this site…';
      await settle();
      expect(document.querySelector('#site-intro .site-intro__wait').textContent).toBe('Opening this site…');
      document.querySelector('#app-boot button').hidden = false;
      await settle();
      expect(document.getElementById('site-intro')).toBeNull();
    } finally {
      globalThis.matchMedia = savedMatchMedia;
      delete document.readyState;
    }
  });

  it('gives way at once when the boot screen offers its reload button', async () => {
    const html = loadingScreenHtml({ theme: { loadingScreen: 'logo' }, eventName: 'Summit' });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    document.body.innerHTML = `${html.replace(/<script>[\s\S]*?<\/script>/g, '')}<div id="root"><div id="app-boot"><button hidden>Reload this page</button></div></div>`;
    sessionStorage.clear();
    const savedMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = () => ({ matches: true });
    try {
      scripts.forEach((script) => new Function(script)());
      expect(document.getElementById('site-intro')).not.toBeNull();
      document.querySelector('#app-boot button').hidden = false;
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(document.getElementById('site-intro')).toBeNull();
    } finally {
      globalThis.matchMedia = savedMatchMedia;
    }
  });

  it('shows the boot screen\'s wait message, which it covers', async () => {
    const html = loadingScreenHtml({ theme: { loadingScreen: 'logo' }, eventName: 'Summit' });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    document.body.innerHTML = `${html.replace(/<script>[\s\S]*?<\/script>/g, '')}<div id="root"><div id="app-boot"><p aria-hidden="true"></p><button hidden>Reload this page</button></div></div>`;
    sessionStorage.clear();
    const savedMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = () => ({ matches: true });
    try {
      scripts.forEach((script) => new Function(script)());
      const wait = document.querySelector('#site-intro .site-intro__wait');
      expect(wait.textContent).toBe('');
      document.querySelector('#app-boot > p').textContent = 'Opening this site…';
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(wait.textContent).toBe('Opening this site…');
    } finally {
      globalThis.matchMedia = savedMatchMedia;
    }
  });

  it('marks a visit for its own site, so a second site on the host still plays', () => {
    const html = loadingScreenHtml({ theme: { loadingScreen: 'logo' }, eventName: 'Summit', site: '/spring' });
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
    document.body.innerHTML = `${html.replace(/<script>[\s\S]*?<\/script>/g, '')}<div id="root"><div id="app-boot"></div></div>`;
    sessionStorage.clear();
    sessionStorage.setItem('site-intro-seen:/autumn', '1');
    const savedMatchMedia = globalThis.matchMedia;
    globalThis.matchMedia = () => ({ matches: true });
    try {
      scripts.forEach((script) => new Function(script)());
      expect(document.getElementById('site-intro')).not.toBeNull();
      expect(sessionStorage.getItem('site-intro-seen:/spring')).toBe('1');
    } finally {
      globalThis.matchMedia = savedMatchMedia;
    }
  });

  it('never takes the pointer and has no timer', () => {
    const html = loadingScreenHtml({ theme: { loadingScreen: 'logo' }, eventName: 'Summit' });
    expect(html).toContain('pointer-events: none');
    expect(html).not.toMatch(/setTimeout|setInterval/);
  });

  it('writes the mode script into the head and the screen at the top of the body', async () => {
    // Inside the project, where the test runner can load it; ignored by git.
    fs.mkdirSync(path.join(import.meta.dirname, 'node_modules'), { recursive: true });
    const generatedDir = fs.mkdtempSync(path.join(import.meta.dirname, 'node_modules', '.intro-test-'));
    try {
      fs.writeFileSync(path.join(generatedDir, 'eventConfig.js'),
        "export const eventConfig = { name: 'Summit $&' };\nexport const theme = { loadingScreen: 'logo', mode: 'dark' };\n");
      const html = await loadingScreen({ generatedDir }).transformIndexHtml.handler(
        '<html><head><link rel="stylesheet" href="/a.css"></head><body><div id="root"></div></body></html>');
      const head = html.slice(0, html.indexOf('</head>'));
      const body = html.slice(html.indexOf('<body>'));
      expect(head).toContain('root.dataset.mode = mode');
      expect(head).not.toContain('site-intro');
      expect(body.indexOf('<div id="site-intro"')).toBeLessThan(body.indexOf('<div id="root">'));
      expect(body).toContain('Summit $&#38;');
    } finally {
      fs.rmSync(generatedDir, { recursive: true, force: true });
    }
  });
});
