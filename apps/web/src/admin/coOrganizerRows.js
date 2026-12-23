// The co-organizer list as the editor's form rows and back, for a small event
// and a conference's settings alike (#2388, #2389).

/** A stored list as form rows. */
export function coOrganizerRows(stored) {
  return (Array.isArray(stored) ? stored : []).map(({ name, website, logo }) => ({ name: name ?? '', website: website ?? '', logo: logo ?? '' }));
}

/** Form rows as the stored list: an empty field is null, and no rows is null. */
export function coOrganizersPayload(rows) {
  const blank = (value) => (value === '' ? null : value);
  return rows.length ? rows.map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, blank(value)]))) : null;
}
