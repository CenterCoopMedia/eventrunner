'use strict';

/**
 * GENERATED FILE — do not edit by hand.
 *
 * WHAT THE PUBLIC SHELL READS at first paint: each style's id, shape,
 * motif default and option defaults (shared/themeAppearance). The
 * palettes, type maps and admin tokens are `presetCatalog.cjs`, which
 * only the admin, the config validator and Cloud Functions load.
 *
 * Source of truth: design/tokens/presets/*.json and design/tokens/motifs.json.
 * Regenerate with `node scripts/build-preset-catalog.cjs`.
 * `scripts/build-preset-catalog.test.cjs` fails when this file is stale.
 */

const PRESET_APPEARANCE = Object.freeze({
  civic: {
    id: 'civic',
    shape: {
      radius: 'small',
      texture: 'flat',
      density: 'comfortable',
    },
    motifSet: 'none',
    optionDefaults: {
      headingFace: 'merriweather',
      nameplate: 'institutional-letterhead',
      component: 'posted-agenda',
      longReadOpening: 'plain',
      quote: 'ruled-minute',
      directory: 'ruled-entries',
      sectionBoundary: 'rule-and-folio',
      tableRules: 'full-grid',
    },
    siteStyle: {},
  },
  newsroom: {
    id: 'newsroom',
    shape: {
      radius: 'small',
      texture: 'flat',
      density: 'comfortable',
    },
    motifSet: 'none',
    optionDefaults: {
      headingFace: 'fraunces',
      nameplate: 'rule-bounded-bar',
      component: 'hairline-row',
      longReadOpening: 'standfirst',
      quote: 'ruled-with-mark',
      directory: 'portrait-shelf',
      sectionBoundary: 'rule-and-folio',
      tableRules: 'ruled-head',
    },
    siteStyle: {},
  },
  broadsheet: {
    id: 'broadsheet',
    shape: {
      radius: 'sharp',
      texture: 'flat',
      density: 'tight',
    },
    motifSet: 'none',
    optionDefaults: {
      headingFace: 'libre-caslon-display',
      nameplate: 'full-measure',
      component: 'ruled-programme',
      longReadOpening: 'drop-cap',
      quote: 'centred-mark',
      directory: 'agate-directory',
      sectionBoundary: 'rule-and-folio',
      tableRules: 'full-grid',
    },
    siteStyle: {},
  },
  atlas: {
    id: 'atlas',
    shape: {
      radius: 'sharp',
      texture: 'flat',
      density: 'tight',
    },
    motifSet: 'cartographic',
    optionDefaults: {
      headingFace: 'overpass',
      nameplate: 'corner-title-block',
      component: 'departure-board',
      longReadOpening: 'plain',
      quote: 'route-line',
      directory: 'gazetteer',
      sectionBoundary: 'rule-and-folio',
      tableRules: 'full-grid',
    },
    siteStyle: {},
  },
  'field-guide': {
    id: 'field-guide',
    shape: {
      radius: 'sharp',
      texture: 'flat',
      density: 'comfortable',
    },
    motifSet: 'botanical',
    optionDefaults: {
      headingFace: 'besley',
      nameplate: 'framed-title-page',
      component: 'specimen-label',
      marginalia: 'off',
      longReadOpening: 'drop-cap',
      quote: 'field-note',
      directory: 'specimen-plates',
      sectionBoundary: 'rule-and-folio',
      tableRules: 'ruled-head',
    },
    siteStyle: {},
  },
  zine: {
    id: 'zine',
    shape: {
      radius: 'sharp',
      texture: 'paper',
      density: 'loose',
    },
    motifSet: 'none',
    optionDefaults: {
      headingFace: 'karrik',
      nameplate: 'full-sheet',
      component: 'flat-block',
      marginalia: 'off',
      longReadOpening: 'plain',
      quote: 'handwritten',
      directory: 'contact-sheet',
      sectionBoundary: 'rule-and-folio',
      tableRules: 'ruled-head',
    },
    siteStyle: {},
  },
  sketchbook: {
    id: 'sketchbook',
    shape: {
      radius: 'soft',
      texture: 'paper',
      density: 'comfortable',
    },
    motifSet: 'none',
    optionDefaults: {
      headingFace: 'playfair',
      nameplate: 'centred-sign',
      component: 'hairline-row',
      longReadOpening: 'standfirst',
      quote: 'handwritten',
      directory: 'tall-portraits',
      sectionBoundary: 'rule-and-folio',
      tableRules: 'ruled-head',
    },
    siteStyle: {
      movement: 'gentle',
      loadingScreen: 'logo',
      cards: 'sketch',
      buttons: 'offset',
      headlineAccent: 'handwritten',
      scheduleLayout: 'cards',
      sessionPage: 'save-first',
    },
  },
  gallery: {
    id: 'gallery',
    shape: {
      radius: 'sharp',
      texture: 'flat',
      density: 'comfortable',
    },
    motifSet: 'none',
    optionDefaults: {
      headingFace: 'libre-franklin',
      nameplate: 'wall-text',
      component: 'hairline-row',
      longReadOpening: 'standfirst',
      quote: 'mark-only',
      directory: 'portrait-shelf',
      sectionBoundary: 'rule-only',
      tableRules: 'hairline-rows',
    },
    siteStyle: {
      scheduleLayout: 'cards',
      sessionPage: 'save-first',
    },
    homeForm: 'wall-label',
  },
  listings: {
    id: 'listings',
    shape: {
      radius: 'sharp',
      texture: 'flat',
      density: 'tight',
    },
    motifSet: 'none',
    optionDefaults: {
      headingFace: 'archivo-condensed',
      nameplate: 'rule-bounded-bar',
      component: 'hairline-row',
      longReadOpening: 'standfirst',
      quote: 'side-rule',
      directory: 'portrait-shelf',
      sectionBoundary: 'rule-only',
      tableRules: 'ruled-head',
    },
    siteStyle: {
      scheduleLayout: 'cards',
    },
    homeForm: 'lower-third',
  },
  playbill: {
    id: 'playbill',
    shape: {
      radius: 'sharp',
      texture: 'flat',
      density: 'airy',
    },
    motifSet: 'none',
    optionDefaults: {
      headingFace: 'young-serif',
      nameplate: 'centered-title',
      component: 'hairline-row',
      longReadOpening: 'standfirst',
      quote: 'side-rule',
      directory: 'portrait-shelf',
      sectionBoundary: 'rule-only',
      tableRules: 'ruled-head',
    },
    siteStyle: {
      scheduleLayout: 'cards',
    },
    homeForm: 'title-page',
  },
  mosaic: {
    id: 'mosaic',
    shape: {
      radius: 'sharp',
      texture: 'flat',
      density: 'comfortable',
    },
    motifSet: 'none',
    optionDefaults: {
      headingFace: 'archivo-condensed',
      nameplate: 'open-bar',
      component: 'hairline-row',
      longReadOpening: 'standfirst',
      quote: 'side-rule',
      directory: 'portrait-shelf',
      sectionBoundary: 'rule-only',
      tableRules: 'ruled-head',
    },
    siteStyle: {
      scheduleLayout: 'cards',
    },
    homeForm: 'tiles',
  },
  nclocal: {
    id: 'nclocal',
    shape: {
      radius: 'editorial',
      texture: 'flat',
      density: 'comfortable',
    },
    motifSet: 'none',
    optionDefaults: {
      headingFace: 'merriweather',
      nameplate: 'rule-bounded-bar',
      component: 'hairline-row',
      longReadOpening: 'standfirst',
      quote: 'ruled-with-mark',
      directory: 'portrait-shelf',
      sectionBoundary: 'rule-and-folio',
      tableRules: 'ruled-head',
    },
    siteStyle: {},
  },
});

const MOTIF_SET_IDS = Object.freeze([
  'none',
  'botanical',
  'fauna',
  'cartographic',
  'windowsill',
]);

module.exports = { PRESET_APPEARANCE, MOTIF_SET_IDS };
