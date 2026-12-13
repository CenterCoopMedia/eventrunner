'use strict';

/**
 * The width and height an image file states in its first bytes, for an
 * upload that has no size manifest (an SVG or GIF, or a file uploaded before
 * the image-size function ran). Reads PNG, GIF, WebP, JPEG and SVG headers.
 * The size is the upright one a browser draws: EXIF orientations 5 to 8 swap
 * the axes, as in the image-size function (functions/src/media/imageSizes.cjs).
 * Returns null when the bytes do not state a size, for example a JPEG whose
 * frame header lies past the bytes read.
 *
 * @param {Uint8Array} bytes the start of the file
 * @returns {{ width: number, height: number } | null}
 */
function readImageHeader(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = png(buf) || gif(buf) || webp(buf) || jpeg(buf) || svg(buf);
  // A null orientation is one the bytes read could not settle: the upright
  // size is unknown, so no size beats a wrong one.
  if (!(size?.width > 0 && size?.height > 0) || size.orientation === null) return null;
  const turned = size.orientation >= 5 && size.orientation <= 8;
  return turned ? { width: size.height, height: size.width } : { width: size.width, height: size.height };
}

// The orientation tag (0x0112) in IFD0 of an EXIF block: the TIFF byte-order
// mark, after an "Exif\0\0" prefix where the writer adds one. 1 (upright)
// when the tag is absent or the block is not TIFF; null when the bytes read
// end before the tag could be found.
function exifOrientation(buf, at) {
  const start = buf.toString('latin1', at, at + 6) === 'Exif\0\0' ? at + 6 : at;
  if (start + 8 > buf.length) return null;
  const order = buf.toString('latin1', start, start + 2);
  if (order !== 'II' && order !== 'MM') return 1;
  const u16 = (at) => (order === 'II' ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
  const u32 = (at) => (order === 'II' ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
  const ifd = start + u32(start + 4);
  if (ifd + 2 > buf.length) return null;
  for (let entry = ifd + 2, end = entry + 12 * u16(ifd); entry < end; entry += 12) {
    if (entry + 12 > buf.length) return null;
    if (u16(entry) === 0x0112) return u16(entry + 8);
  }
  return 1;
}

// A PNG's EXIF block is an eXIf chunk before the image data. Until the walk
// reaches the image data, an eXIf chunk may still follow.
function png(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  let orientation = null;
  for (let offset = 8; offset + 8 <= buf.length;) {
    const type = buf.toString('latin1', offset + 4, offset + 8);
    if (type === 'eXIf') { orientation = exifOrientation(buf, offset + 8); break; }
    if (type === 'IDAT') { orientation = 1; break; }
    offset += 12 + buf.readUInt32BE(offset);
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), orientation };
}

function gif(buf) {
  if (buf.length < 10 || !/^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return null;
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
}

function webp(buf) {
  if (buf.length < 30 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('latin1', 12, 16);
  if (chunk === 'VP8X') {
    // Only an extended file carries EXIF, in a chunk after the image data.
    // Its flag says it is there.
    let orientation = buf[20] & 0x08 ? null : 1;
    for (let offset = 12; orientation === null && offset + 8 <= buf.length;) {
      const size = buf.readUInt32LE(offset + 4);
      if (buf.toString('latin1', offset, offset + 4) === 'EXIF') { orientation = exifOrientation(buf, offset + 8); break; }
      offset += 8 + size + (size % 2);
    }
    return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1, orientation };
  }
  if (chunk === 'VP8L' && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ' && buf.readUIntBE(23, 3) === 0x9d012a) {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  return null;
}

// Walk the JPEG segments to the first frame header (SOF0-SOF15, except the
// DHT, JPG and DAC markers that share the range).
// The EXIF block is an APP1 segment that starts "Exif\0\0".
function jpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  let orientation = 1;
  while (offset + 9 <= buf.length) {
    if (buf[offset] !== 0xff) return null;
    const marker = buf[offset + 1];
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xe1 && buf.toString('latin1', offset + 4, offset + 10) === 'Exif\0\0') {
      orientation = exifOrientation(buf, offset + 4);
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5), orientation };
    }
    offset += 2 + buf.readUInt16BE(offset + 2);
  }
  return null;
}

// An SVG's size is its root width and height in pixels, or one of them with
// the other taken from the viewBox proportions. A viewBox alone sets only
// the proportions, not a size, so that file has no size to read.
function svg(buf) {
  const text = buf.toString('utf8');
  const root = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!root) return null;
  const attr = (name) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(root)?.[1].trim();
  const px = (value) => (value && /^\d+(\.\d+)?(px)?$/.test(value) ? Number.parseFloat(value) : null);
  const width = px(attr('width'));
  const height = px(attr('height'));
  if (width && height) return { width, height };
  const box = attr('viewBox')?.split(/[\s,]+/).map(Number);
  if (!(box?.length === 4 && box[2] > 0 && box[3] > 0)) return null;
  if (width) return { width, height: (width * box[3]) / box[2] };
  if (height) return { width: (height * box[2]) / box[3], height };
  return null;
}

module.exports = { readImageHeader };
