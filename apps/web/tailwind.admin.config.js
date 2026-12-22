import config, { WEB_CONTENT } from './tailwind.config.js';

export default {
  ...config,
  // Include shared components for Tailwind's original base and variant order.
  // Scope to the document so controls in admin portals get the same utilities.
  important: ':where(html:has(.admin-room))',
  content: WEB_CONTENT,
  // The admin uses these, so it keeps them (tailwind.config.js blocklist).
  blocklist: [],
  // The floating layer's `shadow-admin-float` needs the shadow family.
  corePlugins: { ...config.corePlugins, boxShadow: true },
};
