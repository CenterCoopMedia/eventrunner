import { describe, expect, it } from 'vitest';
import { AdminApiError } from './adminApi.js';
import { contentError, isFieldRefusal } from './contentError.js';

const fields = [{ field: 'title', message: 'Title: enter a title.' }];

describe('a refusal of fields', () => {
  it('is a 4xx that names fields', () => {
    expect(isFieldRefusal({ status: 400, fieldErrors: fields })).toBe(true);
    expect(isFieldRefusal({ status: 400, fieldErrors: [] })).toBe(false);
  });

  it('is never a 5xx: the change may be stored', () => {
    expect(isFieldRefusal({ status: 503, fieldErrors: fields })).toBe(false);
  });

  it('is never a lost answer, even one that ends in a 409 (issue 2551)', () => {
    expect(isFieldRefusal({ code: 'unconfirmed', status: 409, fieldErrors: [{ field: null, message: 'It may be saved.' }] })).toBe(false);
  });
});

describe('the fields of a refusal', () => {
  const refusal = (message) => new AdminApiError({ code: 'bad-request', status: 400, message });
  const named = { blockType: 'Content type', images: 'Picture', people: 'Person', coOrganizers: 'Co-organizer' };

  it('keeps the server reason of a named field and of a list row, counted from 1 (issue 2622)', () => {
    const { fieldErrors } = contentError(refusal('blockType: the hero already has its maximum of 5 blocks.; images.2.alt: every picture needs alt text.; '
      + 'people[0].links[1].url: must start with http:// or https://; coOrganizers[1].name: enter a name'), { named });
    expect(fieldErrors).toEqual([
      { field: 'blockType', message: 'Content type: the hero already has its maximum of 5 blocks.' },
      { field: 'images.2.alt', message: 'Picture 2: every picture needs alt text.' },
      { field: 'people[0].links[1].url', message: 'Person 1: must start with http:// or https://' },
      { field: 'coOrganizers[1].name', message: 'Co-organizer 2: enter a name' },
    ]);
  });

  it('keeps the server reason of a labelled field, by its whole key', () => {
    const words = 'slug: this event is published, so its address cannot change; link.url: must start with http:// or https://';
    expect(contentError(refusal(words), { labels: { slug: 'Page address', 'link.url': 'Link' } }).fieldErrors).toEqual([
      { field: 'slug', message: 'Page address: this event is published, so its address cannot change' },
      { field: 'link.url', message: 'Link: must start with http:// or https://' },
    ]);
  });

  it('says that a picture left the media library, on its field or as the message (issue 2622)', () => {
    const words = 'This image was removed from the media library. Choose another image.';
    const gone = (field) => new AdminApiError({ code: 'media-unavailable', status: 409, message: `${field}: ${words}` });
    expect(contentError(gone('image'), { labels: { image: 'Picture' } }).fieldErrors).toEqual([{ field: 'image', message: `Picture: ${words}` }]);
    expect(contentError(gone('images.2.url'), { named }).fieldErrors).toEqual([{ field: 'images.2.url', message: `Picture 2: ${words}` }]);
    expect(contentError(gone('body'), { labels: {}, named })).toMatchObject({ message: words, fieldErrors: [] });
  });

  it('still drops a key the form does not show', () => {
    expect(contentError(refusal('schemaVersion: must be 1; No key at all.'), { labels: { title: 'Title' }, named }).fieldErrors).toEqual([]);
  });
});
