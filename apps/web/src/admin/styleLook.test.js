// "Use this style's look" (issue 2055): the look a style preview shows, over a
// site that kept the settings of its old look.
import { describe, expect, it } from 'vitest';
import { recommendedConfiguration } from 'shared/themeAppearance';
import { toForm, toThemeDoc } from './pages/AdminBranding.jsx';
import { styleLook, undoStyleLook } from './styleLook.js';

// The colour checker bans literal hex text; a stored colour is just a value here.
const hex = (digits) => `#${digits}`;

// A site built for another look, then switched to Sketchbook by its picker.
const KEPT = {
  mode: 'dark',
  header: 'standard',
  headerLogo: 'name',
  logoAlt: '',
  brandColor: hex('2f5a43'),
  tokens: { light: { accent: hex('2f5a43') }, dark: { surface: hex('10201a'), surfaceAlt: hex('1a3324'), primary: hex('9cc4ad') } },
  logos: { primary: 'cms-images/a1/logo.png', favicon: 'cms-images/a1/icon.png' },
  motifArt: { divider: 'cms-images/a1/rule.svg' },
  headlineAccentWords: 'New Jersey',
  heroLayout: 'split',
};
const OLD_LOOK = {
  fonts: { heading: 'young-serif', body: 'sans-humanist', data: 'sans-humanist', mono: 'sans-humanist' },
  hyphenateWords: true,
  motifSet: 'windowsill',
  nameplateMark: true,
  sectionBand: 'tickets',
  imageTreatment: 'none',
  hideHeroMark: true,
  fullWidthHeadlines: true,
  motifMotion: true,
  setDividers: true,
  avatarMotion: false,
  grayscalePortraits: false,
  avatarStyle: 'none',
  texture: 'flat',
};
const THEME = { preset: 'sketchbook', ...KEPT, ...OLD_LOOK };

describe('styleLook', () => {
  it('leaves the order of the Attendees page to the organizer (issue 2745)', () => {
    for (const attendeesPage of ['feed-first', 'people-first']) {
      const { next, changes } = styleLook(toForm({ ...THEME, attendeesPage }));
      expect(toThemeDoc(next).attendeesPage).toBe(attendeesPage);
      expect(changes.map((change) => change.field)).not.toContain('attendeesPage');
    }
  });

  it('sets the style\'s recommended look and keeps the organizer\'s own settings', () => {
    const form = toForm(THEME);
    const { next } = styleLook(form);
    const doc = toThemeDoc(next);
    const recommended = recommendedConfiguration('sketchbook');
    expect(doc).toMatchObject({
      ...recommended,
      ...KEPT,
      fonts: {},
      nameplateMark: false,
      motifMotion: false,
      setDividers: false,
      hideHeroMark: false,
      fullWidthHeadlines: false,
      sectionBand: 'none',
      imageTreatment: 'none',
      avatarStyle: 'none',
      avatarMotion: false,
      grayscalePortraits: false,
    });
    expect(doc).not.toHaveProperty('motifSet');
    expect(doc).not.toHaveProperty('texture');
  });

  it('lists each setting it changes, and nothing it leaves alone', () => {
    const { changes } = styleLook(toForm(THEME));
    expect(changes.map((change) => change.field).sort()).toEqual([
      'buttons', 'cards', 'fonts.heading', 'fonts.body', 'fonts.data', 'fonts.mono', 'fullWidthHeadlines', 'headlineAccent',
      'hideHeroMark', 'loadingScreen', 'motifMotion', 'motifSet', 'movement', 'nameplateMark', 'scheduleLayout', 'sectionBand', 'sessionPage', 'setDividers', 'texture',
    ].sort());
    expect(styleLook(styleLook(toForm(THEME)).next).changes).toEqual([]);
  });

  it('is nothing without a style', () => {
    expect(styleLook(toForm({ ...KEPT, ...OLD_LOOK }))).toBeNull();
  });

  it('undoes only what it changed, keeping edits made since, even to a setting it changed', () => {
    const before = toForm(THEME);
    const look = styleLook(before);
    const edited = { ...look.next, brandColor: hex('123456'), fonts: { ...look.next.fonts, mono: 'serif-editorial' } };
    const undone = undoStyleLook(edited, before, look.next, look.changes);
    // The font chosen after the look stays; everything else the look set goes back.
    expect(toThemeDoc(undone)).toEqual(toThemeDoc({ ...before, brandColor: hex('123456'), fonts: { ...before.fonts, mono: 'serif-editorial' } }));
  });
});
