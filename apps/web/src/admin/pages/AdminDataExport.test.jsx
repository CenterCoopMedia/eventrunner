vi.mock('../../lib/firebaseSettings.js', async (importOriginal) => ({ ...await importOriginal(), functionsOrigin: () => 'https://fake-functions.example' }));
// AdminDataExport — the spreadsheets and the event data package (issue #329).
// Mocks the auth tier, adminApi, the text download, and the package fetch.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import * as eventPackageCjs from '../../../../../functions/src/admin/eventPackage.cjs';
import * as dataExportCjs from '../../../../../functions/src/admin/dataExport.cjs';

let tier = 'staff';
let features = {};
let eventConfig = {};
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ features, eventConfig }) }));
vi.mock('../../contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ adminTier: tier, user: { getIdToken: async () => 'id-token' } })
}));

const callMock = vi.fn();
vi.mock('../adminApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useAdminApi: () => callMock,
}));

const saveTextFileMock = vi.fn();
vi.mock('../downloadFile.js', () => ({ saveTextFile: (...args) => saveTextFileMock(...args) }));

const downloadMock = vi.fn();
vi.mock('../eventPackage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  downloadEventPackage: (...args) => downloadMock(...args),
}));

const { default: AdminDataExport, SPREADSHEETS } = await import('./AdminDataExport.jsx');
const { PACKAGE_SECTIONS } = await import('../eventPackage.js');

function renderPage() {
  return render(
    <MemoryRouter>
      <AdminDataExport />
    </MemoryRouter>,
  );
}

async function settle() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

beforeEach(() => {
  callMock.mockReset();
  saveTextFileMock.mockReset();
  downloadMock.mockReset();
  tier = 'staff';
  features = {};
  eventConfig = {};
});

describe('AdminDataExport', () => {
  it('holds the page to the server: the same spreadsheets, tiers and package parts', () => {
    const { DATASETS } = dataExportCjs.internals;
    expect(SPREADSHEETS.map((sheet) => [sheet.dataset, sheet.tier])).toEqual(
      Object.entries(DATASETS).map(([name, dataset]) => [name, dataset.tier]),
    );
    expect(PACKAGE_SECTIONS.map((section) => section.id)).toEqual(eventPackageCjs.internals.SECTION_IDS);
    expect(PACKAGE_SECTIONS.map((section) => section.label)).toEqual(
      eventPackageCjs.internals.SECTIONS.map((section) => section.label),
    );
  });

  it('shows staff the seven staff spreadsheets, and says who exports orders and the package', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Data export' })).toBeInTheDocument();
    for (const name of ['Export sessions', 'Export speakers', 'Export speaker logistics', 'Export organizations and sponsors', 'Export organization representatives', 'Export feedback', 'Export invoices']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: 'Export ticket orders' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export admissions' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export contact messages' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Event data package' })).toBeNull();
    expect(screen.getByText('An operator exports ticket orders, admissions, contact messages, and the event data package.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Attendees' })).toHaveAttribute('href', '/admin/attendees');
  });

  it('exports one spreadsheet, saves the file, and states the count and the audit in place', async () => {
    callMock.mockResolvedValueOnce({ filename: 'sessions-2026-10-01.csv', csv: '\uFEFF"Session ID"\r\n', rowCount: 12 });
    renderPage();
    const button = screen.getByRole('button', { name: 'Export sessions' });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    await settle();
    expect(callMock).toHaveBeenCalledTimes(1);
    expect(callMock).toHaveBeenCalledWith('exportEventData', { dataset: 'sessions' });
    expect(saveTextFileMock).toHaveBeenCalledWith('sessions-2026-10-01.csv', '\uFEFF"Session ID"\r\n');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Exported 12 sessions to sessions-2026-10-01.csv.',
    );
  });

  it.each([
    {
      buttonName: 'Export sessions',
      exportName: 'sessions spreadsheet',
      request: callMock,
      response: { filename: 'sessions.csv', csv: '', rowCount: 1 },
      finished: 'Exported 1 session to sessions.csv.',
    },
    {
      buttonName: 'Download event data package',
      exportName: 'event data package',
      request: downloadMock,
      response: { filename: 'event.zip', bytes: 2048 },
      finished: 'Downloaded event.zip.',
    },
  ])('explains a slow $exportName download without losing focus or repeating the request', async ({
    buttonName, exportName, request, response, finished,
  }) => {
    vi.useFakeTimers();
    try {
      tier = 'operator';
      let finish;
      request.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      renderPage();
      const button = screen.getByRole('button', { name: buttonName });
      act(() => button.focus());
      fireEvent.click(button);
      const status = screen.getByRole('status');
      expect(status).toHaveTextContent(`Preparing the ${exportName}…`);

      act(() => vi.advanceTimersByTime(9999));
      expect(status).toHaveTextContent(`Preparing the ${exportName}…`);
      expect(status).not.toHaveTextContent('Still');

      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByRole('status')).toBe(status);
      expect(status).toHaveTextContent(`Still preparing the ${exportName}… Keep this page open for the download.`);
      expect(button).toHaveFocus();
      fireEvent.click(button);
      expect(request).toHaveBeenCalledTimes(1);

      await act(async () => finish(response));
      expect(screen.getByRole('status')).toBe(status);
      expect(status).toHaveTextContent(finished);
      expect(button).not.toHaveAttribute('aria-busy');
      expect(button).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });

  it('states a refusal in the server’s words and saves nothing', async () => {
    callMock.mockRejectedValueOnce(new Error('dataset: only an operator can export orders.'));
    tier = 'operator';
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Export ticket orders' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('The spreadsheet could not be downloaded. Try again.');
    expect(saveTextFileMock).not.toHaveBeenCalled();
  });

  it('gives the site of an organization its messages, feedback and invoices, by tier', () => {
    features = { events: true };
    const exports = () => screen.getAllByRole('button', { name: /^Export / }).map((button) => button.textContent.replace('Export ', ''));
    const { unmount } = renderPage();
    expect(exports()).toEqual(['feedback', 'invoices']);
    expect(screen.getByText('An operator exports contact messages and the data package.')).toBeInTheDocument();
    unmount();
    tier = 'operator';
    renderPage();
    expect(exports()).toEqual(['contact messages', 'feedback', 'invoices']);
  });

  it('gives an operator orders, admissions, and the package with every part chosen and staff notes off', () => {
    tier = 'operator';
    renderPage();
    expect(screen.getByRole('button', { name: 'Export ticket orders' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export admissions' })).toBeInTheDocument();
    const group = screen.getByRole('group', { name: `Parts to include (9 of 9 chosen)` });
    for (const section of PACKAGE_SECTIONS) {
      expect(within(group).getByRole('checkbox', { name: section.label })).toBeChecked();
    }
    expect(screen.getByRole('checkbox', { name: 'Include staff notes on session pitches' })).not.toBeChecked();
    expect(screen.queryByText(/An operator exports/)).toBeNull();
    // The server builds every package file from live records (eventPackage.cjs datasetFile).
    expect(screen.getByText(/Download published records, including hidden records/)).toBeInTheDocument();
    expect(screen.getByText(/current records and drafts, with their status/)).toBeInTheDocument();
  });

  it('downloads the package with the parts and the staff-note choice the operator made', async () => {
    tier = 'operator';
    downloadMock.mockResolvedValueOnce({ filename: 'event-data-package-2026-10-01.zip', bytes: 2048 });
    renderPage();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ticket orders and admissions' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include staff notes on session pitches' }));
    expect(screen.getByRole('group', { name: 'Parts to include (8 of 9 chosen)' })).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Download event data package' });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-busy', 'true');
    await settle();
    expect(downloadMock).toHaveBeenCalledTimes(1);
    const [args] = downloadMock.mock.calls[0];
    expect(args.sections).toEqual(['content', 'program', 'speakers', 'organizations', 'materials', 'attendees', 'billing', 'pitches']);
    expect(args.includeStaffNotes).toBe(true);
    await expect(args.getIdToken()).resolves.toBe('id-token');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Downloaded event-data-package-2026-10-01.zip.',
    );
  });

  it('says why when no part is chosen, and sends nothing', async () => {
    tier = 'operator';
    renderPage();
    for (const section of PACKAGE_SECTIONS) {
      fireEvent.click(screen.getByRole('checkbox', { name: section.label }));
    }
    const button = screen.getByRole('button', { name: 'Download event data package' });
    expect(button).not.toBeDisabled();
    fireEvent.click(button);
    await settle();
    expect(downloadMock).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toHaveTextContent('Choose at least one part to include.');
  });

  it('states a package refusal, such as a package too large for the page', async () => {
    tier = 'operator';
    downloadMock.mockRejectedValueOnce(new Error('This event is too large to package here. Run scripts/export-event-package.cjs from a terminal instead (docs/operator/archive-handoff.md).'));
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Download event data package' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent(/too large for one download/);
  });

  describe('the deletion a year after the conference', () => {
    const CONFERENCE = { timezone: 'America/New_York', days: [{ date: '2027-03-12' }], conferenceDeletionSince: '2027-01-01T00:00:00.000Z' };
    const panel = () => screen.queryByRole('heading', { name: 'Deletion after the event' });

    it('has no panel and asks nothing while it is off, or for an event that ended before', () => {
      for (const event of [{}, { ...CONFERENCE, conferenceDeletionSince: undefined }, { ...CONFERENCE, conferenceDeletionSince: '2027-04-01T00:00:00.000Z' }]) {
        eventConfig = event;
        const { unmount } = renderPage();
        expect(panel()).toBeNull();
        unmount();
      }
      expect(callMock).not.toHaveBeenCalled();
    });

    it('says when the data goes', async () => {
      eventConfig = CONFERENCE;
      callMock.mockResolvedValueOnce({ deleteAfter: '2028-03-12T05:00:00.000Z', waiting: null });
      renderPage();
      expect(panel()).toBeInTheDocument();
      expect(callMock).toHaveBeenCalledWith('getConferenceDeletion', {});
      expect(await screen.findByText('On March 12, 2028')).toBeInTheDocument();
    });

    it('says why it waits, and leads to the Owners', async () => {
      eventConfig = CONFERENCE;
      callMock.mockResolvedValueOnce({ deleteAfter: '2028-03-12T05:00:00.000Z', waiting: { since: '2028-02-11T05:00:00.000Z', owners: ['a@example.org', 'b@example.org'] } });
      renderPage();
      expect(await screen.findByText('The deletion has waited since February 11, 2028.')).toBeInTheDocument();
      expect(screen.getByText(/did not reach a@example.org and b@example.org/)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Open Access' })).toHaveAttribute('href', '/admin/access');
    });

    it('says that a site with two events deletes nothing by itself', async () => {
      eventConfig = CONFERENCE;
      callMock.mockResolvedValueOnce({ deleteAfter: null, waiting: { earlierEvent: true }, deleted: null });
      renderPage();
      expect((await screen.findByText('Nothing is deleted by itself.')).closest('p')).toHaveTextContent(/held an earlier event too/);
    });

    const counts = {
      accounts: { go: 41, staff: 2, speakers: 9 }, orders: { go: 36, wait: 1, done: 0 },
      admissions: [{ type: 'General', status: 'valid', count: 30 }, { type: 'Student', status: 'refunded', count: 1 }],
    };
    const startedAt = '2028-03-12T05:00:00.000Z';
    it.each([
      ['was turned off halfway', { startedAt, finishedAt: null, counts: null }, null, /^The deletion began on March 12, 2028\. It is turned off now, so the rest of the data stays\.$/, null],
      ['is not finished', { startedAt, finishedAt: null, counts: null }, null, /^The deletion began on March 12, 2028\. It continues each hour until everything is gone\.$/, startedAt],
      ['waits for one order', { startedAt, finishedAt: null, counts }, { since: startedAt, orders: 1 }, /March 12, 2028\. 1 order still has its names, because its payment, refund or dispute is open\./, startedAt],
      ['is done', { startedAt, finishedAt: '2028-03-14T05:00:00.000Z', counts }, null, /was deleted on March 14, 2028\. 41 accounts went\. 37 orders stayed with their amounts, without names\.$/, null],
    ])('says what the deletion did when it %s', async (_name, deleted, waiting, words, deleteAfter) => {
      eventConfig = { ...CONFERENCE, conferenceDeletionSince: undefined, accountsDeletedOn: '2028-03-12' };
      callMock.mockResolvedValueOnce({ deleteAfter, waiting, deleted });
      renderPage();
      expect((await screen.findByText(/^The (deletion began|attendee and order data was deleted) on/)).closest('p')).toHaveTextContent(words);
      if (!deleted.counts) return;
      expect(screen.getByText('Admissions before the deletion: 31')).toBeInTheDocument();
      expect(screen.getByText('Student, refunded: 1')).toBeInTheDocument();
    });

    it('offers another try when the date cannot be read', async () => {
      eventConfig = CONFERENCE;
      callMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ deleteAfter: '2028-03-12T05:00:00.000Z', waiting: null });
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
      expect(await screen.findByText('On March 12, 2028')).toBeInTheDocument();
    });
  });
});
