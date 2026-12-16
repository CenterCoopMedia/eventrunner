import { describe, expect, it } from 'vitest';
import { blockWithReplacedImage, dropsDarkImage, replacedImageText, replacedImageTranslations, replacesStoredImage } from './imageReplacement.js';

const stored = { url: 'cms-images/a/old.jpg', caption: 'Old stage', credit: 'Old photographer' };
const RESET = '__reset__';

describe('caption and credit when a save replaces the picture', () => {
  it('changes nothing while the picture is the stored one, even after an undone edit', () => {
    expect(replacedImageText(stored, { ...stored, caption: 'Edited' }, { reset: RESET })).toBeNull();
    expect(replacesStoredImage('cms-images/a/old.jpg', ' cms-images/a/old.jpg ')).toBe(false);
  });

  it('resets the old picture’s untouched caption and credit', () => {
    expect(replacedImageText(stored, { ...stored, url: 'cms-images/b/new.jpg' }, { reset: RESET }))
      .toEqual({ caption: RESET, credit: RESET });
  });

  it('keeps text typed for the new picture and resets the rest', () => {
    expect(replacedImageText(stored, { ...stored, url: 'cms-images/b/new.jpg', credit: ' New photographer ' }, { reset: RESET }))
      .toEqual({ caption: RESET, credit: 'New photographer' });
  });

  it('resets a credit saved meanwhile for the old picture, and sends nothing for text never set', () => {
    expect(replacedImageText({ url: 'cms-images/a/old.jpg', credit: 'Added by a teammate' }, { url: 'cms-images/b/new.jpg' }, { reset: null }))
      .toEqual({ credit: null });
  });

  it('reads the venue map’s image key, and ignores a first picture or a cleared one', () => {
    expect(replacedImageText({ image: 'a.png', caption: 'Level one' }, { image: 'b.png', caption: 'Level one' }, { imageKey: 'image', reset: null }))
      .toEqual({ caption: null });
    expect(replacedImageText({ url: '' }, { url: 'cms-images/b/new.jpg', caption: 'x' }, { reset: RESET })).toBeNull();
    expect(replacedImageText(stored, { url: '' }, { reset: RESET })).toBeNull();
  });
});

describe('translated descriptions when a save replaces the picture', () => {
  const storedBlock = { url: 'old.jpg', translations: { es: { alt: 'Escenario', caption: 'Noche', label: 'Etiqueta' } } };

  it('drops translated alt text and caption written for the old picture, keeping other fields', () => {
    expect(replacedImageTranslations(storedBlock, storedBlock, { image: 'new.jpg' })).toEqual({ es: { label: 'Etiqueta' } });
  });

  it('keeps a translation staff changed, and changes nothing for the same picture', () => {
    const edited = { translations: { es: { alt: 'Nueva foto', caption: 'Noche' } } };
    expect(replacedImageTranslations(storedBlock, edited, { image: 'new.jpg' })).toEqual({ es: { alt: 'Nueva foto' } });
    expect(replacedImageTranslations(storedBlock, storedBlock, { image: 'old.jpg' })).toBeNull();
  });

  it('drops a language left empty', () => {
    const only = { url: 'old.jpg', translations: { es: { alt: 'Escenario' } } };
    expect(replacedImageTranslations(only, only, { image: 'new.jpg' })).toEqual({});
  });
});

describe('the picture for dark mode when a save replaces the picture (issue 2055)', () => {
  const day = { url: 'cms-images/a/old.jpg', darkUrl: 'cms-images/a/old-night.jpg', alt: 'Stage' };

  it('drops the old dark picture with the old picture, unless staff changed it', () => {
    expect(dropsDarkImage(day, { ...day, url: 'cms-images/b/new.jpg' })).toBe(true);
    expect(dropsDarkImage(day, { url: 'cms-images/b/new.jpg', darkUrl: 'cms-images/b/new-night.jpg' })).toBe(false);
    expect(dropsDarkImage(day, { url: 'cms-images/b/new.jpg', darkUrl: '' })).toBe(false);
    expect(dropsDarkImage(day, day)).toBe(false);
    expect(dropsDarkImage({ url: day.url }, { url: 'cms-images/b/new.jpg' })).toBe(false);
  });

  it('sends the reset only when asked for the dark key', () => {
    const next = { ...day, url: 'cms-images/b/new.jpg' };
    expect(replacedImageText(day, next, { darkKey: 'darkUrl', reset: RESET })).toEqual({ darkUrl: RESET });
    expect(replacedImageText(day, next, { reset: RESET })).toEqual({});
  });

  it('clears the block’s dark picture in the content a save sends', () => {
    const content = { blockType: 'image', values: { ...day, url: 'cms-images/b/new.jpg' } };
    expect(blockWithReplacedImage(content, day).values.darkUrl).toBe('');
    const chosen = { blockType: 'image', values: { ...day, url: 'cms-images/b/new.jpg', darkUrl: 'cms-images/b/new-night.jpg' } };
    expect(blockWithReplacedImage(chosen, day).values.darkUrl).toBe('cms-images/b/new-night.jpg');
  });
});
