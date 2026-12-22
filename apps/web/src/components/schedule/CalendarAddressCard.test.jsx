// The private calendar address card (issue #2273): one request per press, the
// second press before an address stops, and a link for each calendar app.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { calendarAppLinks } from '../../lib/calendarAddress.js';
import CalendarAddressCard from './CalendarAddressCard.jsx';

const changeMock = vi.fn();
vi.mock('../../lib/calendarAddress.js', async (importOriginal) => ({
  ...await importOriginal(),
  changeCalendarAddress: (...args) => changeMock(...args),
}));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: { name: 'Fixture Summit' } }) }));
const copyMock = vi.fn(async () => true);
vi.mock('../../lib/clipboard.js', () => ({ copyTextToClipboard: (...args) => copyMock(...args) }));

const ONE = 'https://events.example.org/calendar/one.ics';
const TWO = 'https://events.example.org/calendar/two.ics';
const user = { uid: 'u1' };
const press = (name) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const field = () => screen.getByRole('textbox', { name: 'Your private calendar address' });

beforeEach(() => {
  changeMock.mockReset();
  copyMock.mockClear();
});

async function opened() {
  changeMock.mockResolvedValueOnce(ONE);
  render(<CalendarAddressCard user={user} />);
  await press('Show my calendar address');
}

describe('CalendarAddressCard', () => {
  it('asks the server nothing before the press, and says that a change can take a day', () => {
    render(<CalendarAddressCard user={user} />);
    expect(changeMock).not.toHaveBeenCalled();
    expect(screen.getByText(/that can take a day/)).toBeInTheDocument();
  });

  it('sends one request for a double press, and holds the place of the controls while it waits', async () => {
    let answer;
    changeMock.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    render(<CalendarAddressCard user={user} />);
    const button = screen.getByRole('button', { name: 'Show my calendar address' });
    act(() => { fireEvent.click(button); fireEvent.click(button); });
    expect(changeMock).toHaveBeenCalledTimes(1);
    expect(field()).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Copy address' })).toHaveAttribute('aria-disabled', 'true');
    await press('Turn off');
    expect(screen.queryByRole('group')).toBeNull();
    await act(async () => answer(ONE));
    expect(field()).toHaveValue(ONE);
    expect(screen.getByRole('link', { name: 'Apple Calendar' })).toHaveAttribute('href', 'webcal://events.example.org/calendar/one.ics');
  });

  it('copies the address', async () => {
    await opened();
    await press('Copy address');
    expect(copyMock).toHaveBeenCalledWith(ONE);
    expect(screen.getByRole('status')).toHaveTextContent('Address copied.');
  });

  it('replaces the address only after a second press, and names the one it replaces', async () => {
    await opened();
    await press('Get a new address');
    expect(changeMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Replace my address' })).toHaveFocus();
    await press('Keep it');
    expect(screen.getByRole('button', { name: 'Get a new address' })).toHaveFocus();
    await press('Get a new address');
    changeMock.mockResolvedValueOnce(TWO);
    await press('Replace my address');
    expect(changeMock).toHaveBeenLastCalledWith({ user, action: 'replace', replaces: ONE });
    expect(field()).toHaveValue(TWO);
    expect(screen.getByRole('status')).toHaveFocus();
  });

  it('turns the address off after a second press', async () => {
    await opened();
    await press('Turn off');
    changeMock.mockResolvedValueOnce(null);
    await press('Turn off my address');
    expect(changeMock).toHaveBeenLastCalledWith({ user, action: 'stop', replaces: undefined });
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Your address is off.');
  });

  it('keeps the address when a change fails, and the person can try again', async () => {
    await opened();
    await press('Turn off');
    changeMock.mockRejectedValueOnce(new Error('Not now.'));
    await press('Turn off my address');
    expect(screen.getByRole('alert')).toHaveTextContent('Not now.');
    expect(field()).toHaveValue(ONE);
    expect(screen.getByRole('button', { name: 'Turn off' })).not.toHaveAttribute('aria-disabled');
  });

  it('returns to the first button when the first request fails', async () => {
    changeMock.mockRejectedValueOnce(new Error('Not now.'));
    render(<CalendarAddressCard user={user} />);
    await press('Show my calendar address');
    expect(screen.getByRole('alert')).toHaveTextContent('Not now.');
    expect(screen.getByRole('button', { name: 'Show my calendar address' })).toHaveFocus();
  });
});

describe('calendarAppLinks', () => {
  it('hands each app the whole address', () => {
    const links = calendarAppLinks(ONE, 'Records & requests');
    expect(new URL(links.google).searchParams.get('cid')).toBe('webcal://events.example.org/calendar/one.ics');
    for (const href of [links.outlook, links.microsoft365]) {
      expect(new URL(href).searchParams.get('url')).toBe(ONE);
      expect(new URL(href).searchParams.get('name')).toBe('Records & requests');
    }
  });
});
