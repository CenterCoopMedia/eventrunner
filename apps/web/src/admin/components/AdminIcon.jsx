/** Familiar utility actions use the same 20px stroke and a full control target. */
export default function AdminIcon({ name, className = '' }) {
  const paths = {
    copy: <><rect x="8" y="8" width="13" height="13" rx="2" /><path d="M16 8V3H3v13h5" /></>,
    up: <path d="m5 14 7-7 7 7" />,
    down: <path d="m5 10 7 7 7-7" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    menu: <path d="M4 6h16M4 12h16M4 18h16" />,
    collapse: <path d="m14 6-6 6 6 6" />,
    expand: <path d="m10 6 6 6-6 6" />,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M6 6a8 8 0 0 1 14 6M18 18a8 8 0 0 1-14-6" /></>,
    lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>,
    edit: <><path d="m15 4 5 5M4 20l5-1L20 8a2 2 0 0 0-5-5L4 14v6Z" /></>,
    remove: <path d="M5 12h14" />,
    delete: <><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7" /></>,
    download: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5" /></>,
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></>,
    sort: <path d="m8 10 4-4 4 4M8 14l4 4 4-4" />,
    more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
    new: <path d="m12 3 2.7 5.8 6.3.8-4.6 4.3 1.2 6.3-5.6-3.1-5.6 3.1 1.2-6.3L3 9.6l6.3-.8L12 3Z" />,
    overview: <><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></>,
    content: <path d="M6 3h9l4 4v14H6V3Zm9 0v4h4M9 12h7M9 16h7" />,
    program: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4M17 3v4M3 10h18M7 14h3M14 14h3M7 17h3" /></>,
    registration: <><path d="M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4V5ZM15 5v3m0 3v2m0 3v3" /></>,
    communications: <><rect x="3" y="5" width="18" height="14" rx="2" /><path d="m3 6 9 7 9-7" /></>,
    operations: <><path d="m4 7 2 2 4-4M12 7h8M4 16l2 2 4-4M12 16h8" /></>,
    settings: <><path d="M3 6h5m6 0h7M3 12h11m6 0h1M3 18h5m6 0h7" /><circle cx="11" cy="6" r="3" /><circle cx="17" cy="12" r="3" /><circle cx="11" cy="18" r="3" /></>,
    alert: <><path d="M12 3 2 20h20L12 3Z" /><path d="M12 10v4M12 17h.01" /></>,
    help: <><circle cx="12" cy="12" r="9" /><path d="M9.2 9a3 3 0 0 1 5.8 1c0 2-3 2-3 4M12 17h.01" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a18 18 0 0 1 0 18 18 18 0 0 1 0-18" /></>,
    report: <><path d="M5 21V4M5 4h11l-2 4 2 4H5" /></>,
    signOut: <><path d="M9 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h4M10 12h10m-4-4 4 4-4 4" /></>,
    bold: <path d="M7 4h6a4 4 0 0 1 0 8H7V4Zm0 8h7a4 4 0 0 1 0 8H7v-8Z" strokeWidth="2.4" />,
    italic: <path d="M19 4h-9M14 20H5M15 4 9 20" />,
    underline: <path d="M6 4v6a6 6 0 0 0 12 0V4M4 21h16" />,
    strike: <path d="M16 6.5C15 4.9 13.6 4 12 4c-2.5 0-4.5 1.4-4.5 3.5 0 1.6 1 2.7 3 3.5M4 12h16M15.6 14.5c.6.7.9 1.4.9 2.3 0 2-2 3.2-4.5 3.2-1.9 0-3.6-.8-4.5-2.5" />,
    code: <path d="m8 7-5 5 5 5m8-10 5 5-5 5" />,
    codeBlock: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m10 9.5-2.5 2.5 2.5 2.5m4-5 2.5 2.5-2.5 2.5" /></>,
    bulletList: <><path d="M9 6h11M9 12h11M9 18h11" /><circle cx="4.5" cy="6" r="1" /><circle cx="4.5" cy="12" r="1" /><circle cx="4.5" cy="18" r="1" /></>,
    numberedList: <path d="M10 6h10M10 12h10M10 18h10M4 4h1.5v5M4 9h3M4 14.8c.2-.8.8-1.3 1.6-1.3.9 0 1.5.6 1.5 1.4 0 1.3-3.1 2.3-3.1 4.1h3.2" />,
    quote: <path d="M4 17v-4.5C4 9 5.8 7 9 6M4 12.5h4.5V17H4M13 17v-4.5C13 9 14.8 7 18 6m-5 6.5h4.5V17H13" />,
    link: <path d="M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l1.2-1.2" />,
    divider: <><path d="M3 12h18" /><path d="M7 6h10M7 18h10" opacity="0.5" /></>,
    undo: <path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-4" />,
    check: <path d="m5 12 5 5 9-10" />,
    redo: <path d="m15 14 5-5-5-5m5 5H9a5 5 0 0 0 0 10h4" />,
  };
  return (
    <svg aria-hidden="true" focusable="false" className={className} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths[name]}
    </svg>
  );
}
