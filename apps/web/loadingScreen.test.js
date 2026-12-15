import { describe, expect, it } from 'vitest';
import { loadingScreenHtml } from './loadingScreen.js';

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

  it('never takes the pointer and has no timer', () => {
    const html = loadingScreenHtml({ theme: { loadingScreen: 'logo' }, eventName: 'Summit' });
    expect(html).toContain('pointer-events: none');
    expect(html).not.toMatch(/setTimeout|setInterval/);
  });
});
