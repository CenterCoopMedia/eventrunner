// Display text for version and publishing screens. Stored identifiers stay in requests only.
import { blockTypeFor, blockTypeLabel } from 'shared/blockTypes';
const FIELD_LABELS = {
  title: 'Title', name: 'Name', label: 'Label', question: 'Question', answer: 'Answer',
  description: 'Description', body: 'Message', summary: 'Summary', value: 'Content',
  visible: 'Shown on the site', year: 'Year', url: 'Link', href: 'Link', website: 'Website',
  alt: 'Image description', caption: 'Caption', credit: 'Credit', order: 'Order', heading: 'Heading',
  captionMode: 'Caption display', captionAlign: 'Caption alignment',
  day: 'Day', startTime: 'Start time', endTime: 'End time', location: 'Location',
  featured: 'Featured', sections: 'Sections', items: 'Items', links: 'Links',
  image: 'Image', darkUrl: 'Image for dark mode', imageDark: 'Image for dark mode', imagePath: 'Image', imageAlt: 'Image description', logo: 'Logo',
  logoPath: 'Logo', buttonLabel: 'Button text', buttonHref: 'Button link',
  publishAt: 'Publish time', expiresAt: 'End time', pinned: 'Pinned',
  text: 'Text', attribution: 'Attribution', benefits: 'Benefits', external: 'Opens another site',
  focalX: 'Image focus', focalY: 'Image focus', group: 'Group', limit: 'Limit', note: 'Note',
  price: 'Price', source: 'Source', takeaway: 'Takeaway', tier: 'Tier', category: 'Category',
  date: 'Date', dayId: 'Day', track: 'Track', slug: 'Page address', recordingUrl: 'Recording link',
  materialsNotNeeded: 'No materials needed', cancelled: 'Cancelled', parentId: 'Parent page', placeId: 'Place',
  size: 'Size', corners: 'Corners', color: 'Color', textColor: 'Text color',
};

export function versionFieldLabel(path) {
  const segments = String(path).split('.');
  if (segments.some((segment) => !/^\d+$/.test(segment) && !Object.hasOwn(FIELD_LABELS, segment))) return null;
  return segments.map((segment) => /^\d+$/.test(segment) ? `Item ${Number(segment) + 1}` : FIELD_LABELS[segment]).join(': ');
}

export function versionPlainText(value) {
  if (typeof value !== 'string') return '';
  const holder = document.createElement('template');
  holder.innerHTML = value;
  for (const node of holder.content.querySelectorAll('script, style, iframe, object, template, svg, math')) node.remove();
  return holder.content.textContent.replace(/\s+/g, ' ').trim();
}

export function versionRecordName(collection, doc, { full = false } = {}) {
  for (const key of ['title', 'name', 'label', 'question']) {
    const value = typeof doc?.[key] === 'string' ? doc[key].trim() : '';
    if (value) return !full && value.length > 80 ? `${value.slice(0, 79)}…` : value;
  }
  if (collection === 'cmsContent') {
    const text = versionPlainText(doc?.value);
    if (text && !/^(?:https?:|gs:|javascript:|data:|\/|[\w-]+\/)/i.test(text)) return !full && text.length > 80 ? `${text.slice(0, 79)}…` : text;
    // An untitled block is named by its type (issue #2022).
    return blockTypeFor(doc?.blockType) ? blockTypeLabel(doc.blockType) : 'Content block';
  }
  return ({ cmsPages: 'Untitled page', cmsSchedule: 'Untitled session', cmsOrganizations: 'Unnamed organization', cmsUpdates: 'Untitled update', cmsTimeline: 'Timeline entry', cmsEvents: 'Untitled event' })[collection] ?? 'Untitled item';
}

export function versionAuthor(value) {
  return typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : 'Team member';
}

export function versionValue(value, { path = '' } = {}) {
  if (value === null || value === undefined) return 'Not set';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') {
    if (/^(?:javascript|data):/i.test(value)) return 'Link unavailable';
    if (/image|logo/i.test(path) || /^(?:(?:media|uploads|cmsMedia|cms-images|branding|session-materials|profile-photos|profilePhotos|avatars)\/|gs:\/\/)/.test(value)) {
      const name = value.split(/[?#]/)[0].split('/').pop();
      try { return decodeURIComponent(name).split('/').pop() || 'File'; } catch { return name || 'File'; }
    }
    return versionPlainText(value) || 'No text';
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return 'None';
    const names = value.map((item) => typeof item === 'object' && item !== null ? versionPlainText(item.title || item.name || item.label) : '').filter(Boolean);
    return names.length === value.length ? names.join(', ') : `${value.length} ${value.length === 1 ? 'item' : 'items'}`;
  }
  return 'Content updated';
}

// The list's search and order travel with a record's address, so Back to the
// list returns to the same search (#2008). A direct link to a record has
// neither and returns to its collection.
const LIST_KEYS = ['q', 'sort'];

/** The list's own search and order, as a query string to carry. */
function listQuery(params) {
  const carried = new URLSearchParams();
  for (const key of LIST_KEYS) {
    const value = params.get(key);
    if (value) carried.set(key, value);
  }
  return carried;
}

/** A record's version history, carrying the list's search and order. */
export function versionRecordPath(collection, id, listParams) {
  const carried = listQuery(listParams).toString();
  return `/admin/versions/${collection}/${encodeURIComponent(id)}${carried ? `?${carried}` : ''}`;
}

/** The list a record came from: its collection, with any carried search and order. */
export function versionListPath(collection, recordParams) {
  const params = new URLSearchParams();
  if (collection) params.set('collection', collection);
  for (const [key, value] of listQuery(recordParams)) params.set(key, value);
  const query = params.toString();
  return `/admin/versions${query ? `?${query}` : ''}`;
}
