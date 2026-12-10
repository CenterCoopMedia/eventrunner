import { describe, expect, it } from 'vitest';
import { resolveRootAttributes } from './themeAttributes.js';

describe('resolveRootAttributes, photo style', () => {
  it.each([
    ['no field', {}],
    ['as uploaded', { imageTreatment: 'none' }],
    ['an unknown value', { imageTreatment: 'sepia' }],
  ])('writes no attribute with %s, so existing events render unchanged', (_label, theme) => {
    expect(resolveRootAttributes(theme).imageTreatment).toBeNull();
  });

  it('names the halftone treatment when chosen', () => {
    expect(resolveRootAttributes({ imageTreatment: 'halftone' }).imageTreatment).toBe('halftone');
  });
});
