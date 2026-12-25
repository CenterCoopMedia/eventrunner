// Words that a site with no conference must not show an organizer or a visitor
// (ADR 0012). The browser walk reads the pages for them, and
// apps/web/src/admin/pages/AdminWhatsNew.test.jsx the news entries.
export const CONFERENCE_WORDS = /\b(attendees?|speakers?|sponsors?|sessions|tickets?|schedule|registration|this event|the event)\b/i;
