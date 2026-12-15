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

  it('never takes the pointer and has no timer', () => {
    const html = loadingScreenHtml({ theme: { loadingScreen: 'logo' }, eventName: 'Summit' });
    expect(html).toContain('pointer-events: none');
    expect(html).not.toMatch(/setTimeout|setInterval/);
  });
});
