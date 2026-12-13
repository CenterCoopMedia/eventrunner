// The public device stylesheets: index.css and the device rules that load
// with their components' chunks instead of the initial stylesheet (#1870).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const DEVICE_STYLESHEETS = Object.freeze([
  'index.css',
  'components/sessionBlock.css',
  'components/callingPoints.css',
  'components/transferLine.css',
  'components/editorial/routeMark.css',
  'components/editorial/specimenLabel.css',
]);

export const deviceCss = DEVICE_STYLESHEETS
  .map((file) => fs.readFileSync(path.join(src, file), 'utf8'))
  .join('\n');

const NO_PREFERENCE = '@media (prefers-reduced-motion: no-preference)';

/** Each block that opens with `marker`, whole, found by brace depth. */
function blocksAt(source, marker) {
  const blocks = [];
  for (let at = source.indexOf(marker); at !== -1; at = source.indexOf(marker, at + 1)) {
    let depth = 0;
    let index = source.indexOf('{', at);
    for (; index < source.length; index += 1) {
      if (source[index] === '{') depth += 1;
      if (source[index] === '}' && (depth -= 1) === 0) break;
    }
    blocks.push(source.slice(at, index + 1));
  }
  return blocks;
}

/**
 * Every `prefers-reduced-motion: no-preference` block, including those with
 * a second condition, such as `… no-preference) and (hover: hover)`.
 */
export function motionBlocks(source) {
  return blocksAt(source, NO_PREFERENCE);
}

/** The stylesheet a reader who asked for less motion gets. */
export function withoutMotionBlocks(source) {
  return motionBlocks(source).reduce((rest, block) => rest.replace(block, ''), source);
}
