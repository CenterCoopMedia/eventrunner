import { describe, expect, it } from 'vitest';
import { contrastRatio } from 'shared/theme';
import { minimumBackgroundOverlay, watchMinimumOverlay } from './backgroundOverlay.js';

// The page's layer opacity for a fade setting (components/ComingSoon.jsx).
const opacity = (minimum, fade) => minimum + (1 - minimum) * (fade / 100);
const blend = (over, under, alpha) => over.map((c, i) => c * alpha + under[i] * (1 - alpha));

describe('minimumBackgroundOverlay', () => {
  it('keeps every text color at AA over any image, at every fade setting', () => {
    const themes = [
      { surface: [250, 250, 248], texts: [[20, 20, 20], [92, 92, 92], [0, 82, 147]] },
      { surface: [18, 18, 20], texts: [[240, 240, 240], [175, 175, 180], [125, 180, 255]] },
      { surface: [255, 236, 200], texts: [[60, 30, 0], [110, 70, 30]] },
    ];
    for (const { surface, texts } of themes) {
      const minimum = minimumBackgroundOverlay(surface, texts);
      expect(minimum).toBeGreaterThan(0);
      expect(minimum).toBeLessThanOrEqual(1);
      for (let fade = 0; fade <= 100; fade += 5) {
        for (const pixel of [[0, 0, 0], [255, 255, 255], [128, 128, 128], [255, 0, 0], [0, 0, 255]]) {
          const ground = blend(surface, pixel, opacity(minimum, fade));
          for (const text of texts) expect(contrastRatio(text, ground), `${fade} ${pixel} ${text}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it('hides the image when a text color cannot read on its own surface', () => {
    expect(minimumBackgroundOverlay([128, 128, 128], [[130, 130, 130]])).toBe(1);
  });
});

describe('watchMinimumOverlay', () => {
  it('reads the page colors, and reads them again when the theme stylesheet changes', async () => {
    const node = document.createElement('div');
    document.body.append(node);
    const style = document.createElement('style');
    style.textContent = ':root { --color-surface-rgb: 250 250 248; --color-text-primary-rgb: 20 20 20; }';
    document.head.append(style);
    const seen = [];
    const stop = watchMinimumOverlay(node, (value) => seen.push(value));
    expect(seen).toHaveLength(1);
    style.textContent = ':root { --color-surface-rgb: 18 18 20; --color-text-primary-rgb: 240 240 240; }';
    await Promise.resolve();
    expect(seen.length).toBeGreaterThan(1);
    stop();
    style.remove();
    node.remove();
  });

  it('reads the colors again when the site switches between light and dark', async () => {
    const node = document.createElement('div');
    document.body.append(node);
    const seen = [];
    const stop = watchMinimumOverlay(node, (value) => seen.push(value));
    document.documentElement.dataset.mode = 'dark';
    await Promise.resolve();
    expect(seen).toHaveLength(2);
    stop();
    delete document.documentElement.dataset.mode;
    node.remove();
  });
});
