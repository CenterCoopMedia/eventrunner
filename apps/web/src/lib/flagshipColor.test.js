import { expect, it } from 'vitest';
import { inkOn } from './flagshipColor.js';

const hex = (r, g, b) => `#${[r, g, b].map((channel) => channel.toString(16).padStart(2, '0')).join('')}`;
const luminance = (rgb) => rgb.map((channel) => channel / 255)
  .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  .reduce((sum, channel, at) => sum + channel * [0.2126, 0.7152, 0.0722][at], 0);

it('picks an ink that reads at 4.5:1 on every color', () => {
  for (let r = 0; r <= 255; r += 15) for (let g = 0; g <= 255; g += 15) for (let b = 0; b <= 255; b += 15) {
    const ground = luminance([r, g, b]);
    const contrast = inkOn(hex(r, g, b)) === 'black' ? (ground + 0.05) / 0.05 : 1.05 / (ground + 0.05);
    if (contrast < 4.5) throw new Error(`${hex(r, g, b)} reads at ${contrast}`);
  }
  expect(inkOn(hex(255, 255, 255))).toBe('black');
  expect(inkOn(hex(0, 0, 0))).toBe('white');
});
