import { describe, expect, it } from 'vitest';
import { safeImageSrc } from './safeImageSrc.js';

describe('safeImageSrc', () => {
  it('keeps web, local file and page-relative addresses', () => {
    expect(safeImageSrc('https://example.test/o/a.png?alt=media')).toBe('https://example.test/o/a.png?alt=media');
    expect(safeImageSrc('http://localhost:9199/v0/b/x/o/a.png')).toBe('http://localhost:9199/v0/b/x/o/a.png');
    expect(safeImageSrc('/branding/logo.svg')).toBe('/branding/logo.svg');
    expect(safeImageSrc('blob:http://localhost/1234')).toBe('blob:http://localhost/1234');
  });

  it('percent-encodes quotes and angle brackets', () => {
    expect(safeImageSrc('/branding/a"b<c>\'d.png')).toBe('/branding/a%22b%3Cc%3E%27d.png');
  });

  it('draws nothing for any other scheme or an empty value', () => {
    expect(safeImageSrc('javascript:alert(1)')).toBeNull();
    expect(safeImageSrc(' JavaScript:alert(1)')).toBeNull();
    expect(safeImageSrc('data:text/html,<b>x</b>')).toBeNull();
    expect(safeImageSrc('')).toBeNull();
    expect(safeImageSrc(null)).toBeNull();
    expect(safeImageSrc(42)).toBeNull();
  });
});
