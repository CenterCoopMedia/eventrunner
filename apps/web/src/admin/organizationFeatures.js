/** The switches that do something on a site that runs only small events (ADR
 * 0012). Small events itself is not one of them: it decides the kind of site,
 * and a conference gets a site of its own. */
export const ORGANIZATION_KEYS = new Set(['updates', 'feedbackInbox', 'changeRequests', 'coreWebVitals', 'webmcpPublic', 'webmcpAdmin', 'eventEmails']);

/** The switches that do nothing on a conference site. */
export const ORGANIZATION_ONLY_KEYS = new Set(['eventEmails']);
