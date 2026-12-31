/**
 * The blank rows of the event editor. A row that nobody typed in is one of
 * these objects itself; the first change makes it an object of its own.
 */
export const NEW_PERSON = { name: '', role: '', organization: '', bio: '', photo: '', links: [] };
export const NEW_CO_ORGANIZER = { name: '', website: '', logo: '' };
export const NEW_LINK = { label: '', url: '' };
const NEW_ROWS = new Set([NEW_PERSON, NEW_CO_ORGANIZER, NEW_LINK]);

/** Whether a field, such as `people[0].links[1].url`, is in a row that nobody typed in. */
export function inNewRow(form, field) {
  let at = form;
  return (field.match(/[^.[\]]+/g) ?? []).some((key) => {
    at = at?.[key];
    return NEW_ROWS.has(at);
  });
}
