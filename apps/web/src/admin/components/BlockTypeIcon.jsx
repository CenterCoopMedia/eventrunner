// The 18px stroke icon beside a block's summary in the page outline: one
// shape per kind of content, so a row reads at a glance without its badge.
const SHAPES = {
  text: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  richtext: <path d="M4 6h16M4 10h16M4 14h16M4 18h10" />,
  image: <><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="10" r="1.5" /><path d="m21 16-5-5-8 8" /></>,
  gallery: <><rect x="3" y="7" width="14" height="12" rx="2" /><path d="M7 4h12a2 2 0 0 1 2 2v10" /></>,
  map: <><path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11Z" /><circle cx="12" cy="10" r="2" /></>,
  cta: <><rect x="3" y="8" width="18" height="8" rx="4" /><path d="M9 12h6" /></>,
  banner: <><rect x="3" y="6" width="18" height="12" rx="2" /><path d="M7 10h10M7 14h6" /></>,
  stat: <path d="M5 20V10M12 20V4M19 20v-7" />,
  fact: <><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></>,
  quote: <path d="M7 10h4v6H5v-4a4 4 0 0 1 4-4M17 10h4v6h-6v-4a4 4 0 0 1 4-4" />,
  list_item: <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />,
  faq_item: <><circle cx="12" cy="12" r="9" /><path d="M9.2 9a3 3 0 0 1 5.8 1c0 2-3 2-3 4M12 17h.01" /></>,
  link_group: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  latest_updates: <path d="M4 5h16v14H4zM8 9h8M8 13h8M8 17h4" />,
  sponsor_package: <><rect x="3" y="8" width="18" height="12" rx="2" /><path d="M12 8v12M3 12h18M12 8c-2-4-6-4-6-1s6 1 6 1 6 2 6-1-4-3-6 1" /></>,
  timeline: <path d="M6 4v16M6 7h12M6 12h9M6 17h12" />,
};

/** @param {{ type: string }} props */
export default function BlockTypeIcon({ type }) {
  return (
    <svg
      className="admin-block-type-icon"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {SHAPES[type] ?? <rect x="4" y="4" width="16" height="16" rx="2" />}
    </svg>
  );
}
