'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const sharp = require('sharp');
const { readImageHeader } = require('./image-header.cjs');

const SIZE = { width: 300, height: 120 };

test('reads the size from the first bytes of each upload format', async () => {
  const base = sharp({ create: { ...SIZE, channels: 3, background: { r: 51, g: 102, b: 153 } } });
  const files = {
    png: await base.clone().png().toBuffer(),
    gif: await base.clone().gif().toBuffer(),
    jpeg: await base.clone().withExif({ IFD0: { Copyright: 'x'.repeat(20000) } }).jpeg().toBuffer(),
    'webp lossy': await base.clone().webp().toBuffer(),
    'webp lossless': await base.clone().webp({ lossless: true }).toBuffer(),
    'webp extended': await base.clone().ensureAlpha(0.5).webp().toBuffer(),
  };
  for (const [format, file] of Object.entries(files)) {
    assert.deepEqual(readImageHeader(file.subarray(0, 65536)), SIZE, format);
  }
});

test('reads the upright size of a turned photo, as the browser draws it', async () => {
  const base = sharp({ create: { ...SIZE, channels: 3, background: { r: 51, g: 102, b: 153 } } });
  const upright = { width: SIZE.height, height: SIZE.width };
  const files = {
    jpeg: await base.clone().jpeg().withMetadata({ orientation: 6 }).toBuffer(),
    png: await base.clone().png().withMetadata({ orientation: 8 }).toBuffer(),
    webp: await base.clone().webp().withMetadata({ orientation: 5 }).toBuffer(),
  };
  for (const [format, file] of Object.entries(files)) {
    assert.deepEqual(readImageHeader(file.subarray(0, 65536)), upright, format);
  }
  const flipped = await base.clone().jpeg().withMetadata({ orientation: 3 }).toBuffer();
  assert.deepEqual(readImageHeader(flipped), SIZE);
  // A WebP's EXIF follows the image data; cut off before it, the size is unknown.
  const webp = files.webp;
  assert.equal(readImageHeader(webp.subarray(0, webp.indexOf('EXIF'))), null);
});

test('leaves the size unknown when the bytes read end before the EXIF orientation', async () => {
  // A valid PNG with a 70 KB text chunk ahead of its eXIf chunk, so a 64 KB
  // read ends before the orientation.
  const turned = await sharp({ create: { ...SIZE, channels: 3, background: { r: 51, g: 102, b: 153 } } })
    .png().withMetadata({ orientation: 6 }).toBuffer();
  const ihdrEnd = 8 + 25;
  const text = Buffer.concat([Buffer.from('Comment\0', 'latin1'), Buffer.alloc(70000, 'x')]);
  const chunk = Buffer.alloc(12 + text.length);
  chunk.writeUInt32BE(text.length, 0);
  chunk.write('tEXt', 4, 'latin1');
  text.copy(chunk, 8);
  chunk.writeUInt32BE(zlib.crc32(chunk.subarray(4, 8 + text.length)), 8 + text.length);
  const file = Buffer.concat([turned.subarray(0, ihdrEnd), chunk, turned.subarray(ihdrEnd)]);
  assert.equal((await sharp(file).metadata()).orientation, 6);
  assert.deepEqual(readImageHeader(file), { width: SIZE.height, height: SIZE.width });
  assert.equal(readImageHeader(file.subarray(0, 65536)), null);
  // A WebP cut inside its EXIF chunk is unknown too.
  const webp = await sharp({ create: { ...SIZE, channels: 3, background: { r: 51, g: 102, b: 153 } } })
    .webp().withMetadata({ orientation: 6 }).toBuffer();
  assert.equal(readImageHeader(webp.subarray(0, webp.indexOf('EXIF') + 12)), null);
});

test('reads an SVG size in pixels, taking a missing side from the viewBox', () => {
  const read = (text) => readImageHeader(Buffer.from(text));
  assert.deepEqual(read('<?xml version="1.0"?><svg width="300px" height="120" viewBox="0 0 30 30"/>'), SIZE);
  assert.deepEqual(read('<svg width="300" viewBox="0, 0, 30, 12"></svg>'), SIZE);
  assert.deepEqual(read('<svg height="120px" viewBox="0 0 5 2"></svg>'), SIZE);
  // A viewBox sets proportions only: without a size in pixels there is none to read.
  assert.equal(read('<svg width="100%" viewBox="0 0 300 120"></svg>'), null);
  assert.equal(read('<svg viewBox="0 0 300 120"></svg>'), null);
  assert.equal(read('<svg width="10em" height="4em"></svg>'), null);
});

test('returns null when the bytes state no size', () => {
  assert.equal(readImageHeader(Buffer.from('not an image')), null);
  assert.equal(readImageHeader(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])), null);
});
