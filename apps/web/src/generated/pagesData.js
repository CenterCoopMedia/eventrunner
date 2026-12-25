// GENERATED FILE — committed public demo copy (ADR 0001, decision 4).
//
// Regenerate with:  node scripts/generate-content.cjs --demo
//
// Shape mirrors published cmsPages docs, without the section fields that only
// the page editor reads. systemPage: true marks pages with a
// dedicated React route (home, schedule, speakers, sponsors, attendees,
// updates); non-system pages render at their own root-level `path` (e.g.
// /faq) through the generic catch-all route (issue #52). A system page may
// carry no sections at all — the route IS the page, and the sections are
// what an operator adds around it. Section ids are generic vocabulary
// and tie to cmsContent docs via each block `section` field;
// ids are unique across pages because cmsContent is keyed
// `<section>__<field>` globally, not per page.

export const pagesData = [
  {
    id: 'home',
    label: 'Home',
    path: '/',
    icon: null,
    order: 0,
    visible: true,
    systemPage: true,
    layout: {
      arrangement: 'grid',
    },
    showNow: true,
    sections: [
      {
        id: 'hero',
        label: 'Hero',
      },
      {
        id: 'info',
        label: 'Key facts',
      },
      {
        id: 'details',
        label: 'Details',
      },
      {
        id: 'highlights',
        label: 'Highlights',
      },
      {
        id: 'sponsors',
        label: 'Historical partners',
      },
      {
        id: 'footer',
        label: 'Footer links',
      },
    ],
    seeded: true,
  },
  {
    id: 'schedule',
    label: 'Program',
    path: '/schedule',
    icon: null,
    order: 1,
    visible: true,
    systemPage: true,
    sections: [],
    seeded: true,
  },
  {
    id: 'speakers',
    label: 'Speakers',
    path: '/speakers',
    icon: null,
    order: 2,
    visible: true,
    systemPage: true,
    layout: {
      arrangement: 'grid',
    },
    sections: [],
    seeded: true,
  },
  {
    id: 'sponsors',
    label: 'Partners',
    path: '/sponsors',
    icon: null,
    order: 3,
    visible: true,
    systemPage: true,
    sections: [],
    seeded: true,
  },
  {
    id: 'travel',
    label: 'Locations',
    path: '/travel',
    icon: null,
    order: 4,
    visible: true,
    systemPage: false,
    sections: [
      {
        id: 'travel_header',
        label: 'Page header',
      },
      {
        id: 'travel_venue',
        label: 'Venue',
      },
      {
        id: 'travel_map',
        label: 'Venue map',
      },
      {
        id: 'travel_lodging',
        label: 'Lodging',
      },
      {
        id: 'travel_transit',
        label: 'Getting here',
      },
      {
        id: 'travel_shuttle',
        label: 'Shuttle',
      },
      {
        id: 'travel_local',
        label: 'Around the venue',
      },
      {
        id: 'travel_help',
        label: 'Travel help',
      },
    ],
    seeded: true,
  },
  {
    id: 'faq',
    label: 'FAQ',
    title: 'Frequently asked questions',
    path: '/faq',
    icon: null,
    order: 5,
    visible: true,
    systemPage: false,
    sections: [
      {
        id: 'faq_intro',
        label: 'Introduction',
      },
      {
        id: 'faq_items',
        label: 'Questions and answers',
      },
    ],
    seeded: true,
  },
  {
    id: 'conduct',
    label: 'Conduct',
    title: 'Code of conduct',
    path: '/conduct',
    icon: null,
    order: 6,
    visible: true,
    systemPage: false,
    sections: [
      {
        id: 'conduct_intro',
        label: 'Introduction',
      },
      {
        id: 'conduct_expectations',
        label: 'What we expect',
      },
      {
        id: 'conduct_reporting',
        label: 'Reporting',
      },
    ],
    seeded: true,
  },
  {
    id: 'contact',
    label: 'Contact',
    path: '/contact',
    icon: null,
    order: 7,
    visible: true,
    systemPage: false,
    sections: [
      {
        id: 'contact_intro',
        label: 'Introduction',
      },
      {
        id: 'contact_channels',
        label: 'Ways to reach us',
      },
    ],
    seeded: true,
  },
  {
    id: 'privacy',
    label: 'Privacy',
    title: 'Privacy policy',
    path: '/privacy',
    icon: null,
    order: 8,
    visible: true,
    systemPage: false,
    sections: [
      {
        id: 'privacy_intro',
        label: 'Introduction',
      },
      {
        id: 'privacy_data',
        label: 'What we collect',
      },
      {
        id: 'privacy_sharing',
        label: 'Who we share it with',
      },
      {
        id: 'privacy_retention',
        label: 'How long we keep it',
      },
      {
        id: 'privacy_rights',
        label: 'Your choices',
      },
      {
        id: 'privacy_contact',
        label: 'Contact',
      },
    ],
    seeded: true,
  },
  {
    id: 'terms',
    label: 'Terms',
    title: 'Terms of service',
    path: '/terms',
    icon: null,
    order: 9,
    visible: true,
    systemPage: false,
    sections: [
      {
        id: 'terms_intro',
        label: 'Introduction',
      },
      {
        id: 'terms_accounts',
        label: 'Accounts',
      },
      {
        id: 'terms_registration',
        label: 'Registration',
      },
      {
        id: 'terms_conduct',
        label: 'Conduct',
      },
      {
        id: 'terms_liability',
        label: 'Disclaimers',
      },
      {
        id: 'terms_contact',
        label: 'Contact',
      },
    ],
    seeded: true,
  },
  {
    id: 'updates',
    label: 'Updates',
    path: '/updates',
    icon: null,
    order: 11,
    visible: true,
    systemPage: true,
    sections: [],
    seeded: true,
  },
  {
    id: 'recap',
    label: 'Recap',
    path: '/recap',
    icon: null,
    order: 12,
    visible: true,
    systemPage: false,
    sections: [
      {
        id: 'recap_summary',
        label: 'Summary',
      },
      {
        id: 'recap_stats',
        label: 'By the numbers',
      },
      {
        id: 'recap_highlights',
        label: 'Highlights',
      },
      {
        id: 'recap_media',
        label: 'Photos and recordings',
      },
      {
        id: 'recap_next',
        label: 'More from the event',
      },
      {
        id: 'recap_survey',
        label: 'Feedback',
      },
    ],
    seeded: true,
  },
  {
    id: 'guidelines',
    label: 'Guidelines',
    path: '/guidelines',
    icon: null,
    order: 13,
    visible: true,
    systemPage: false,
    sections: [
      {
        id: 'guidelines_intro',
        label: 'Introduction',
      },
      {
        id: 'guidelines_formats',
        label: 'Session formats',
      },
      {
        id: 'guidelines_deadlines',
        label: 'Deadlines',
      },
      {
        id: 'guidelines_av',
        label: 'On-site setup',
      },
      {
        id: 'guidelines_sharing',
        label: 'Sharing your materials',
      },
      {
        id: 'guidelines_help',
        label: 'Questions',
      },
    ],
    seeded: true,
  },
  {
    id: 'city_guide',
    label: 'Raleigh',
    path: '/city-guide',
    icon: null,
    order: 14,
    visible: true,
    systemPage: false,
    sections: [
      {
        id: 'city_guide_intro',
        label: 'Introduction',
      },
      {
        id: 'city_guide_eat',
        label: 'Places to eat',
      },
      {
        id: 'city_guide_see',
        label: 'Things to see',
      },
      {
        id: 'city_guide_around',
        label: 'Getting around',
      },
    ],
    seeded: true,
  },
];

export default pagesData;
