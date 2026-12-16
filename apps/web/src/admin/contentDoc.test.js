// Unit tests for the cmsContent form-state helpers (issue #61 follow-up).
// The editor-level flows (browse/create/edit/publish/delete) live in
// pages/AdminContent.test.jsx; this file pins the smaller, easy-to-get-wrong
// pieces those flows depend on: the shared Order control not colliding with
// stat/list_item/link_group's own registry `order` field, required-field
// validation, the type-switch stale-field cleanup, and the DELETE_FIELD_
// SENTINEL literal staying in lockstep with the backend's.
import { describe, expect, it } from 'vitest';
import * as contentCjs from '../../../../functions/src/cms/content.cjs';
import * as firestoreFakeCjs from '../../../../functions/src/cms/firestoreFake.cjs';
import * as contentBlockTypesCjs from '../../../../functions/src/cms/blockTypes.cjs';
import * as storeCjs from '../../../../functions/src/cms/store.cjs';
import {
  DELETE_FIELD_SENTINEL,
  blankContent,
  blockPlacements,
  contentBlockTitle,
  contentIdSource,
  copiedContentFields,
  previewContentDoc,
  staleFieldDeletions,
  toContentFields,
  toEditableContent,
  validateRequiredContent,
  valueFieldsOf,
} from './contentDoc.js';
import { GALLERY_MAX_IMAGES } from 'shared/blockTypes';
import { MAX_ALT_LENGTH } from 'shared/imageCaption';

describe('DELETE_FIELD_SENTINEL', () => {
  it('mirrors the backend content.cjs literal exactly', () => {
    const backend = contentCjs.default ?? contentCjs;
    expect(DELETE_FIELD_SENTINEL).toBe(backend.DELETE_FIELD_SENTINEL);
  });
});

describe('valueFieldsOf', () => {
  it('excludes the shared order field even for types that declare their own', () => {
    expect(valueFieldsOf('stat').map((f) => f.id)).toEqual([
      'value',
      'label',
      'takeaway',
      'description',
      'source',
      'alt',
    ]);
    expect(valueFieldsOf('list_item').map((f) => f.id)).toEqual(['text']);
    expect(valueFieldsOf('link_group').map((f) => f.id)).toEqual(['group', 'label', 'url']);
  });

  it('is unaffected for a type with no order field of its own', () => {
    expect(valueFieldsOf('image').map((f) => f.id)).toEqual([
      'url',
      'darkUrl',
      'alt',
      'caption',
      'credit',
      'captionMode',
      'captionAlign',
      'focalX',
      'focalY',
      'size',
      'alignment',
    ]);
  });

  it('is empty for an unknown or missing block type', () => {
    expect(valueFieldsOf('not-a-type')).toEqual([]);
    expect(valueFieldsOf(undefined)).toEqual([]);
  });
});

describe('toEditableContent / toContentFields round-trip', () => {
  it.each([
    [' Example.ORG/directions.pdf?q=parking#north ', 'https://example.org/directions.pdf?q=parking#north'],
    ['example.org', 'https://example.org/'],
    ['/travel#parking', '/travel#parking'],
    ['#parking', '#parking'],
    ['mailto:help@example.org', 'mailto:help@example.org'],
    ['tel:+15550100', 'tel:+15550100'],
    ['http://example.org', 'http://example.org'],
    ['https://example.org', 'https://example.org'],
    ['//example.org/path', '//example.org/path'],
    ['data:,sample', 'data:,sample'],
    ['example.org@other.example/path', 'example.org@other.example/path'],
    ['guide.html#parking', 'guide.html#parking'],
    ['agenda.PDF?download=1', 'agenda.PDF?download=1'],
    ['../guide.html', '../guide.html'],
  ])('serializes a Button destination %s as %s', (url, expected) => {
    const content = toEditableContent({ blockType: 'cta', url });
    expect(toContentFields(content).url).toBe(expected);
  });

  it('switches a copied embed to the event venue without retaining the old source', () => {
    const content = toEditableContent({
      blockType: 'map',
      label: 'Map of Test Hall',
      embedUrl: 'https://www.google.com/maps/embed?pb=fixture',
    });
    expect(content.values.useEventVenue).toBe(false);
    content.values.useEventVenue = true;
    expect(validateRequiredContent(content)).toEqual([]);
    expect(toContentFields(content)).toMatchObject({
      useEventVenue: true,
      embedUrl: DELETE_FIELD_SENTINEL,
      label: 'Map of Test Hall',
    });
  });
  it('preserves a paired variant and sends an explicit deletion when it is removed', () => {
    const translations = { es: { value: 'Bienvenidos' } };
    const editable = toEditableContent({ blockType: 'text', value: 'Welcome', translations });
    expect(toContentFields(editable)).toMatchObject({ value: 'Welcome', translations });
    expect(toContentFields({ ...editable, translations: {} }).translations).toBe(DELETE_FIELD_SENTINEL);
    expect(toContentFields(blankContent('text'))).not.toHaveProperty('translations');
  });
  it('reads a doc’s value fields and the shared order back out unchanged', () => {
    const doc = {
      blockType: 'stat',
      value: '450',
      label: 'attendees',
      takeaway: 'The hall is full',
      description: 'Confirmed registrations across all three days.',
      source: 'Registration list, read 1 September 2026.',
      alt: 'Confirmed registrations stand at 450.',
      order: 3,
      visible: true,
    };
    const editable = toEditableContent(doc, doc.blockType);
    expect(editable).toEqual({
      blockType: 'stat',
      order: 3,
      visible: true,
      values: {
        value: '450',
        label: 'attendees',
        takeaway: 'The hall is full',
        description: 'Confirmed registrations across all three days.',
        source: 'Registration list, read 1 September 2026.',
        alt: 'Confirmed registrations stand at 450.',
      },
    });
    expect(toContentFields(editable)).toEqual({
      blockType: 'stat',
      order: 3,
      value: '450',
      label: 'attendees',
      takeaway: 'The hall is full',
      description: 'Confirmed registrations across all three days.',
      source: 'Registration list, read 1 September 2026.',
      alt: 'Confirmed registrations stand at 450.',
    });
  });

  it('opens a legacy stat block with its four contract parts blank', () => {
    // Compat is law at the READ (design brief §2.1.1): a stored
    // `{ value, label }` block still loads. What the operator meets is four
    // empty required fields, which is what makes the next save bring the
    // block up to contract instead of quietly rewriting it as it was.
    const editable = toEditableContent({ blockType: 'stat', value: '420', label: 'Attendees' }, 'stat');
    expect(editable.values.takeaway).toBe('');
    expect(validateRequiredContent(editable).map((e) => e.field)).toEqual([
      'takeaway',
      'description',
      'source',
      'alt',
    ]);
  });

  it('never reads a per-type "order" field into the editable values', () => {
    // stat's registry entry declares its own `order` field; toEditableContent
    // must not surface it a second time under `values.order`.
    const editable = toEditableContent({ blockType: 'stat', order: 5 }, 'stat');
    expect(editable.values).not.toHaveProperty('order');
    expect(editable.order).toBe(5);
  });

  it('omits an unset optional numeric field rather than sending NaN', () => {
    const fields = toContentFields(blankContent('stat'));
    expect(fields).toEqual({
      blockType: 'stat',
      value: '',
      label: '',
      takeaway: '',
      description: '',
      source: '',
      alt: '',
    });
  });
});

describe('Rich text block titles', () => {
  const copiedMap = '&lt;iframe src=&quot;https://www.google.com/maps/embed?pb=fixture&quot;&gt;&lt;/iframe&gt;';
  it('uses the type name when the content contains only pasted markup', () => {
    const block = { blockType: 'richtext', field: 'lt-iframe-src', value: `<p><code>${copiedMap}</code></p>` };
    expect(contentBlockTitle(block)).toBe('Text');
    expect(contentIdSource(block)).toBe('richtext');
  });

  it('uses the label or the first readable words around formatted or encoded markup', () => {
    const block = {
      blockType: 'richtext',
      value: `<p>${copiedMap}</p><p><strong>Arriving</strong> after lunch &amp; checking in.</p>`,
    };
    expect(contentBlockTitle(block)).toBe('Arriving after lunch & checking in.');
    expect(contentBlockTitle({ ...block, label: 'Venue directions' })).toBe('Venue directions');
  });

  it('keeps comparison signs that are part of the text', () => {
    const block = { blockType: 'richtext', value: '<p>Kids &lt; 12 free, adults &gt; 65 save</p>' };
    expect(contentBlockTitle(block)).toBe('Kids < 12 free, adults > 65 save');
    expect(contentIdSource(block)).toBe('Kids < 12 free, adults > 65 save');
  });
});

describe('validateRequiredContent', () => {
  it('flags every empty required value field, skipping optional ones', () => {
    const content = blankContent('image'); // url + alt required, caption optional
    const errors = validateRequiredContent(content);
    expect(errors).toEqual([
      { field: 'url', message: 'Image: is required.' },
      { field: 'alt', message: 'Alt text: is required.' },
    ]);
  });

  it('passes once every required field has a non-blank value', () => {
    const content = blankContent('image');
    content.values.url = 'https://example.org/a.png';
    content.values.alt = 'A photo';
    expect(validateRequiredContent(content)).toEqual([]);
  });

  it('never treats a boolean field as "empty" — a checkbox always has a value', () => {
    const content = blankContent('cta'); // label + url required, external optional bool
    content.values.label = 'Apply';
    content.values.url = 'https://example.org';
    expect(validateRequiredContent(content)).toEqual([]);
  });

  it('treats empty editor markup as an empty required rich-text field', () => {
    for (const value of ['', '<p><br></p>', '<p>&nbsp;</p>']) {
      expect(validateRequiredContent({ blockType: 'richtext', values: { value } })).toEqual([
        { field: 'value', message: 'Text: is required.' },
      ]);
    }
    expect(validateRequiredContent({
      blockType: 'richtext',
      values: { value: '<p><strong>Formatted words</strong></p>' },
    })).toEqual([]);
  });

  it('requires a block type to be chosen at all', () => {
    expect(validateRequiredContent(blankContent(''))).toEqual([
      { field: 'blockType', message: 'blockType: choose a block type before saving.' },
    ]);
  });
});

describe('staleFieldDeletions', () => {
  it('is empty when there is no prior type, or the type did not change', () => {
    expect(staleFieldDeletions(null, 'stat')).toEqual({});
    expect(staleFieldDeletions('stat', 'stat')).toEqual({});
  });

  it('marks the prior type’s fields absent from the new type for deletion', () => {
    expect(staleFieldDeletions('cta', 'stat')).toEqual({
      url: DELETE_FIELD_SENTINEL,
      external: DELETE_FIELD_SENTINEL,
      size: DELETE_FIELD_SENTINEL,
      corners: DELETE_FIELD_SENTINEL,
      color: DELETE_FIELD_SENTINEL,
      textColor: DELETE_FIELD_SENTINEL,
    });
  });

  it('keeps a field name the two types share', () => {
    // Both cta and stat declare a 'label' field — switching between them
    // must not clear it, since the new type still uses that same key.
    const deletions = staleFieldDeletions('cta', 'stat');
    expect(deletions).not.toHaveProperty('label');
  });

  it('never marks the shared order field for deletion', () => {
    const deletions = staleFieldDeletions('stat', 'text');
    expect(deletions).not.toHaveProperty('order');
  });
});

// Review round (c2, finding 1): a blank number field on an existing block
// has to reach the server as a deletion. cmsUpdateContent merges the
// payload onto the stored draft, so a key the payload leaves out keeps its
// old value, and a sponsor package's cleared limit went on printing
// "Open to 3 sponsors".
// Codex review on #281: the page draws a limit only when it is a whole
// number of 1 or more, so the editor refuses any other value before a save.
describe('a sponsor package limit', () => {
  const values = (limit) => ({ name: 'Supporting', benefits: '<p>x</p>', limit });
  it('is refused on the field unless it is empty or a whole number of 1 or more', () => {
    for (const limit of ['-1', '0', '2.5', '1e400', 'three']) {
      expect(validateRequiredContent({ blockType: 'sponsor_package', values: values(limit) })).toEqual([
        { field: 'limit', message: 'limit: must be a whole number of 1 or more. Leave it empty for no limit.' },
      ]);
    }
    for (const limit of ['', '1', '12', ' 3 ']) {
      expect(validateRequiredContent({ blockType: 'sponsor_package', values: values(limit) })).toEqual([]);
    }
  });
});

describe('a cleared number field', () => {
  const STORED = Object.freeze({
    blockType: 'sponsor_package',
    section: 'sponsor_packages',
    field: 'supporting',
    name: 'Supporting',
    price: 'Illustrative figure: 3,000',
    limit: 3,
    benefits: '<p>Workshop materials.</p>',
    order: 1,
    visible: true,
  });

  function clearedLimit() {
    const editable = toEditableContent(STORED, STORED.blockType);
    expect(editable.values.limit).toBe(3);
    return toContentFields({ ...editable, values: { ...editable.values, limit: '' } });
  }

  it('is sent as the deletion sentinel, not left out', () => {
    expect(clearedLimit()).toMatchObject({ blockType: 'sponsor_package', limit: DELETE_FIELD_SENTINEL });
    // A filled number is still a number.
    expect(toContentFields({ ...toEditableContent(STORED), values: { ...toEditableContent(STORED).values, limit: '4' } }).limit).toBe(4);
  });

  it('leaves the stored draft without the key after the server merge', async () => {
    const { createCmsUpdateContentHandler } = contentCjs.default ?? contentCjs;
    const { makeFakeDb } = firestoreFakeCjs.default ?? firestoreFakeCjs;
    const db = makeFakeDb({
      'config/bootstrap': { adminEmails: ['admin@example.org'] },
      'cmsContent_drafts/sponsor_packages__supporting': { ...STORED, status: 'dirty' },
    });
    const res = { statusCode: null, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, set() { return this; } };
    await createCmsUpdateContentHandler({
      db,
      auth: { verifyIdToken: async () => ({ uid: 'admin-1', email: 'admin@example.org', email_verified: true }) },
      getConfig: async () => ({ bootstrap: { adminEmails: ['admin@example.org'] } }),
      now: () => 1_750_000_000_000,
      log: { warn() {}, error() {} },
    })({
      method: 'POST',
      headers: { authorization: 'Bearer admin-token' },
      body: { section: 'sponsor_packages', field: 'supporting', fields: clearedLimit() },
    }, res);
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    const draft = db.read('cmsContent_drafts', 'sponsor_packages__supporting');
    expect('limit' in draft).toBe(false);
    expect(draft.name).toBe('Supporting');
  });

  it('is dropped on a create, where there is nothing to delete', () => {
    const fields = toContentFields(blankContent('image'));
    expect(fields.focalX).toBe(DELETE_FIELD_SENTINEL);
    expect(fields.size).toBe(DELETE_FIELD_SENTINEL);
    expect(fields.alignment).toBe(DELETE_FIELD_SENTINEL);
    const { internals } = contentCjs.default ?? contentCjs;
    expect('focalX' in internals.omitDeletedFields(fields)).toBe(false);
  });
});

// #1176: a gallery's pictures are a list. The form keeps each picture's path
// and alt text, sends exactly those two keys, and names a picture with no
// alt text before the save.
describe('gallery content', () => {
  const stored = {
    section: 'details',
    field: 'photos',
    blockType: 'gallery',
    layout: 'carousel',
    images: [
      { url: 'cms-images/a1/hall.webp', alt: 'The main hall' },
      { url: 'cms-images/a2/panel.webp', alt: '  A panel  ', caption: 'not stored' },
    ],
  };

  it('round-trips the pictures and layout, trimming alt text and dropping other keys', () => {
    const editable = toEditableContent(stored);
    expect(editable.values.images).toEqual([
      { url: 'cms-images/a1/hall.webp', alt: 'The main hall' },
      { url: 'cms-images/a2/panel.webp', alt: '  A panel  ' },
    ]);
    expect(toContentFields(editable)).toEqual({
      blockType: 'gallery',
      layout: 'carousel',
      label: '',
      images: [
        { url: 'cms-images/a1/hall.webp', alt: 'The main hall' },
        { url: 'cms-images/a2/panel.webp', alt: 'A panel' },
      ],
    });
  });

  it('starts with grid selected and saves it with the first picture', () => {
    const fresh = blankContent('gallery');
    expect(fresh.values).toMatchObject({ layout: 'grid', images: [] });
    expect(validateRequiredContent(fresh).map((error) => error.field)).toEqual(['images']);
    fresh.values.images = [stored.images[0]];
    expect(validateRequiredContent(fresh)).toEqual([]);
    expect(toContentFields(fresh)).toMatchObject({ blockType: 'gallery', layout: 'grid' });
  });

  it('keeps a missing layout on an existing gallery and validates alt text', () => {
    const { layout, ...withoutLayout } = stored;
    const missingLayout = toEditableContent(withoutLayout);
    expect(missingLayout.values.layout).toBe('');
    expect(validateRequiredContent(missingLayout).map((error) => error.field)).toEqual(['layout']);
    const missingAlt = toEditableContent({ ...stored, images: [stored.images[0], { url: 'cms-images/a3/x.webp', alt: ' ' }] });
    expect(validateRequiredContent(missingAlt)).toEqual([
      { field: 'images.2.alt', message: 'Picture 2: needs alt text.' },
    ]);
  });

  it('refuses before the save what the server refuses: a long alt text and more than the cap', () => {
    const server = contentBlockTypesCjs.default ?? contentBlockTypesCjs;
    const longAlt = { url: 'cms-images/a1/hall.webp', alt: 'x'.repeat(MAX_ALT_LENGTH + 1) };
    expect(server.galleryErrors({ blockType: 'gallery', layout: 'grid', images: [longAlt] })).toHaveLength(1);
    expect(validateRequiredContent(toEditableContent({ ...stored, images: [longAlt] }))).toEqual([
      { field: 'images.1.alt', message: 'Picture 1: keep alt text under 500 characters.' },
    ]);
    const atMax = { ...longAlt, alt: 'x'.repeat(MAX_ALT_LENGTH) };
    expect(server.galleryErrors({ blockType: 'gallery', layout: 'grid', images: [atMax] })).toEqual([]);
    expect(validateRequiredContent(toEditableContent({ ...stored, images: [atMax] }))).toEqual([]);
    const twice = toEditableContent({ ...stored, images: [stored.images[0], stored.images[0]] });
    expect(validateRequiredContent(twice)).toEqual([{ field: 'images.2.url', message: 'Picture 2: is already in the gallery. Remove it.' }]);
    const tooMany = toEditableContent({ ...stored, images: Array.from({ length: GALLERY_MAX_IMAGES + 1 }, (_, i) => ({ url: `cms-images/a${i}/x.webp`, alt: 'A' })) });
    expect(validateRequiredContent(tooMany)).toEqual([{ field: 'images', message: 'Pictures: a gallery holds at most 24.' }]);
  });
});

describe('banner gradient switch', () => {
  const banner = { blockType: 'banner', heading: 'Join us', background: 'picture', image: 'cms-images/a/hall.jpg', alt: 'The hall' };

  it('is on for a new banner and for a banner saved before the switch existed', () => {
    expect(blankContent('banner').values.gradient).toBe(true);
    expect(toEditableContent(banner).values.gradient).toBe(true);
    expect(toEditableContent({ ...banner, gradient: false }).values.gradient).toBe(false);
  });

  it('stores false only when the gradient is off, and nothing on other backgrounds', () => {
    const on = toEditableContent(banner);
    expect(toContentFields(on).gradient).toBe(DELETE_FIELD_SENTINEL);
    expect(toContentFields({ ...on, values: { ...on.values, gradient: false } }).gradient).toBe(false);
    const brand = toEditableContent({ ...banner, background: 'brand', gradient: false });
    expect(toContentFields(brand).gradient).toBe(DELETE_FIELD_SENTINEL);
  });
});

describe('banner picture size and side', () => {
  const banner = { blockType: 'banner', heading: 'Join us', background: 'picture', image: 'cms-images/a/hall.jpg', alt: 'The hall' };

  it('keeps a chosen size and side, and drops them on other backgrounds', () => {
    const set = toEditableContent({ ...banner, imageSize: 'small', imageSide: 'start' });
    expect(toContentFields(set)).toMatchObject({ imageSize: 'small', imageSide: 'start' });
    const brand = toEditableContent({ ...banner, background: 'brand', imageSize: 'small', imageSide: 'start' });
    expect(toContentFields(brand)).toMatchObject({ imageSize: DELETE_FIELD_SENTINEL, imageSide: DELETE_FIELD_SENTINEL });
  });
});

describe('copiedContentFields', () => {
  it('copies every stored content field, an image description override included, at a new order', () => {
    const stored = {
      id: 'intro__photo', section: 'intro', field: 'photo', order: 2, visible: true, status: 'dirty', revision: 3,
      blockType: 'image', url: 'cms-images/a.jpg', alt: 'A hall', caption: '',
      descriptionOverride: { caption: 'Kept caption', credit: 'Kept credit' }, seeded: false,
    };
    expect(copiedContentFields(stored, 9)).toEqual({
      blockType: 'image', url: 'cms-images/a.jpg', alt: 'A hall', caption: '',
      descriptionOverride: { caption: 'Kept caption', credit: 'Kept credit' }, order: 9,
    });
  });

  it('never sends a key the store reserves, so the create call accepts the copy', () => {
    const reserved = (storeCjs.internals ?? storeCjs.default.internals).RESERVED_FIELDS;
    const stored = Object.fromEntries([...reserved, 'seeded', 'seededAt'].map((key) => [key, 'x']));
    expect(Object.keys(copiedContentFields({ ...stored, blockType: 'text', value: 'Hi' }, 1)).sort()).toEqual(['blockType', 'order', 'value']);
  });
});

describe('previewContentDoc', () => {
  it('draws the form without deletion markers and keeps the stored image description', () => {
    const content = { ...toEditableContent({ blockType: 'image', url: 'cms-images/b.jpg', alt: 'New' }), order: '' };
    const doc = previewContentDoc(content, {
      section: 'intro', field: 'photo', stored: { blockType: 'image', descriptionOverride: { caption: 'Kept' } },
    });
    expect(Object.values(doc)).not.toContain(DELETE_FIELD_SENTINEL);
    expect(doc).toMatchObject({ section: 'intro', field: 'photo', url: 'cms-images/b.jpg', alt: 'New', descriptionOverride: { caption: 'Kept' }, visible: true });
    expect(doc.order).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('draws a replaced picture without the untouched caption and credit of the old one, as the save will send it', () => {
    const stored = { blockType: 'image', url: 'cms-images/a.jpg', alt: 'Stage', caption: 'Opening night', credit: 'Photo A' };
    const content = { ...toEditableContent(stored), order: '' };
    content.values = { ...content.values, url: 'cms-images/b.jpg' };
    const doc = previewContentDoc(content, { section: 'intro', field: 'photo', stored });
    expect(doc.url).toBe('cms-images/b.jpg');
    // Cleared as the save clears them.
    expect(doc).toMatchObject({ caption: '', credit: '' });
    content.values = { ...content.values, credit: 'Photo B' };
    expect(previewContentDoc(content, { section: 'intro', field: 'photo', stored }).credit).toBe('Photo B');
    // The same picture keeps its text.
    expect(previewContentDoc({ ...toEditableContent(stored), order: '' }, { section: 'intro', field: 'photo', stored }).caption).toBe('Opening night');
  });

  it('keeps a seeded block seeded while the form is unchanged, and drops the mark after an edit', () => {
    const stored = { blockType: 'fact', label: 'When', value: 'June 3', seeded: true, publishedBy: 'init-event-script' };
    const content = toEditableContent(stored);
    const at = { section: 'info', field: 'when', stored };
    expect(previewContentDoc(content, { ...at, unchanged: true }).seeded).toBe(true);
    expect(previewContentDoc(content, { ...at, unchanged: false })).not.toHaveProperty('seeded');
    const edited = { ...stored, updatedBy: 'organizer-uid' };
    expect(previewContentDoc(content, { ...at, stored: edited, unchanged: true })).not.toHaveProperty('seeded');
  });
});

describe('blockPlacements (issue 2022)', () => {
  // Published pages with no draft: useAdminPages gives `current === live`.
  const published = (id, doc) => ({ id, live: { visible: true, ...doc }, current: { visible: true, ...doc } });
  const pages = [
    published('home', { label: 'Home', sections: [{ id: 'hero', label: 'Hero' }] }),
    published('travel', { title: 'Travel', sections: [{ id: 'shared', label: '' }] }),
    published('faq', { label: 'FAQ', sections: [{ id: 'shared', label: 'Getting here' }] }),
  ];
  it('names the page and section, every page that reuses the section, or no page', () => {
    expect(blockPlacements({ section: 'hero' }, pages)).toEqual([{ pageId: 'home', page: 'Home', sectionId: 'hero', section: 'Hero', inDraft: true }]);
    expect(blockPlacements({ section: 'shared' }, pages).map(({ page, section }) => `${page} › ${section}`))
      .toEqual(['Travel › Shared', 'FAQ › Getting here']);
    expect(blockPlacements({ section: 'gone' }, pages)).toEqual([]);
    expect(blockPlacements({}, pages)).toEqual([]);
  });
  it('keeps a section the page draft removes, while it is still live', () => {
    const rows = [{ id: 'faq', live: { visible: true, label: 'FAQ', sections: [{ id: 'old', label: 'Old' }] }, current: { visible: true, label: 'FAQ', sections: [] } }];
    expect(blockPlacements({ section: 'old' }, rows)).toEqual([{ pageId: 'faq', page: 'FAQ', sectionId: 'old', section: 'Old', inDraft: false, liveOnly: true }]);
  });
  it('marks a section only the page draft has, and the footer section as on every page', () => {
    const rows = [
      { id: 'faq', live: { visible: true, label: 'FAQ', sections: [] }, current: { visible: true, label: 'FAQ', sections: [{ id: 'new', label: 'New' }] } },
      { id: 'home', live: { visible: true, label: 'Home', sections: [{ id: 'footer', label: 'Footer links' }] }, current: { visible: true, label: 'Home', sections: [{ id: 'footer', label: 'Footer links' }] } },
    ];
    expect(blockPlacements({ section: 'new' }, rows)).toEqual([{ pageId: 'faq', page: 'FAQ', sectionId: 'new', section: 'New', inDraft: true, draftOnly: true }]);
    expect(blockPlacements({ section: 'footer' }, rows)).toEqual([{ pageId: 'home', page: 'Home', sectionId: 'footer', section: 'Footer links', inDraft: true, siteWide: true }]);
  });
  it('puts a hero block on Home even without a hero section', () => {
    const rows = [published('home', { label: 'Start', sections: [] })];
    expect(blockPlacements({ section: 'hero' }, rows)).toEqual([{ pageId: 'home', page: 'Start', sectionId: 'hero', section: 'Hero', inDraft: false, implicit: true }]);
    expect(blockPlacements({ section: 'hero' }, pages)).toEqual([{ pageId: 'home', page: 'Home', sectionId: 'hero', section: 'Hero', inDraft: true }]);
  });
  it('follows only whether Home is shown for a hero block, whatever its sections say (issue 2048)', () => {
    const withHero = { visible: true, label: 'Home', sections: [{ id: 'hero', label: 'Hero' }] };
    // Published Home has no hero section and the draft adds one: the hero is already live.
    expect(blockPlacements({ section: 'hero' }, [{ id: 'home', live: { visible: true, label: 'Home', sections: [] }, current: withHero }])[0])
      .toEqual({ pageId: 'home', page: 'Home', sectionId: 'hero', section: 'Hero', inDraft: true });
    // The draft removes the hero section: Home still draws the hero after it is published.
    expect(blockPlacements({ section: 'hero' }, [{ id: 'home', live: withHero, current: { visible: true, label: 'Home', sections: [] } }])[0])
      .toEqual({ pageId: 'home', page: 'Home', sectionId: 'hero', section: 'Hero', inDraft: false });
  });
  it('lets a hero section that is there switch the hero off (issue 2048)', () => {
    const heroOff = { visible: true, label: 'Home', sections: [{ id: 'hero', label: 'Hero', visible: false }] };
    expect(blockPlacements({ section: 'hero' }, [{ id: 'home', live: heroOff, current: heroOff }])[0])
      .toMatchObject({ hidden: true, inDraft: true });
    // Switched off live, and the draft drops the section: Home draws the hero again once published.
    expect(blockPlacements({ section: 'hero' }, [{ id: 'home', live: heroOff, current: { visible: true, label: 'Home', sections: [] } }])[0])
      .toMatchObject({ draftOnly: true, inDraft: false });
  });
  it('keeps the hero shown when Home switches it off but another visible page shows a hero section (issue 2048)', () => {
    const home = { visible: true, label: 'Home', sections: [{ id: 'hero', label: 'Hero', visible: false }] };
    const promo = { visible: true, label: 'Promo', sections: [{ id: 'hero', label: 'Hero' }] };
    const rows = [{ id: 'home', live: home, current: home }, { id: 'promo', live: promo, current: promo }];
    // The public site keeps 'hero' blocks on, and Home draws them itself.
    expect(blockPlacements({ section: 'hero' }, rows)[0]).toEqual({ pageId: 'home', page: 'Home', sectionId: 'hero', section: 'Hero', inDraft: true });
  });
  it('draws the hero on Home even when Home is hidden, and judges a draft against the other pages as published (issue 2048)', () => {
    const hiddenHome = { visible: false, label: 'Home', sections: [{ id: 'hero', label: 'Hero', visible: false }] };
    const promo = { visible: true, label: 'Promo', sections: [{ id: 'hero', label: 'Hero' }] };
    expect(blockPlacements({ section: 'hero' }, [{ id: 'home', live: hiddenHome, current: hiddenHome }, { id: 'promo', live: promo, current: promo }])[0])
      .not.toHaveProperty('hidden');
    // An unpublished Promo draft that switches the hero off does not change Home's mark.
    const home = { visible: true, label: 'Home', sections: [{ id: 'hero', label: 'Hero', visible: false }] };
    const promoOff = { ...promo, sections: [{ id: 'hero', label: 'Hero', visible: false }] };
    expect(blockPlacements({ section: 'hero' }, [{ id: 'home', live: home, current: home }, { id: 'promo', live: promo, current: promoOff }])[0])
      .toEqual({ pageId: 'home', page: 'Home', sectionId: 'hero', section: 'Hero', inDraft: true });
  });
  it("counts a page whose route's feature is off as not shown (issue 2048)", () => {
    const doc = { visible: true, label: 'Updates', sections: [{ id: 'news', label: 'News' }] };
    const rows = [{ id: 'updates', live: doc, current: doc }];
    expect(blockPlacements({ section: 'news' }, rows, { updates: false })[0]).toMatchObject({ hidden: true });
    expect(blockPlacements({ section: 'news' }, rows, { updates: true })[0]).not.toHaveProperty('hidden');
  });
  it('marks switched-off sections and hidden pages as not shown, or as shown only in one revision (issue 2048)', () => {
    const off = { id: 'old', label: 'Old', visible: false };
    const on = { id: 'old', label: 'Old' };
    // Switched off on the live page, removed in the draft: shown in neither.
    expect(blockPlacements({ section: 'old' }, [{ id: 'faq', live: { visible: true, label: 'FAQ', sections: [off] }, current: { visible: true, label: 'FAQ', sections: [] } }])[0])
      .toMatchObject({ hidden: true, inDraft: false });
    // Shown live, switched off in the draft: live only.
    expect(blockPlacements({ section: 'old' }, [{ id: 'faq', live: { visible: true, label: 'FAQ', sections: [on] }, current: { visible: true, label: 'FAQ', sections: [off] } }])[0])
      .toMatchObject({ liveOnly: true, inDraft: true });
    // A hidden page hides its sections; the draft shows the page again.
    expect(blockPlacements({ section: 'old' }, [{ id: 'faq', live: { label: 'FAQ', visible: false, sections: [on] }, current: { visible: true, label: 'FAQ', sections: [on] } }])[0])
      .toMatchObject({ draftOnly: true, inDraft: true });
  });
  it('names an untitled block by its type', () => {
    expect(contentBlockTitle({ blockType: 'banner' })).toBe('Banner');
    expect(contentBlockTitle({})).toBe('Content block');
  });
});
