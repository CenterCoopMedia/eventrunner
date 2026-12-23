'use strict';

const { THEME_LOGO_SLOTS, THEME_LOGO_ALT_MAX, THEME_MOTIF_ART_SLOTS } = require('shared/theme');
const { storageObjectPath } = require('shared/venue');
const { imageCaptionAssetId } = require('shared/imageCaption');
const { validateEmailDesign } = require('shared/emailDesign');
const { SMALL_EVENTS_COLLECTION, SMALL_EVENT_LIMITS } = require('shared/smallEvent');
const { galleryErrors } = require('../cms/blockTypes.cjs');
const { TIMELINE_COLLECTION, validateTimelineFields } = require('../cms/timeline.cjs');

const DESCRIPTION_FIELDS = ['alt', 'caption', 'credit'];

// Destructive usage warnings also look for links and prose containing a
// path. Replacement changes only the fields the site renders as images.
function imagePlacements(collection, id, doc) {
  const placements = [];
  const add = (keys, description = null, dark = null) => {
    const value = keys.reduce((record, key) => record?.[key], doc);
    if (typeof value === 'string' && value) placements.push({ keys, value, description, dark });
  };
  switch (collection.replace(/_drafts$/, '')) {
    case 'cmsContent':
      // The picture for dark mode shares the day picture's description, and
      // a replaced day picture takes it away (dark: the key it clears).
      if (doc?.blockType === 'image') add(['url'], 'library', 'darkUrl');
      if (doc?.blockType === 'image') add(['darkUrl']);
      if (doc?.blockType === 'banner') add(['image'], 'alt');
      if (doc?.blockType === 'gallery' && Array.isArray(doc.images)) {
        doc.images.forEach((_, index) => add(['images', index, 'url'], 'alt'));
      }
      break;
    case 'cmsUpdates':
      add(['featuredImage', 'url'], 'library');
      if (Array.isArray(doc?.content)) {
        doc.content.forEach((block, index) => {
          if (block?.type === 'image') add(['content', index, 'image', 'url'], 'library');
        });
      }
      break;
    case 'cmsOrganizations':
      add(['logoPath']);
      break;
    case TIMELINE_COLLECTION:
      add(['image'], 'alt');
      break;
    case SMALL_EVENTS_COLLECTION:
      add(['image'], 'alt');
      if (Array.isArray(doc?.people)) {
        // A photo is described by the person's name, which stays.
        doc.people.forEach((_, index) => add(['people', index, 'photo']));
      }
      if (Array.isArray(doc?.coOrganizers)) {
        // A logo is described by the co-organizer's name.
        doc.coOrganizers.forEach((_, index) => add(['coOrganizers', index, 'logo']));
      }
      break;
    case 'config':
      if (id === 'theme') {
        for (const slot of THEME_LOGO_SLOTS) add(['logos', slot]);
        for (const slot of THEME_MOTIF_ART_SLOTS) add(['motifArt', slot]);
      } else if (id === 'event') {
        add(['seo', 'defaultOgImagePath']);
        add(['venue', 'map', 'image'], 'library');
        add(['comingSoonPage', 'image'], 'alt', 'imageDark');
        add(['comingSoonPage', 'imageDark']);
        if (Array.isArray(doc?.coOrganizers)) {
          doc.coOrganizers.forEach((_, index) => add(['coOrganizers', index, 'logo']));
        }
      } else if (id === 'organizer') {
        // The organizer's name describes its logo.
        add(['logo']);
      } else if (id === 'email') {
        add(['headerImage'], 'alt');
        add(['logo']);
      }
      break;
  }
  return placements;
}

function namesAsset(value, path, bucket) {
  if (value.trim() === path) return true;
  if (!bucket) return false;
  try {
    const url = new URL(value);
    if (url.origin === 'https://firebasestorage.googleapis.com') {
      const match = /^\/v0\/b\/([^/]+)\/o\/([^/]+)$/.exec(url.pathname);
      return Boolean(match && decodeURIComponent(match[1]) === bucket && decodeURIComponent(match[2]) === path);
    }
    if (url.origin === 'https://storage.googleapis.com') {
      return decodeURIComponent(url.pathname) === `/${bucket}/${path}`;
    }
  } catch {
    // Other URLs and malformed data do not name this library asset.
  }
  return false;
}

function replacementReferences(doc, docPath, paths, bucket) {
  const [collection, id] = docPath.split('/');
  const label = [doc?.title, doc?.name, doc?.section && doc?.field && `${doc.section} · ${doc.field}`]
    .find((value) => typeof value === 'string' && value.trim())?.trim().slice(0, 120);
  return imagePlacements(collection, id, doc).flatMap(({ keys, value, description }) => (
    paths.filter((path) => namesAsset(value, path, bucket))
      .map((path) => ({ path, docPath, field: keys.join('.'), ...(label ? { label } : {}), ...(description ? {} : { described: false }) }))
  ));
}

// A translated description written for the old picture does not describe
// the new one, so a replacement that takes the new picture's description
// drops it in every language.
function withoutTranslated(translations, fields) {
  return Object.fromEntries(Object.entries(translations).flatMap(([language, values]) => {
    const kept = Object.fromEntries(Object.entries(values ?? {}).filter(([field]) => !fields.includes(field)));
    return Object.keys(kept).length ? [[language, kept]] : [];
  }));
}

function withReplacement(object, keys, offset, placement, source, target, keepDescription) {
  const key = keys[offset];
  const next = Array.isArray(object) ? [...object] : { ...object };
  if (offset < keys.length - 1) {
    next[key] = withReplacement(object[key], keys, offset + 1, placement, source, target, keepDescription);
    return next;
  }
  next[key] = target.path;
  if (!placement.description) return next;
  if (!keepDescription || typeof object.alt !== 'string') {
    next.alt = keepDescription ? source.alt : target.alt;
  }
  if (placement.description === 'alt') {
    if (!keepDescription && next.translations) next.translations = withoutTranslated(next.translations, ['alt']);
    return next;
  }
  if (keepDescription) {
    // Preserve the text inherited from the old asset, including an empty
    // caption or credit. The placement's own caption and translations stay.
    const inheritsFromSource = imageCaptionAssetId(placement.value) === source.id;
    const inherited = object.descriptionOverride?.assetId === source.id ? object.descriptionOverride : source;
    next.descriptionOverride = {
      assetId: target.id,
      caption: inheritsFromSource ? inherited.caption : '',
      credit: inheritsFromSource ? inherited.credit : '',
    };
    return next;
  }
  delete next.caption;
  delete next.credit;
  delete next.descriptionOverride;
  if (next.translations) next.translations = withoutTranslated(next.translations, DESCRIPTION_FIELDS);
  return next;
}

function withoutKey(object, parent, key) {
  if (parent.length === 0) {
    const { [key]: _dropped, ...rest } = object;
    return rest;
  }
  const [head, ...tail] = parent;
  return { ...object, [head]: withoutKey(object[head], tail, key) };
}

function replaceImageFields({ collection, id, doc, expected, source, target, bucket, keepDescription }) {
  const placements = new Map(imagePlacements(collection, id, doc).map((entry) => [entry.keys.join('.'), entry]));
  let next = doc;
  const changed = [];
  const failed = [];
  for (const field of expected) {
    const placement = placements.get(field);
    if (!placement || !namesAsset(placement.value, source.path, bucket)) {
      failed.push({ field, reason: 'This place changed after the usage check.' });
    } else {
      const parent = placement.keys.slice(0, -1);
      const currentAlt = parent.reduce((object, key) => object[key], doc).alt;
      const alt = keepDescription && typeof currentAlt === 'string' ? currentAlt.trim()
        : (keepDescription ? source.alt : target.alt);
      if (placement.description && !alt) {
        failed.push({ field, reason: 'Add an image description to the replacement or keep the current one.' });
        continue;
      }
      next = withReplacement(next, placement.keys, 0, placement, source, target, keepDescription);
      changed.push(field);
    }
  }
  // A picture for dark mode was made for the day picture it sits with, so a
  // replaced day picture drops it, as the editors do (imageReplacement.js),
  // unless the same replacement swaps that dark picture too.
  for (const field of changed) {
    const { keys, dark } = placements.get(field);
    const parent = keys.slice(0, -1);
    const darkField = [...parent, dark].join('.');
    if (dark && !changed.includes(darkField) && parent.reduce((object, key) => object?.[key], next)?.[dark] !== undefined) {
      next = withoutKey(next, parent, dark);
    }
  }
  if (changed.length > 0 && collection === 'config' && id === 'theme' && !keepDescription) {
    const footer = storageObjectPath(doc.logos?.footer);
    const footerSlot = footer?.split('/').length > 2 ? 'footer' : 'primary';
    const field = `logos.${footerSlot}`;
    if (changed.includes(field)) {
      if (target.alt.length > THEME_LOGO_ALT_MAX) {
        failed.push({ field, reason: `Use a replacement with at most ${THEME_LOGO_ALT_MAX} characters of alt text, or keep the current description.` });
      } else {
        next.logoAlt = target.alt;
      }
    }
  }
  if (changed.includes('image') && collection === SMALL_EVENTS_COLLECTION && next.alt.length > SMALL_EVENT_LIMITS.alt) {
    failed.push({ field: 'image', reason: `Use a replacement with at most ${SMALL_EVENT_LIMITS.alt} characters of alt text, or keep the current description.` });
  }
  if (changed.length > 0 && collection === 'config' && id === 'email') {
    // An email shows a copy that only some image types get.
    const refused = validateEmailDesign(next).errors.map((error) => error.split(': '));
    for (const field of changed) {
      const [, reason] = refused.find(([key]) => key === field || (field === 'headerImage' && key === 'alt')) ?? [];
      if (reason) failed.push({ field, reason: `This place needs another image: ${reason}.` });
    }
  }
  if (changed.length > 0 && (collection === 'cmsContent' || collection === TIMELINE_COLLECTION)) {
    if (collection === TIMELINE_COLLECTION) {
      const verdict = validateTimelineFields(next);
      if (!verdict.ok) failed.push({ field: 'image', reason: verdict.errors.join('; ') });
    } else if (next.blockType === 'gallery') {
      const [galleryError] = galleryErrors(next);
      if (galleryError) failed.push({ field: changed[0], reason: galleryError });
    }
    delete next.seeded;
    delete next.seededAt;
  }
  return { next, changed, failed };
}

module.exports = { replacementReferences, replaceImageFields };
