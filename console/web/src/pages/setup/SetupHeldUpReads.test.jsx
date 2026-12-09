import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { callApi } from '../../api.js';
import ConnectionPanel from '../../setup/ConnectionPanel.jsx';
import { application, connections } from '../../test/application.js';
import { renderPage } from '../../test/renderPage.jsx';
import { renderSetup } from '../../test/setupPage.jsx';

vi.mock('../../api.js', () => ({ callApi: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

function renderEventPicker() {
  const accounts = connections({ eventbrite: { available: true, connected: true, displayName: 'Test account' } });
  return renderPage(<ConnectionPanel provider="eventbrite" orgId="o1" appId="a1" myRole="owner" connections={accounts} />);
}

it.each([
  ['the setup request', () => renderSetup('organization'), 'getApplication', { application: application() },
    () => screen.getByRole('textbox', { name: 'Mailing address' })],
  ['the Eventbrite list', renderEventPicker, 'listEventbriteEvents', { events: [] },
    () => screen.getByText(/Create an upcoming event on Eventbrite/)],
])('retries %s at ten seconds and ignores the first failure', async (_name, render, action, result, pageContent) => {
  vi.useFakeTimers();
  const reads = [];
  callApi.mockImplementation(() => new Promise((resolve, reject) => reads.push({ resolve, reject })));
  render();
  act(() => vi.advanceTimersByTime(9999));
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  act(() => vi.advanceTimersByTime(1));
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(callApi.mock.calls.map(([name]) => name)).toEqual([action, action]);

  await act(async () => reads[0].reject(new Error('The first read failed.')));
  expect(screen.queryByText('The first read failed.')).not.toBeInTheDocument();
  await act(async () => reads[1].resolve(result));
  expect(pageContent()).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Trying again…' })).not.toBeInTheDocument();
});
