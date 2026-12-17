'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  COMING_SOON_DEFAULT_LABEL,
  resolveComingSoonPage,
} = require('./comingSoonPage.cjs');
const { comingSoonPageErrors } = require('./comingSoonPageSchema.cjs');

test('a site with no saved coming-soon page shows the built-in page', () => {
  for (const page of [undefined, null, {}, { label: '  ', headline: '', message: '<p><br></p>', image: null }]) {
    assert.deepEqual(resolveComingSoonPage(page, 'Example Summit'), {
      label: COMING_SOON_DEFAULT_LABEL,
      labelSize: 'medium',
      labelStyle: 'text',
      labelTilt: 'none',
      dateSize: 'medium',
      headline: 'Example Summit',
      message: null,
      image: null,
      imageDark: null,
      alt: '',
      imageLayout: 'right',
      imageFade: 50,
      imageFocusX: 50,
      imageFocusY: 50,
      showRegistration: true,
      showPitch: true,
      actionsFirst: false,
    }, JSON.stringify(page));
  }
  assert.equal(COMING_SOON_DEFAULT_LABEL, 'Coming soon');
});

test('saved values replace the built-in text, and the buttons can be hidden', () => {
  const page = {
    label: ' Opening soon ',
    labelSize: 'large',
    labelStyle: 'tag',
    labelTilt: 'left',
    dateSize: 'large',
    headline: 'See you in May',
    message: '<p>Tickets soon.</p>',
    image: 'cms-images/a1/hall.jpg',
    imageDark: ' cms-images/a1/hall-night.jpg ',
    alt: 'The hall',
    imageLayout: 'background',
    imageFade: 0,
    imageFocusX: 20,
    imageFocusY: 100,
    showRegistration: false,
    showPitch: false,
    actionsFirst: true,
  };
  assert.deepEqual(resolveComingSoonPage(page, 'Example Summit'), {
    label: 'Opening soon',
    labelSize: 'large',
    labelStyle: 'tag',
    labelTilt: 'left',
    dateSize: 'large',
    headline: 'See you in May',
    message: '<p>Tickets soon.</p>',
    image: 'cms-images/a1/hall.jpg',
    imageDark: 'cms-images/a1/hall-night.jpg',
    alt: 'The hall',
    imageLayout: 'background',
    imageFade: 0,
    imageFocusX: 20,
    imageFocusY: 100,
    showRegistration: false,
    showPitch: false,
    actionsFirst: true,
  });
  // The dark picture goes with the image.
  assert.equal(resolveComingSoonPage({ imageDark: 'cms-images/a1/hall-night.jpg' }, 'Example Summit').imageDark, null);
});

test('comingSoonPageErrors accepts nothing saved and a cleared value, and names each problem', () => {
  assert.deepEqual(comingSoonPageErrors(undefined), []);
  assert.deepEqual(comingSoonPageErrors(null), []);
  assert.deepEqual(comingSoonPageErrors({ label: null, image: null, showPitch: null, actionsFirst: null }), []);
  assert.deepEqual(comingSoonPageErrors({ actionsFirst: 'yes' }), ['comingSoonPage.actionsFirst: must be true, false or null']);
  assert.deepEqual(comingSoonPageErrors('Coming soon'), ['comingSoonPage: must be an object or null']);
  assert.deepEqual(comingSoonPageErrors({ label: 'x'.repeat(41), headline: 7 }), [
    'comingSoonPage.label: must be at most 40 characters',
    'comingSoonPage.headline: must be text or null',
  ]);
  assert.deepEqual(comingSoonPageErrors({ image: 'profile-photos/u1/me.jpg', alt: 'Me' }), [
    'comingSoonPage.image: must be under cms-images/ or branding/; choose the image from the media library',
  ]);
});

test('comingSoonPageErrors checks the picture for dark mode like the image, and only with one (issue 2055)', () => {
  assert.deepEqual(comingSoonPageErrors({ image: 'cms-images/a1/x.jpg', alt: 'Hall', imageDark: 'cms-images/a1/x-night.jpg' }), []);
  assert.deepEqual(comingSoonPageErrors({ image: 'cms-images/a1/x.jpg', alt: 'Hall', imageDark: null }), []);
  assert.deepEqual(comingSoonPageErrors({ image: 'cms-images/a1/x.jpg', alt: 'Hall', imageDark: 'https://example.org/n.jpg' }), [
    'comingSoonPage.imageDark: must be a storage object path from the media library, not a URL',
  ]);
  assert.deepEqual(comingSoonPageErrors({ image: 'cms-images/a1/x.jpg', alt: 'Hall', imageDark: 'profile-photos/u1/me.jpg' }), [
    'comingSoonPage.imageDark: must be under cms-images/ or branding/; choose the image from the media library',
  ]);
  assert.deepEqual(comingSoonPageErrors({ imageDark: 'cms-images/a1/x-night.jpg' }), [
    'comingSoonPage.imageDark: choose the main image first; the dark picture takes its place on a dark page',
  ]);
});

test('comingSoonPageErrors names a bad layout and out-of-range settings', () => {
  assert.deepEqual(comingSoonPageErrors({ imageLayout: 'top', imageFade: 101, imageFocusX: 2.5, imageFocusY: '50' }), [
    'comingSoonPage.imageLayout: must be one of background, left, right or null',
    'comingSoonPage.imageFade: must be a whole number from 0 to 100, or null',
    'comingSoonPage.imageFocusX: must be a whole number from 0 to 100, or null',
    'comingSoonPage.imageFocusY: must be a whole number from 0 to 100, or null',
  ]);
  assert.deepEqual(comingSoonPageErrors({ imageLayout: 'left', imageFade: 0, imageFocusX: 100, imageFocusY: null }), []);
  assert.deepEqual(comingSoonPageErrors({ labelSize: 'huge', labelStyle: 'sticker', labelTilt: 5, dateSize: 'huge' }), [
    'comingSoonPage.labelSize: must be one of medium, small, large or null',
    'comingSoonPage.labelStyle: must be one of text, tag, hidden or null',
    'comingSoonPage.labelTilt: must be one of none, left, right or null',
    'comingSoonPage.dateSize: must be one of medium, large, xlarge or null',
  ]);
  assert.deepEqual(comingSoonPageErrors({ labelSize: 'small', labelStyle: 'hidden', labelTilt: null, dateSize: 'xlarge' }), []);
});

test('a message that is only a divider or a picture is kept, not replaced by the built-in text', () => {
  for (const message of ['<hr>', '<p><br></p><hr class="divider">', '<p><img src="cms-images/a1/x.jpg" alt=""></p>']) {
    assert.equal(resolveComingSoonPage({ message }, 'Example Summit').message, message);
  }
});
