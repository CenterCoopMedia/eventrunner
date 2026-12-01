// What a banner block draws (#1453), read once for the renderer and its
// loading placeholder. Stored data is CMS-authored and world-readable, so
// every field is checked here rather than trusted.
const BACKGROUNDS = ['picture', 'brand', 'gradient', 'band'];
// A picture banner's picture width and side (#1509); the first is the default.
const IMAGE_SIZES = ['theme', 'small', 'medium', 'large'];
const IMAGE_SIDES = ['end', 'start'];

function words(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

/**
 * @param {object} block a published banner block
 * @returns {null | { heading: string, text: string, background: string,
 *   image: { url: string, alt: string } | null, gradient: boolean,
 *   imageSize: string, imageSide: string,
 *   button: { label: string, url: string } | null }}
 */
export function bannerFields(block) {
  const heading = words(block?.heading);
  if (!heading) return null;
  const background = BACKGROUNDS.includes(block.background) ? block.background : BACKGROUNDS[0];
  const alt = words(block.alt);
  const image = background === 'picture' && words(block.image) && alt ? { url: block.image, alt } : null;
  const label = words(block.buttonLabel);
  const url = words(block.buttonUrl);
  return {
    heading,
    text: words(block.text),
    // A picture banner whose picture cannot be drawn falls back to the band.
    background: background === 'picture' && !image ? 'band' : background,
    image,
    // The shaded edge beside a picture (#1508): on unless stored as false.
    gradient: block.gradient !== false,
    imageSize: IMAGE_SIZES.includes(block.imageSize) ? block.imageSize : IMAGE_SIZES[0],
    imageSide: IMAGE_SIDES.includes(block.imageSide) ? block.imageSide : IMAGE_SIDES[0],
    button: label && url ? { label, url } : null,
  };
}
