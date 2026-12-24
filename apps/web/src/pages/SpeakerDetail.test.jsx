// Public speaker page (issue #22): rendered from the SAME live
// speakers_public projection Speakers.jsx reads, plus the sessions cross-
// link (a query over scheduleData, not a stored list; ADR 0001, decision 8).
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { readyManifest, stubManifests, TEST_GENERATION } from '../test/imageSizeManifests.js';
import { resetImageSizeCacheForTest } from '../lib/mediaSource.js';
import { MemoryRouter, Route, Routes } from 'react-router';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import { getRouteTitlePart, resetRouteTitleForTest } from '../lib/useDocumentTitle.js';

let speakers;
let scheduleData;
vi.mock('../contexts/ContentContext.jsx', () => ({
  useContent: () => ({ speakers, scheduleData }),
}));
let features = { speakers: true, schedule: true };
const eventConfig = {
  timezone: 'America/Chicago',
  days: [
    { id: 'day-1', date: '2026-10-15' },
    { id: 'day-2', date: '2026-10-16' },
  ],
};
vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ features, eventConfig }),
}));

import SpeakerDetail from './SpeakerDetail.jsx';

function renderAt(path, language = englishLanguage) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LanguageContext.Provider value={language}>
        <Routes>
          <Route path="/speakers/:slug" element={<SpeakerDetail />} />
        </Routes>
      </LanguageContext.Provider>
    </MemoryRouter>,
  );
}

const PROJECTED = {
  id: 'rae-okonkwo',
  firstName: 'Rae',
  lastName: 'Okonkwo',
  displayName: 'Rae Okonkwo',
  slug: 'rae-okonkwo',
  bio: 'Community reporter.',
  headshotPath: 'speaker-photos/rae-okonkwo/photo.jpg',
  organization: '[Demo] Cooperative',
  jobTitle: 'Editor',
  socialHandles: { twitter: '@rae' },
};

describe('SpeakerDetail', () => {
  beforeEach(() => {
    cleanup();
    resetRouteTitleForTest();
  });

  it('renders the speaker by slug, including bio, affiliation, and socials', () => {
    speakers = [PROJECTED];
    scheduleData = [];
    renderAt('/speakers/rae-okonkwo');
    expect(screen.getByRole('heading', { level: 1, name: 'Rae Okonkwo' })).toBeInTheDocument();
    expect(screen.getByText('Editor, [Demo] Cooperative')).toBeInTheDocument();
    expect(screen.getByText('Community reporter.')).toBeInTheDocument();
    expect(screen.getByText('@rae')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy speaker link' })).toBeInTheDocument();
  });

  it('offers a Spanish copy action after native sharing is unavailable', async () => {
    speakers = [{ ...PROJECTED, headshotPath: null }];
    scheduleData = [];
    const share = vi.fn().mockRejectedValue(new DOMException('Unavailable', 'NotAllowedError'));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { share, clipboard: { writeText } });
    try {
      const path = '/speakers/rae-okonkwo';
      const url = new URL(`${path}?lang=es`, window.location.origin).href;
      renderAt(`${path}?lang=es`, { ...englishLanguage, language: 'es', urlLanguage: 'es', text: (_en, es) => es });
      fireEvent.click(screen.getByRole('button', { name: 'Compartir perfil' }));
      expect(share).toHaveBeenCalledWith({ title: PROJECTED.displayName, url });
      const copy = await screen.findByRole('button', { name: 'Copiar enlace al perfil' });
      expect(screen.getByRole('status')).toHaveTextContent('No se pudo compartir. Puedes copiar el enlace.');
      expect(writeText).not.toHaveBeenCalled();
      fireEvent.click(copy);
      await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Enlace copiado.'));
      expect(writeText).toHaveBeenCalledWith(url);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows the speaker pronouns under the name, and nothing when there are none', () => {
    speakers = [{ ...PROJECTED, pronouns: 'she/her' }];
    scheduleData = [];
    renderAt('/speakers/rae-okonkwo');
    expect(screen.getByRole('heading', { level: 1, name: 'Rae Okonkwo' })).toBeInTheDocument();
    expect(screen.getByText('she/her')).toBeInTheDocument();
    cleanup();
    speakers = [{ ...PROJECTED, pronouns: '' }];
    renderAt('/speakers/rae-okonkwo');
    expect(screen.queryByText('she/her')).not.toBeInTheDocument();
  });

  it('404s for an unknown slug', () => {
    speakers = [PROJECTED];
    scheduleData = [];
    renderAt('/speakers/nobody-here');
    expect(screen.getByText('This speaker isn’t available')).toBeInTheDocument();
  });

  it('404s for a speaker with no public projection — same state as an unknown slug', () => {
    // An unapproved/removed speaker simply has no document in `speakers`
    // (useContent().speakers), so this is indistinguishable from an unknown
    // slug on purpose — the same non-oracle rule AttendeeProfile follows.
    speakers = [];
    scheduleData = [];
    renderAt('/speakers/rae-okonkwo');
    expect(screen.getByText('This speaker isn’t available')).toBeInTheDocument();
  });

  it('lists the speaker’s sessions resolved from cmsSchedule.speakerIds, linked to the session detail page', () => {
    speakers = [PROJECTED];
    scheduleData = [
      {
        id: 'sess-1',
        title: 'Reporting on Deadline',
        dayId: 'day-1',
        startTime: '10:00 AM',
        speakerIds: ['rae-okonkwo'],
        visible: true,
      },
      {
        id: 'sess-2',
        title: 'Not this speaker',
        dayId: 'day-1',
        startTime: '11:00 AM',
        speakerIds: ['someone-else'],
        visible: true,
      },
    ];
    renderAt('/speakers/rae-okonkwo');
    expect(screen.getByRole('link', { name: 'Reporting on Deadline' })).toHaveAttribute(
      'href',
      '/schedule/sess-1',
    );
    expect(screen.queryByText('Not this speaker')).toBeNull();
  });

  it('gates on the speakers feature flag', () => {
    speakers = [PROJECTED];
    scheduleData = [];
    features = { speakers: false, schedule: true };
    renderAt('/speakers/rae-okonkwo');
    expect(screen.getByText('This event doesn’t have a public speaker directory')).toBeInTheDocument();
    features = { speakers: true, schedule: true };
  });

  it('names the speaker in the tab, and names nobody when the directory is switched off', () => {
    speakers = [PROJECTED];
    scheduleData = [];
    renderAt('/speakers/rae-okonkwo');
    expect(getRouteTitlePart()).toBe(PROJECTED.displayName);
    cleanup();

    // With the feature off this route renders "not available"; a tab
    // naming a speaker over that page would advertise what the event has
    // turned off, which is the same reason the server refuses the route.
    features = { speakers: false, schedule: true };
    renderAt('/speakers/rae-okonkwo');
    expect(getRouteTitlePart()).toBeNull();
    features = { speakers: true, schedule: true };
  });

  it('names nobody for a slug no speaker holds', () => {
    speakers = [PROJECTED];
    scheduleData = [];
    renderAt('/speakers/nobody-here');
    expect(getRouteTitlePart()).toBeNull();
  });

  it('does not list a hidden session, as every other reader of the schedule', () => {
    // The draft preview and the snapshot fallback carry hidden sessions.
    speakers = [PROJECTED];
    scheduleData = [
      { id: 'sess-1', title: 'Reporting on Deadline', dayId: 'day-1', startTime: '10:00', speakerIds: ['rae-okonkwo'], visible: true },
      { id: 'sess-2', title: 'Not announced yet', dayId: 'day-1', startTime: '11:00', speakerIds: ['rae-okonkwo'], visible: false },
    ];
    renderAt('/speakers/rae-okonkwo');
    expect(screen.getByRole('link', { name: 'Reporting on Deadline' })).toBeInTheDocument();
    expect(screen.queryByText('Not announced yet')).toBeNull();
  });

  it('does not render a session list when features.schedule is off (issue #22 review P2-6)', () => {
    speakers = [PROJECTED];
    scheduleData = [
      { id: 'sess-1', title: 'Reporting on Deadline', dayId: 'day-1', startTime: '10:00 AM', speakerIds: ['rae-okonkwo'], visible: true },
    ];
    features = { speakers: true, schedule: false };
    renderAt('/speakers/rae-okonkwo');
    expect(screen.queryByText('Sessions')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Reporting on Deadline' })).toBeNull();
    features = { speakers: true, schedule: true };
  });

  it('orders sessions by day, then start time within the day (issue #22 review P2-10)', () => {
    // Raw session.startTime is a zero-padded 24-hour "HH:MM" string
    // (matching cmsSchedule's stored shape — see SessionCard.jsx's own
    // fixtures), which is what makes sortSessions' plain string compare a
    // correct time sort.
    speakers = [PROJECTED];
    scheduleData = [
      { id: 'day2-early', title: 'Day 2 early', dayId: 'day-2', startTime: '08:00', speakerIds: ['rae-okonkwo'], visible: true },
      { id: 'day1-late', title: 'Day 1 late', dayId: 'day-1', startTime: '16:00', speakerIds: ['rae-okonkwo'], visible: true },
      { id: 'day1-early', title: 'Day 1 early', dayId: 'day-1', startTime: '09:00', speakerIds: ['rae-okonkwo'], visible: true },
    ];
    renderAt('/speakers/rae-okonkwo');
    const links = screen.getAllByRole('link').filter((el) => el.getAttribute('href')?.startsWith('/schedule/'));
    expect(links.map((el) => el.textContent)).toEqual(['Day 1 early', 'Day 1 late', 'Day 2 early']);
  });

  // Issue #2745: a time alone does not say when to come.
  it('names the date of each session, in both languages and past midnight', () => {
    speakers = [PROJECTED];
    scheduleData = [
      { id: 'late', title: 'Night desk', dayId: 'day-1', startTime: '23:30', endTime: '00:15', speakerIds: ['rae-okonkwo'], visible: true },
      { id: 'next', title: 'Morning desk', dayId: 'day-2', startTime: '09:00', endTime: '10:00', speakerIds: ['rae-okonkwo'], visible: true },
      { id: 'open', title: 'No time yet', dayId: 'day-2', speakerIds: ['rae-okonkwo'], visible: true },
    ];
    const rows = () => [...document.querySelectorAll('section li p')].map((time) => time.textContent);
    renderAt('/speakers/rae-okonkwo');
    expect(rows()).toEqual([
      expect.stringMatching(/^Thursday, October 15 · 11:30 PM–12:15 AM/),
      expect.stringMatching(/^Friday, October 16 · 9:00–10:00 AM/),
      'Friday, October 16 · Time to be announced',
    ]);
    cleanup();
    renderAt('/speakers/rae-okonkwo', { ...englishLanguage, language: 'es', urlLanguage: 'es', text: (_en, es) => es });
    expect(rows()).toEqual([
      expect.stringMatching(/^jueves, 15 de octubre · 23:30–0:15/),
      expect.stringMatching(/^viernes, 16 de octubre · 9:00–10:00/),
      'viernes, 16 de octubre · Hora por confirmar',
    ]);
  });

  it('leaves the date out at an event with one day', () => {
    speakers = [PROJECTED];
    scheduleData = [
      { id: 'only', title: 'Morning desk', dayId: 'day-1', startTime: '09:00', endTime: '10:00', speakerIds: ['rae-okonkwo'], visible: true },
    ];
    const { days } = eventConfig;
    eventConfig.days = days.slice(0, 1);
    try {
      renderAt('/speakers/rae-okonkwo');
      expect(document.querySelector('section li p')).toHaveTextContent(/^9:00–10:00 AM/);
    } finally {
      eventConfig.days = days;
    }
  });

  // Issue #333: the headshot beside the name is 3.5rem square, so the
  // smallest display size is enough.
  it('offers the display sizes at the headshot width', async () => {
    const SIZED = 'speaker-photos/rae-okonkwo/a1b2c3/face.jpg';
    resetImageSizeCacheForTest();
    stubManifests({ [SIZED]: readyManifest(SIZED, 1254) });
    speakers = [{ ...PROJECTED, headshotPath: SIZED }];
    scheduleData = [];
    const { container } = renderAt('/speakers/rae-okonkwo');
    const img = container.querySelector('header img');
    await waitFor(() => expect(img).toHaveAttribute('srcset'));
    expect(img).toHaveAttribute('sizes', '3.5rem');
    expect(img.getAttribute('srcset')).toContain(
      `${encodeURIComponent(`speaker-photos/rae-okonkwo/a1b2c3/_sizes/${TEST_GENERATION}/320.webp`)}?alt=media 320w`,
    );
    vi.unstubAllGlobals();
  });
});
