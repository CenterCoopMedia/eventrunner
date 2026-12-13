'use strict';

/**
 * The width and height an image file states in its first bytes, for an
 * upload that has no size manifest (an SVG or GIF, or a file uploaded before
 * the image-size function ran). Reads PNG, GIF, WebP, JPEG and SVG headers.
 * Returns null when the bytes do not state a size, for example a JPEG whose
 * frame header lies past the bytes read.
 *
 * @param {Uint8Array} bytes the start of the file
 * @returns {{ width: number, height: number } | null}
 */
function readImageHeader(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = png(buf) || gif(buf) || webp(buf) || jpeg(buf) || svg(buf);
  return size && size.width > 0 && size.height > 0 ? size : null;
}

function png(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function gif(buf) {
  if (buf.length < 10 || !/^GIF8[79]a$/.test(buf.toString('latin1', 0, 6))) return null;
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
}

function webp(buf) {
  if (buf.length < 30 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('latin1', 12, 16);
  if (chunk === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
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
function jpeg(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 9 <= buf.length) {
    if (buf[offset] !== 0xff) return null;
    const marker = buf[offset + 1];
    if (marker === 0xff) { offset += 1; continue; }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: buf.readUInt16BE(offset + 7), height: buf.readUInt16BE(offset + 5) };
    }
    offset += 2 + buf.readUInt16BE(offset + 2);
  }
  return null;
}

// An SVG's size is its root width and height in pixels, or its viewBox.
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
  return box?.length === 4 && box.every(Number.isFinite) ? { width: box[2], height: box[3] } : null;
}

module.exports = { readImageHeader };
