import { describe, expect, it } from 'vitest';
import { resolveRootAttributes } from './themeAttributes.js';

describe('resolveRootAttributes, photo style', () => {
  it.each([
    ['no field', {}],
    ['as uploaded', { imageTreatment: 'none' }],
    ['an unknown value', { imageTreatment: 'sepia' }],
  ])('writes no attribute with %s, so existing events render unchanged', (_label, theme) => {
    expect(resolveRootAttributes(theme).imageTreatment).toBeNull();
  });

  it('names the halftone treatment when chosen', () => {
    expect(resolveRootAttributes({ imageTreatment: 'halftone' }).imageTreatment).toBe('halftone');
  });
});

describe('resolveRootAttributes, look switches', () => {
  it('writes no attribute when no switch is on, so existing events render unchanged', () => {
    expect(resolveRootAttributes({}).themeOptions).toBeNull();
    expect(resolveRootAttributes({ hideHeroMark: false, motifMotion: 'true' }).themeOptions).toBeNull();
  });

  it('names every switch that is literally on', () => {
    expect(resolveRootAttributes({ hideHeroMark: true, fullWidthHeadlines: true, motifMotion: true, setDividers: true, avatarMotion: true, grayscalePortraits: true }).themeOptions)
      .toBe('hide-hero-mark full-width-headlines motif-motion set-dividers avatar-motion grayscale-portraits');
    expect(resolveRootAttributes({ fullWidthHeadlines: true }).themeOptions).toBe('full-width-headlines');
  });
});

describe('resolveRootAttributes, site style (issue 2055)', () => {
  it('writes no attribute for a site that never chose, so launched sites render unchanged', () => {
    for (const theme of [{}, { movement: 'off', cards: 'ruled', buttons: 'flat', headlineAccent: 'none' }, { movement: 'wild', cards: 3 }]) {
      expect(Object.values(resolveRootAttributes(theme).siteStyle).every((value) => value === null)).toBe(true);
    }
  });

  it('names each chosen value, and gives the loading screen no attribute', () => {
    expect(resolveRootAttributes({
      movement: 'lively', loadingScreen: 'logo', cards: 'sketch', buttons: 'offset', headlineAccent: 'handwritten', scheduleLayout: 'cards',
    }).siteStyle).toEqual({ movement: 'lively', cards: 'sketch', buttons: 'offset', headlineAccent: 'handwritten', scheduleLayout: 'cards' });
  });
});
