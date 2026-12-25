// A signed-in person without a ticket, on a site that sells tickets and on one
// that does not (issue 2798).
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import MyTicketsRoute from '../components/MyTicketsRoute.jsx';
import ProfileSidebar from '../components/ProfileSidebar.jsx';
import { waitsForTicket } from '../lib/registrationStatusLabels.js';
import MyTickets from './MyTickets.jsx';

const site = vi.hoisted(() => ({ ticketing: {}, account: {}, sale: null, registration: null, auth: { user: { uid: 'reader', emailVerified: true }, loading: false } }));
vi.mock('@generated/eventConfig.js', async (original) => ({ ...await original(), ticketing: site.ticketing }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => site.auth }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: { name: 'Test event', registration: site.registration }, features: {}, badges: {} }) }));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => site.account }));
vi.mock('../lib/useRegistrationLink.js', async (original) => ({ ...await original(), useRegistrationLink: () => site.sale }));
vi.mock('../lib/ticketingCommerce.js', async (original) => ({ ...await original(), ticketingRequest: async () => ({ tickets: [], nextCursor: null }) }));

const account = (changes = {}, attendeeAccess = false) => ({
  status: 'ready', needsProfileSetup: false, attendeeAccess, profile: { registrationStatus: 'pending', profileVisibility: 'private', ...changes },
});

beforeEach(() => {
  Object.assign(site.ticketing, { provider: 'stripe' });
  site.account = account();
  site.sale = { url: '/tickets', native: true };
  site.registration = null;
});

const showTickets = async (title = 'No tickets found for this account') => {
  const view = render(<MemoryRouter><MyTicketsRoute component={MyTickets} label="your tickets" routeKey="/tickets/mine" /></MemoryRouter>);
  await act(() => new Promise((resolve) => setTimeout(resolve)));
  expect(screen.getByRole('heading', { level: 2, name: title })).toBeVisible();
  return view;
};

it('says that the account has no ticket only where a ticket is what the person needs', () => {
  const { unmount } = render(<MemoryRouter><ProfileSidebar /></MemoryRouter>);
  expect(screen.getByText('No ticket on this account yet')).toBeVisible();
  expect(screen.queryByText('Registration under review')).toBeNull();
  unmount();
  site.ticketing.provider = 'eventbrite';
  render(<MemoryRouter><ProfileSidebar /></MemoryRouter>);
  expect(screen.getByText('Registration under review')).toBeVisible();
});

it('asks no speaker, site team member or approved attendee for a ticket', () => {
  expect(waitsForTicket(account().profile, false)).toBe(true);
  expect(waitsForTicket(account().profile, true)).toBe(false);
  expect(waitsForTicket(account({ role: 'site_team' }).profile, false)).toBe(false);
  expect(waitsForTicket(account({ registrationStatus: 'revoked' }).profile, false)).toBe(false);
  expect(waitsForTicket(null, false)).toBe(false);
});

it('leads from the empty tickets page to the ticket sale', async () => {
  await showTickets();
  expect(screen.getByRole('link', { name: 'Get tickets' })).toHaveAttribute('href', '/tickets');
  expect(screen.getByRole('link', { name: 'Claim an existing ticket' })).toBeVisible();
});

it.each([
  ['no tickets on sale', () => { site.sale = null; }],
  ['another ticket service', () => { site.ticketing.provider = 'eventbrite'; site.sale = { url: 'https://tickets.example.test/' }; }],
  ['a speaker', () => { site.account = account({ speakerId: 'speaker' }, true); }],
  ['a site team member', () => { site.account = account({ role: 'site_team' }); }],
])('offers no ticket sale with %s', async (_name, change) => {
  change();
  await showTickets();
  expect(screen.queryByRole('link', { name: 'Get tickets' })).toBeNull();
});

it('says where the registration stands at an event where people register with an account (issue 2819)', async () => {
  site.ticketing.provider = 'none';
  site.sale = null;
  site.registration = { registerAt: 'site' };
  const waiting = await showTickets('Registration under review');
  expect(screen.getByText(/^Your request to attend arrived/)).toBeVisible();
  waiting.unmount();
  site.account = account({ registrationStatus: 'approved' }, true);
  const approved = await showTickets('You are registered');
  expect(screen.getByRole('link', { name: 'Claim an existing ticket' })).toBeVisible();
  approved.unmount();
  // A speaker asked for nothing.
  site.account = account({ speakerId: 'speaker' }, true);
  await showTickets();
});
