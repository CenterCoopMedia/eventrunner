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
    expect(resolveRootAttributes({ hideHeroMark: true, fullWidthHeadlines: true, motifMotion: true, setDividers: true, avatarMotion: true }).themeOptions)
      .toBe('hide-hero-mark full-width-headlines motif-motion set-dividers avatar-motion');
    expect(resolveRootAttributes({ fullWidthHeadlines: true }).themeOptions).toBe('full-width-headlines');
  });
});
