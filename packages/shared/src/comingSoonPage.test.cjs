'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  COMING_SOON_DEFAULT_LABEL,
  comingSoonPageErrors,
  resolveComingSoonPage,
  minimumBackgroundOverlay,
  backgroundOverlayOpacity,
} = require('./comingSoonPage.cjs');
const { contrastRatio } = require('./theme.cjs');

test('a site with no saved coming-soon page shows the built-in page', () => {
  for (const page of [undefined, null, {}, { label: '  ', headline: '', message: '<p><br></p>', image: null }]) {
    assert.deepEqual(resolveComingSoonPage(page, 'Example Summit'), {
      label: COMING_SOON_DEFAULT_LABEL,
      headline: 'Example Summit',
      message: null,
      image: null,
      imageAlt: '',
      imageLayout: 'right',
      imageFade: 50,
      imageFocusX: 50,
      imageFocusY: 50,
      showRegistration: true,
      showPitch: true,
    }, JSON.stringify(page));
  }
  assert.equal(COMING_SOON_DEFAULT_LABEL, 'Coming soon');
});

test('saved values replace the built-in text, and the buttons can be hidden', () => {
  const page = {
    label: ' Opening soon ',
    headline: 'See you in May',
    message: '<p>Tickets soon.</p>',
    image: 'cms-images/a1/hall.jpg',
    imageAlt: 'The hall',
    imageLayout: 'background',
    imageFade: 0,
    imageFocusX: 20,
    imageFocusY: 100,
    showRegistration: false,
    showPitch: false,
  };
  assert.deepEqual(resolveComingSoonPage(page, 'Example Summit'), {
    label: 'Opening soon',
    headline: 'See you in May',
    message: '<p>Tickets soon.</p>',
    image: 'cms-images/a1/hall.jpg',
    imageAlt: 'The hall',
    imageLayout: 'background',
    imageFade: 0,
    imageFocusX: 20,
    imageFocusY: 100,
    showRegistration: false,
    showPitch: false,
  });
});

test('comingSoonPageErrors accepts nothing saved and a cleared value, and names each problem', () => {
  assert.deepEqual(comingSoonPageErrors(undefined), []);
  assert.deepEqual(comingSoonPageErrors(null), []);
  assert.deepEqual(comingSoonPageErrors({ label: null, image: null, showPitch: null }), []);
  assert.deepEqual(comingSoonPageErrors('Coming soon'), ['comingSoonPage: must be an object or null']);
  assert.deepEqual(comingSoonPageErrors({ label: 'x'.repeat(41), headline: 7 }), [
    'comingSoonPage.label: must be at most 40 characters',
    'comingSoonPage.headline: must be text or null',
  ]);
  assert.deepEqual(comingSoonPageErrors({ image: 'profile-photos/u1/me.jpg', imageAlt: 'Me' }), [
    'comingSoonPage.image: must be under cms-images/ or branding/; choose the image from the media library',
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
});

// Every fade setting keeps each text color at AA over any image: a pixel
// blends to a luminance between the all-black and all-white cases.
test('every fade setting keeps the text at AA over a black, white or mid-gray image', () => {
  const themes = [
    { surface: [250, 250, 248], texts: [[20, 20, 20], [92, 92, 92], [0, 82, 147]] },
    { surface: [18, 18, 20], texts: [[240, 240, 240], [175, 175, 180], [125, 180, 255]] },
    { surface: [255, 236, 200], texts: [[60, 30, 0], [110, 70, 30]] },
  ];
  const blend = (over, under, alpha) => over.map((c, i) => c * alpha + under[i] * (1 - alpha));
  for (const { surface, texts } of themes) {
    const minimum = minimumBackgroundOverlay(surface, texts);
    assert.ok(minimum > 0 && minimum <= 1);
    for (let fade = 0; fade <= 100; fade += 5) {
      const opacity = backgroundOverlayOpacity(minimum, fade);
      for (const pixel of [[0, 0, 0], [255, 255, 255], [128, 128, 128], [255, 0, 0], [0, 0, 255]]) {
        const ground = blend(surface, pixel, opacity);
        for (const text of texts) assert.ok(contrastRatio(text, ground) >= 4.5, `${fade} ${pixel} ${text}`);
      }
    }
    assert.equal(backgroundOverlayOpacity(minimum, 0), minimum);
    assert.equal(backgroundOverlayOpacity(minimum, 100), 1);
  }
  // A text color that cannot read on its own surface leaves the image hidden.
  assert.equal(minimumBackgroundOverlay([128, 128, 128], [[130, 130, 130]]), 1);
});
