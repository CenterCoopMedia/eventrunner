import { describe, expect, it } from 'vitest';
import { imageBoxStyle } from './storedImageSize.js';

describe('imageBoxStyle', () => {
  it('states the box the loaded image takes: its own size, within the column and the height cap', () => {
    expect(imageBoxStyle({ width: 1200, height: 300 }, '10rem')).toEqual({
      width: 'min(1200px, 100%, calc(10rem * 1200 / 300))',
      aspectRatio: '1200 / 300',
    });
  });

  it('leaves the image to size itself without a stored size', () => {
    for (const size of [undefined, null, {}, { width: 0, height: 300 }, { width: 400 }]) {
      expect(imageBoxStyle(size, '6rem')).toBeUndefined();
    }
  });
});
