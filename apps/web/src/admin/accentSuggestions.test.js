// Accent colors from the home page image (#1736).
import { describe, expect, it } from 'vitest';
import { BRAND_MIN_CONTRAST, contrastRatio, hexToRgb } from 'shared/theme';
import { MAX_SUGGESTIONS, imageColors, suggestAccents } from './accentSuggestions.js';

const WHITE = [255, 255, 255];
const NEAR_BLACK = [18, 20, 26];
const palettes = { light: { surface: WHITE }, dark: { surface: NEAR_BLACK } };
/** Pixels of an image made of [rgb, count] areas. */
const pixels = (...areas) => areas.flatMap(([rgb, count, alpha = 255]) => Array.from({ length: count }, () => [...rgb, alpha]).flat());

describe('imageColors', () => {
  it('names the clear colors, the most present and vivid first', () => {
    const found = imageColors(pixels([[200, 30, 30], 300], [[20, 60, 200], 600], [[30, 160, 60], 100]));
    expect(found.map(({ name }) => name)).toEqual(['Blue', 'Red', 'Green']);
    expect(found[0].rgb).toEqual([20, 60, 200]);
  });

  it('leaves out grey, black, white, clear pixels and rare specks', () => {
    expect(imageColors(pixels(
      [[128, 128, 128], 400], [[0, 0, 0], 300], [WHITE, 300], [[200, 30, 30], 2], [[20, 60, 200], 400, 0],
    ))).toEqual([]);
    expect(imageColors([])).toEqual([]);
  });

  it('gives one color for each hue', () => {
    const found = imageColors(pixels([[200, 30, 30], 10], [[120, 10, 10], 10]));
    expect(found).toHaveLength(1);
    expect(found[0].name).toBe('Red');
  });

  it('calls a dark orange brown', () => {
    expect(imageColors(pixels([[116, 48, 11], 10]))[0].name).toBe('Brown');
    expect(imageColors(pixels([[230, 130, 30], 10]))[0].name).toBe('Orange');
  });
});

describe('suggestAccents', () => {
  const wheel = [[220, 40, 40], [230, 130, 30], [240, 230, 40], [40, 180, 60], [40, 200, 200], [40, 60, 220], [180, 40, 220]];

  it('offers at most five, and each passes the contrast check in both modes', () => {
    const found = suggestAccents(imageColors(pixels(...wheel.map((rgb) => [rgb, 50]))), palettes);
    expect(found).toHaveLength(MAX_SUGGESTIONS);
    for (const accent of found) {
      expect(contrastRatio(hexToRgb(accent.light), WHITE)).toBeGreaterThanOrEqual(BRAND_MIN_CONTRAST);
      expect(contrastRatio(hexToRgb(accent.dark), NEAR_BLACK)).toBeGreaterThanOrEqual(BRAND_MIN_CONTRAST);
    }
  });

  it('keeps a color that already passes', () => {
    const [accent] = suggestAccents([{ name: 'Blue', rgb: [20, 60, 200] }], palettes);
    expect(hexToRgb(accent.light)).toEqual([20, 60, 200]);
  });

  it('passes the check on every grey page background, mid-tones included', () => {
    for (let level = 0; level <= 255; level += 1) {
      const surface = [level, level, level];
      for (const rgb of wheel) {
        const [accent] = suggestAccents([{ name: 'Any', rgb }], { light: { surface }, dark: { surface } });
        expect(contrastRatio(hexToRgb(accent.light), surface)).toBeGreaterThanOrEqual(BRAND_MIN_CONTRAST);
      }
    }
  });

  it('offers colors that come out alike once', () => {
    expect(suggestAccents([{ name: 'Blue', rgb: [20, 60, 200] }, { name: 'Sky blue', rgb: [20, 70, 205] }], palettes)).toHaveLength(1);
  });
});
