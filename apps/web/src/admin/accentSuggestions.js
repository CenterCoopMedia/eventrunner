// Accent colors taken from the home page image (#1736). Pure color work,
// except readImagePixels, which draws the image small on a canvas.
import { BRAND_MIN_CONTRAST, contrastRatio, rgbToHex, stepToContrast } from 'shared/theme';

export const MAX_SUGGESTIONS = 5;
const SAMPLE_EDGE = 96;
// The gap between a pixel's strongest and weakest channel. Below it the
// pixel reads as grey, black or white, which is no accent.
const MIN_CHROMA = 48;
// A hue this rare is noise at an edge, not a color of the image.
const MIN_SHARE = 0.005;
// Two suggestions closer than this look the same.
const MIN_DISTANCE = 40;

// One name for each 30 degrees of hue, so no two suggestions share a name.
const HUE_NAMES = ['Red', 'Orange', 'Yellow', 'Lime', 'Green', 'Mint', 'Cyan', 'Sky blue', 'Blue', 'Purple', 'Magenta', 'Pink'];

function hueSector([r, g, b], max, chroma) {
  const sixth = max === r ? (g - b) / chroma : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4;
  return ((Math.round(sixth * 2) % 12) + 12) % 12;
}

/**
 * The image's clear colors, the most present and vivid first.
 *
 * @param {ArrayLike<number>} pixels RGBA, four values for each pixel
 * @returns {{ name: string, rgb: number[] }[]} at most one for each hue name
 */
export function imageColors(pixels) {
  const groups = HUE_NAMES.map((name) => ({ name, count: 0, weight: 0, sum: [0, 0, 0] }));
  let opaque = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    opaque += 1;
    const rgb = [pixels[i], pixels[i + 1], pixels[i + 2]];
    const max = Math.max(...rgb);
    const chroma = max - Math.min(...rgb);
    if (chroma < MIN_CHROMA) continue;
    const group = groups[hueSector(rgb, max, chroma)];
    group.count += 1;
    group.weight += chroma;
    // Vivid pixels count for more, so the average does not turn to mud.
    rgb.forEach((channel, index) => { group.sum[index] += channel * chroma; });
  }
  return groups
    .filter((group) => group.count > 0 && group.count >= opaque * MIN_SHARE)
    .sort((a, b) => b.weight - a.weight)
    .map(({ name, weight, sum }) => {
      const rgb = sum.map((channel) => Math.round(channel / weight));
      // People call a dark orange brown.
      return { name: name === 'Orange' && Math.max(...rgb) < 170 ? 'Brown' : name, rgb };
    });
}

const distance = (a, b) => Math.hypot(...a.map((channel, index) => channel - b[index]));

/**
 * The color, moved until it passes on the ground. On a mid-tone ground
 * stepToContrast goes toward white, which cannot pass there. Black can, so
 * the color is darkened instead.
 */
function passing(rgb, ground) {
  const stepped = stepToContrast(rgb, ground, BRAND_MIN_CONTRAST);
  if (contrastRatio(stepped, ground) >= BRAND_MIN_CONTRAST) return stepped;
  for (let keep = 0.99; keep > 0; keep -= 0.01) {
    const darker = rgb.map((channel) => Math.round(channel * keep));
    if (contrastRatio(darker, ground) >= BRAND_MIN_CONTRAST) return darker;
  }
  return [0, 0, 0];
}

/**
 * Each color as an accent that passes Branding's contrast check on the page
 * background of both modes. Colors that come out alike are offered once.
 *
 * @param {{ name: string, rgb: number[] }[]} colors
 * @param {{ light: { surface: number[] }, dark: { surface: number[] } }} palettes
 * @returns {{ name: string, light: string, dark: string }[]} hex accents
 */
export function suggestAccents(colors, palettes) {
  const picked = [];
  for (const { name, rgb } of colors) {
    if (picked.length === MAX_SUGGESTIONS) break;
    const light = passing(rgb, palettes.light.surface);
    const dark = passing(rgb, palettes.dark.surface);
    if (picked.some((other) => distance(other.light, light) < MIN_DISTANCE && distance(other.dark, dark) < MIN_DISTANCE)) continue;
    picked.push({ name, light, dark });
  }
  return picked.map(({ name, light, dark }) => ({ name, light: rgbToHex(light), dark: rgbToHex(dark) }));
}

/**
 * The image's pixels at a small size. Rejects when the image does not load
 * or its site does not let another site read it.
 *
 * @param {string} src
 * @returns {Promise<Uint8ClampedArray>}
 */
export async function readImagePixels(src) {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error('The image did not load.'));
    image.src = src;
  });
  const scale = Math.min(1, SAMPLE_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return context.getImageData(0, 0, canvas.width, canvas.height).data;
}
