import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ auth: null, config: null, ticketing: { provider: null } }));
vi.mock('@generated/eventConfig.js', async (original) => ({ ...await original(), ticketing: state.ticketing }));
vi.mock('../../contexts/AuthContext.jsx', () => ({ useAuth: () => state.auth }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => state.config }));

import AdminWhatsNew from './AdminWhatsNew.jsx';
import { hasUnreadWhatsNew } from '../whatsNewSeen.js';
import { CONFERENCE_WORDS } from '../../../../../e2e/conference-words.js';

const open = (url = '/admin/whats-new') => render(
  <MemoryRouter initialEntries={[url]}><AdminWhatsNew /></MemoryRouter>,
);
const row = (title) => screen.getByRole('heading', { level: 2, name: title }).closest('li');

beforeEach(() => {
  localStorage.clear();
  state.ticketing.provider = null;
  state.auth = { user: { uid: 'u1' }, isOperator: true };
  state.config = { features: { sessionReactions: false, schedule: true }, sources: { features: 'live' } };
});

describe('AdminWhatsNew', () => {
  it('says On or Off from the live setting and links an operator to the exact switch', () => {
    open();
    const off = within(row('Session reactions'));
    expect(off.getByText('Off')).toBeInTheDocument();
    expect(off.getByRole('link', { name: 'Open the switch for Session reactions' }))
      .toHaveAttribute('href', '/admin/features#feature-sessionReactions');
    expect(within(row('Public schedule')).getByText('On')).toBeInTheDocument();
  });

  it('links an entry with no switch to the page where it lives', () => {
    open();
    expect(within(row('Banner block')).getByRole('link', { name: 'Open Pages for Banner block' }))
      .toHaveAttribute('href', '/admin/pages');
  });

  it('sends staff to an operator for what they cannot change', () => {
    state.auth.isOperator = false;
    open();
    expect(within(row('Session reactions')).getByText('Ask an operator to turn this on.')).toBeInTheDocument();
    expect(within(row('Public schedule')).queryByText(/Ask an operator/)).toBeNull();
    expect(within(row('Four layouts for the home page photo')).getByText('Ask an operator to set this up.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Open the switch/ })).toBeNull();
  });

  it('lists only what is off on this site, and keeps that view in the address', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: /Off on this site/ }));
    expect(row('Session reactions')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Public schedule' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Banner block' })).toBeNull();
  });

  // e2e/organization-walk.js finds this too, 20 minutes into CI.
  it('uses no conference word on a site with no conference', () => {
    state.config.features.events = true;
    open();
    const entries = [...document.querySelectorAll('li[data-entry]')];
    expect(entries.length).toBeGreaterThan(0);
    const found = entries.flatMap((entry) => [...entry.querySelectorAll('h2, p')].flatMap((line) => {
      const word = line.textContent.replaceAll('Event Runner', '').match(CONFERENCE_WORDS)?.[0];
      return word ? [`${entry.dataset.entry}.json: "${word}"`] : [];
    }));
    expect(found, 'Use another word, or add "conference": true to an entry that only helps a conference.').toEqual([]);
  });

  it('leaves out of that view what the organizer cannot act on', () => {
    Object.assign(state.config.features, { calendarSync: false, autoApproveFreeTickets: false });
    const { unmount } = open('/admin/whats-new?show=off');
    expect(screen.queryByRole('heading', { name: 'Google Calendar sync' })).toBeNull();
    expect(row('Automatic approval for free tickets')).toBeInTheDocument();
    unmount();
    state.ticketing.provider = 'eventbrite';
    open('/admin/whats-new?show=off');
    expect(screen.queryByRole('heading', { name: 'Automatic approval for free tickets' })).toBeNull();
    expect(row('Session reactions')).toBeInTheDocument();
  });

  it('leaves conference news out on a site that runs small events', () => {
    Object.assign(state.config.features, { events: true, updates: false });
    open();
    expect(row('Written updates')).toBeInTheDocument();
    expect(within(row('Contact form')).getByRole('link', { name: 'Open Site for Contact form' })).toHaveAttribute('href', '/admin/settings');
    for (const name of ['Session reactions', 'Promo codes', 'Travel and access needs from speakers']) {
      expect(screen.queryByRole('heading', { name })).toBeNull();
    }
  });

  it('claims no state before the live settings arrive', () => {
    state.config.sources.features = 'snapshot';
    open('/admin/whats-new?show=off');
    expect(screen.queryByText('Off')).toBeNull();
    expect(screen.getByText(/Loading this site’s features/)).toBeInTheDocument();
  });

  it('clears the unread mark for the person who opened it, and nobody else', () => {
    expect(hasUnreadWhatsNew('u1')).toBe(true);
    open();
    expect(hasUnreadWhatsNew('u1')).toBe(false);
    expect(hasUnreadWhatsNew('u2')).toBe(true);
  });
});
