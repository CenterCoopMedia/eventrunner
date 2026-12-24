// A person with door access only (issue #2700) gets the door screen and nothing else.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

vi.mock('@generated/eventConfig.js', async (original) => ({ ...await original(), ticketing: { provider: 'stripe' } }));
const { call, signOut } = vi.hoisted(() => ({ call: vi.fn(), signOut: vi.fn() }));
vi.mock('./adminApi.js', async (original) => ({ ...await original(), useAdminApi: () => call }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user: { uid: 'v', email: 'volunteer@example.org' }, signOut }) }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: { name: 'Community Summit', timezone: 'UTC', days: [] } }) }));

import AdminDoor from './pages/AdminDoor.jsx';
import DoorVolunteer from './DoorVolunteer.jsx';

const Address = () => <p data-testid="address">{useLocation().pathname}</p>;
const open = (path) => render(<MemoryRouter initialEntries={[path]}>
  <Routes><Route path="*" element={<><Address /><DoorVolunteer door={<AdminDoor volunteer />} denied={<p>No access</p>} /></>} /></Routes>
</MemoryRouter>);
const refusal = (status) => Object.assign(new Error('refused'), { status });

beforeEach(() => { call.mockReset(); signOut.mockReset(); });

describe('DoorVolunteer', () => {
  it('opens the door screen from any admin address, with no way to another admin page', async () => {
    call.mockResolvedValue({ today: 'sat' });
    open('/admin/attendees');
    expect(await screen.findByRole('heading', { name: 'Door check-in' })).toBeInTheDocument();
    expect(screen.getByTestId('address')).toHaveTextContent('/admin/door');
    expect(screen.queryAllByRole('link')).toEqual([]);
    expect(call.mock.calls.every(([name, body]) => name === 'ticketingCheckIn' && body.action === 'today')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it('leaves everyone else at the notice, and a failed check is not a refusal', async () => {
    call.mockRejectedValueOnce(refusal(403));
    const { unmount } = open('/admin/door');
    expect(await screen.findByText('No access')).toBeInTheDocument();
    unmount();
    call.mockRejectedValueOnce(refusal(503)).mockResolvedValue({ today: 'sat' });
    open('/admin/door');
    fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('heading', { name: 'Door check-in' })).toBeInTheDocument();
  });

  it('sends a volunteer to staff for a ticket that is not valid today', async () => {
    call.mockImplementation((_name, body) => Promise.resolve(body.action === 'today' ? { today: 'sat' }
      : { result: 'wrong_day', today: 'sat', otherTicket: null, ticket: { id: 't1', externalId: 't1', firstName: 'Ana', lastName: 'Lee', ticketClass: 'Friday', status: 'valid', addOns: [], arrivals: [], dayIds: ['fri'] } }));
    open('/admin/door');
    fireEvent.change(await screen.findByLabelText('Name or ticket code'), { target: { value: 't1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check in or find' }));
    expect(await screen.findByText('To admit this person today, ask a member of staff.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Reason to admit on the wrong day')).toBeNull();
  });
});
