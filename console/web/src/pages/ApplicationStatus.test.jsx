import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { CONSOLE_BUILD_PHASES } from 'shared/consoleRequest';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthContext } from '../auth.jsx';
import { AppRoutes } from '../App.jsx';
import { application, callsTo, connections, fullAnswers, serveApi, smallEventsAnswers } from '../test/application.js';
import { fakeAuth, renderPage } from '../test/renderPage.jsx';
import ApplicationStatus from './ApplicationStatus.jsx';

vi.mock('../api.js', () => ({ callApi: vi.fn() }));

const page = () => renderPage(<ApplicationStatus />, {
  path: '/organizations/o1/applications/a1',
  route: '/organizations/:orgId/applications/:appId',
});

function serveStatus(overrides) {
  serveApi({ getApplication: { application: application(overrides) } });
}

const BUILD_IDS = CONSOLE_BUILD_PHASES.flatMap((phase) => phase.steps);
function progressAt(index, startedAt = '2026-11-04T15:00:00.000Z') {
  const current = BUILD_IDS[index];
  return { failed: false, needsReconnect: false, current, done: index, total: 13, step: index + 1,
    phrase: CONSOLE_BUILD_PHASES.find((phase) => phase.steps.includes(current)).label, startedAt, delayed: false };
}

async function advanceClock(ms) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

describe('ApplicationStatus', () => {
  beforeEach(() => {
    serveStatus({ status: 'approved', canEdit: false, canWithdraw: false });
  });

  it.each([
    ['a new request', { site: false, organization: false, event: false, webAddress: false, tickets: false, email: false }, 'site'],
    ['the first two answers complete', { site: true, organizer: true, organization: true, event: true, webAddress: false, tickets: false, email: false }, 'web-address'],
    ['an unfinished later answer', { site: true, organizer: true, organization: true, event: true, webAddress: true, team: false, tickets: true, email: false }, 'email'],
    ['all answers complete', { site: true, organizer: true, organization: true, event: true, webAddress: true, team: false, tickets: true, email: true }, 'review'],
  ])('continues %s at the first unfinished answer or Review', async (_name, progress, step) => {
    serveStatus({ status: 'draft', canEdit: true, progress });
    page();
    expect(await screen.findByRole('link', { name: 'Continue the setup' }))
      .toHaveAttribute('href', `/organizations/o1/applications/a1/${step}`);
  });

  it('names a site for small events after its organization and asks for no ticket account', async () => {
    serveStatus({ status: 'draft', canEdit: true, answers: { ...smallEventsAnswers(), tickets: { choice: 'eventbrite' } }, connections: connections({ stripe: { available: true, connected: false } }) });
    page();
    expect(await screen.findByRole('heading', { level: 1, name: 'NC Local' })).toBeInTheDocument();
    expect(screen.queryByText(/Eventbrite/)).not.toBeInTheDocument();
  });

  it('shows plain steps with the live state', async () => {
    serveStatus({
      status: 'approved',
      canEdit: false,
      canWithdraw: false,
      acceptance: { version: 1, name: 'Ana Owner', at: '2026-11-04T15:00:00.000Z' },
    });
    page();
    expect(await screen.findByRole('heading', { level: 1, name: 'NC Local News Summit' })).toBeInTheDocument();
    expect(screen.getAllByText('We are building your site')).toHaveLength(2);
    const stages = screen.getAllByRole('listitem').filter((item) => item.classList.contains('stage'));
    expect(stages.map((s) => s.textContent)).toEqual([
      'Answer the setup questions and accept the agreementDone',
      'We are building your siteNow',
      'Your site is readyNot started',
    ]);
    expect(stages[1]).toHaveAttribute('aria-current', 'step');
    // The address waits for the finished site, so it never opens to a hosting error page.
    expect(screen.queryByText('nclocal.eventrunner.org')).not.toBeInTheDocument();
    expect(screen.getByText(/Ana Owner accepted the agreement on 4 November 2026/)).toBeInTheDocument();
  });

  it('tells a client they can leave during a build, and what is next', async () => {
    serveStatus({ status: 'building', myRole: 'owner', canEdit: false, canWithdraw: false, build: {
      failed: false, needsReconnect: false, current: 'web-address', done: 3, total: 13, step: 4,
      phrase: 'Setting up your web address', startedAt: '2026-11-04T15:00:00.000Z', elapsedMinutes: 38, delayed: false,
    } });
    page();
    expect(await screen.findByText('You can close this page')).toBeInTheDocument();
    expect(screen.getByText('Builds usually take about an hour. We will email you when your site is ready.')).toBeInTheDocument();
    expect(screen.getByText('Time since setup started: 38 minutes.')).toBeInTheDocument();
    expect(screen.getByText(/the Event Runner team gets the details right away/)).toBeInTheDocument();
    expect(screen.getByText('Step 2 of 7. Now: Setting up your web address. Next: Setting up email and tickets.')).toBeInTheDocument();
    // Every build step shows in plain words, with the one underway marked and explained.
    const steps = within(screen.getByRole('list', { name: 'Build steps' })).getAllByRole('listitem');
    expect(steps).toHaveLength(7);
    expect(steps[0]).toHaveTextContent('Setting up your hosting, done');
    expect(steps[1]).toHaveAttribute('aria-current', 'step');
    expect(steps[2]).not.toHaveAttribute('aria-current');
    const progress = screen.getByRole('progressbar', { name: 'Build progress' });
    expect(progress).toHaveAttribute('value', '1');
    expect(progress).toHaveAttribute('max', '7');
    expect(screen.getByRole('status')).toHaveTextContent('Step 2 of 7');
  });

  it('says the build is starting before its first step, and names no next step after the last', async () => {
    serveStatus({ status: 'approved', myRole: 'editor', canEdit: false, canWithdraw: false });
    const { unmount } = page();
    expect(await screen.findByText('0 of 7 steps done. Now: Starting the build. Next: Setting up your hosting.')).toBeInTheDocument();
    expect(screen.getByText(/We will email your team owners when your site is ready/)).toBeInTheDocument();
    unmount();
    serveStatus({ status: 'building', canEdit: false, canWithdraw: false, build: { failed: false, needsReconnect: false,
      current: 'ready', done: 12, total: 13, step: 13, phrase: 'Emailing the link to your site' } });
    page();
    expect(await screen.findByText('Step 7 of 7. Now: Emailing the link to your site.')).toBeInTheDocument();
  });

  it('shows the building and ready states', async () => {
    serveStatus({ status: 'building', canEdit: false, canWithdraw: false });
    page();
    expect(await screen.findAllByText('We are building your site')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Withdraw the request' })).not.toBeInTheDocument();
  });

  it('shows the ready state', async () => {
    serveStatus({ status: 'ready', canEdit: false, canWithdraw: false });
    page();
    const stages = await screen.findAllByRole('listitem');
    expect(stages[2]).toHaveTextContent('Your site is readyDone');
    expect(screen.getByRole('link', { name: 'Open your admin panel' })).toHaveAttribute('href', 'https://nclocal.eventrunner.org/admin');
    const back = screen.getByRole('link', { name: 'Back to your event sites' });
    expect(back).toHaveAttribute('href', '/organizations/o1');
    expect(back).toHaveClass('button');
    expect(screen.getByRole('link', { name: 'nclocal.eventrunner.org' })).toHaveAttribute('href', 'https://nclocal.eventrunner.org');
    expect(screen.queryByText('You can close this page')).not.toBeInTheDocument();
  });

  it('uses the Event Runner help inbox on the build tracker', async () => {
    serveStatus({ status: 'ready', canEdit: false, canWithdraw: false });
    render(
      <AuthContext.Provider value={fakeAuth()}>
        <MemoryRouter initialEntries={['/organizations/o1/applications/a1']}>
          <AppRoutes />
        </MemoryRouter>
      </AuthContext.Provider>,
    );
    expect(await screen.findByRole('link', { name: 'info@eventrunner.org' }))
      .toHaveAttribute('href', 'mailto:info@eventrunner.org');
  });

  it('shows an automatic retry as activity without asking the Owner to retry', async () => {
    serveStatus({ status: 'building', canEdit: false, canWithdraw: false,
      build: { ...progressAt(8), elapsedMinutes: 64, delayed: true, retrying: true } });
    page();
    expect(await screen.findByText(/trying again automatically.*already has the details/)).toBeInTheDocument();
    expect(screen.getByText('Time since setup started: 1 hour 4 minutes.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('shows the mounted admin link after the route is published', async () => {
    serveStatus({ status: 'ready', publicBase: 'https://client.example.test/events/summit/', canEdit: false, canWithdraw: false });
    page();
    expect(await screen.findByRole('link', { name: 'Open your admin panel' }))
      .toHaveAttribute('href', 'https://client.example.test/events/summit/admin');
  });

  it('names the progress panel and keeps the agreement separate from the main action', async () => {
    serveStatus({ status: 'ready', canEdit: false, canWithdraw: false, acceptance: { name: 'Ana Owner', at: '2026-11-04T15:00:00.000Z' } });
    page();
    const progress = await screen.findByRole('complementary', { name: 'Setup progress' });
    expect(within(progress).getAllByRole('listitem')[2]).toHaveAttribute('aria-current', 'step');
    const agreement = screen.getByRole('region', { name: 'Agreement' });
    expect(within(agreement).getByRole('link', { name: 'Read the agreement' })).toHaveAttribute('href', '/organizations/o1/applications/a1/accepted-agreement');
    expect(within(progress).queryByRole('link', { name: 'Open your admin panel' })).not.toBeInTheDocument();
  });

  it('announces actual build activity with the next step', async () => {
    serveStatus({ status: 'building', canEdit: false, build: { failed: false,
      current: 'web-address', done: 3, total: 13, step: 4, phrase: 'Setting up your web address' } });
    page();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.getByRole('status')).toHaveTextContent('Step 2 of 7. Now: Setting up your web address. Next: Setting up email and tickets.');
  });

  it('moves through every step at five-second reads, explains a restart, and stops when ready', async () => {
    vi.useFakeTimers();
    let build = progressAt(0);
    let status = 'building';
    serveApi({ getApplication: () => ({ application: application({ status, canEdit: false, canWithdraw: false, build }) }) });
    const mounted = page();
    try {
      await act(async () => {});
      for (let index = 0; index < BUILD_IDS.length; index += 1) {
        build = progressAt(index);
        if (index > 0) await advanceClock(5000);
        expect(screen.getAllByRole('status')).toHaveLength(1);
        const stage = CONSOLE_BUILD_PHASES.findIndex((phase) => phase.steps.includes(BUILD_IDS[index]));
        expect(screen.getByRole('status')).toHaveTextContent(`Step ${stage + 1} of 7.`);
        expect(screen.getByRole('progressbar')).toHaveAttribute('value', String(stage));
      }
      build = { failed: false, current: null, done: 0, total: 13, step: 0, phrase: 'Starting the build',
        startedAt: '2026-11-04T16:00:00.000Z', delayed: false };
      await advanceClock(5000);
      expect(screen.getByText(/The build started again/)).toBeInTheDocument();
      expect(screen.getByRole('progressbar')).toHaveAttribute('value', '0');
      build = progressAt(0, '2026-11-04T16:01:00.000Z');
      await advanceClock(5000);
      expect(screen.getByText(/The build started again/)).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Step 1 of 7.');
      status = 'ready';
      await advanceClock(5000);
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      const reads = callsTo('getApplication').length;
      await advanceClock(60_000);
      expect(callsTo('getApplication')).toHaveLength(reads);
    } finally {
      mounted.unmount();
      vi.useRealTimers();
    }
  });

  it('serializes reads, says a slow step is delayed and notices recovery from failure', async () => {
    vi.useFakeTimers();
    let finishRead;
    let reads = 0;
    const running = application({ status: 'building', myRole: 'editor', canEdit: false, canWithdraw: false, build: progressAt(3) });
    serveApi({ getApplication: () => {
      reads += 1;
      return reads === 1 ? { application: running } : new Promise((resolve) => { finishRead = resolve; });
    } });
    const mounted = page();
    try {
      await act(async () => {});
      await advanceClock(5000);
      expect(reads).toBe(2);
      await advanceClock(30_000);
      expect(reads).toBe(2);
      await act(async () => finishRead({ application: { ...running, build: { ...running.build, delayed: true } } }));
      expect(screen.getByText('We are still working on your site. Some builds take longer.')).toBeInTheDocument();
      expect(screen.getAllByRole('status').filter((node) => node.textContent.includes('Step 2 of 7'))).toHaveLength(1);
      await advanceClock(5000);
      await act(async () => finishRead({ application: { ...running, build: { failed: true, needsReconnect: false } } }));
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('There is nothing you need to do.');
      expect(screen.queryByText(/is told about every build/)).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
      const failedReads = reads;
      await advanceClock(29_999);
      expect(reads).toBe(failedReads);
      await advanceClock(1);
      expect(reads).toBe(failedReads + 1);
      await act(async () => finishRead({ application: { ...running, build: progressAt(0, '2026-11-04T17:00:00.000Z') } }));
      expect(screen.queryByText('The build did not finish')).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Step 1 of 7.');
      expect(screen.getByText(/The build started again/)).toBeInTheDocument();
      await advanceClock(5000);
      expect(reads).toBe(failedReads + 2);
    } finally {
      mounted.unmount();
      vi.useRealTimers();
    }
  });

  it('reads nothing in a hidden tab, and reads at once when the person comes back', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const show = async (state) => {
      visibility.mockReturnValue(state);
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    };
    serveStatus({ status: 'building', canEdit: false, canWithdraw: false, build: progressAt(3) });
    const mounted = page();
    try {
      await act(async () => {});
      await advanceClock(5000);
      const reads = callsTo('getApplication').length;
      await show('hidden');
      await advanceClock(3_600_000);
      expect(callsTo('getApplication')).toHaveLength(reads);
      await show('visible');
      expect(callsTo('getApplication')).toHaveLength(reads + 1);
      await advanceClock(5000);
      expect(callsTo('getApplication')).toHaveLength(reads + 2);
    } finally {
      mounted.unmount();
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('ignores an old in-flight poll after the reader opens another request', async () => {
    vi.useFakeTimers();
    let reads = 0;
    let finishOld;
    const old = application({ status: 'building', canEdit: false, canWithdraw: false, build: progressAt(3) });
    const next = application({ id: 'a2', status: 'ready', canEdit: false, canWithdraw: false,
      answers: { ...fullAnswers(), event: { ...fullAnswers().event, name: 'Another synthetic event' } } });
    serveApi({ getApplication: ({ appId }) => {
      if (appId === 'a2') return { application: next };
      reads += 1;
      return reads === 1 ? { application: old } : new Promise((resolve) => { finishOld = resolve; });
    } });
    function SwitchRequest() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate('/organizations/o1/applications/a2')}>Open another request</button>;
    }
    const mounted = renderPage(<><SwitchRequest /><ApplicationStatus /></>, {
      path: '/organizations/o1/applications/a1', route: '/organizations/:orgId/applications/:appId',
    });
    try {
      await act(async () => {});
      await advanceClock(5000);
      expect(reads).toBe(2);
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Open another request' })));
      expect(screen.getByRole('heading', { level: 1, name: 'Another synthetic event' })).toBeInTheDocument();
      await act(async () => finishOld({ application: old }));
      expect(screen.getByRole('heading', { level: 1, name: 'Another synthetic event' })).toBeInTheDocument();
      await advanceClock(60_000);
      expect(reads).toBe(2);
    } finally {
      mounted.unmount();
      vi.useRealTimers();
    }
  });

  it.each(['ready', 'launched', 'withdrawn', 'declined'])('shows no build activity for a %s request', async (status) => {
    serveStatus({ status, canEdit: false, canWithdraw: false });
    page();
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    if (['withdrawn', 'declined'].includes(status)) {
      expect(screen.queryByRole('complementary', { name: 'Setup progress' })).not.toBeInTheDocument();
    }
  });

  it('does not show activity when the build did not finish', async () => {
    serveStatus({ status: 'building', canEdit: false, canWithdraw: false, build: { failed: true, needsReconnect: false } });
    page();
    expect(await screen.findByText(/There is nothing you need to do/)).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('offers to continue a draft', async () => {
    serveStatus({ status: 'draft', progress: { site: true, organization: false } });
    page();
    expect(await screen.findByRole('link', { name: 'Continue the setup' })).toHaveAttribute('href', '/organizations/o1/applications/a1/organization');
  });

  it('withdraws after one question, and Cancel keeps the request', async () => {
    let status = 'draft';
    serveApi({
      getApplication: () => ({ application: application({ status, canEdit: status === 'draft', canWithdraw: status !== 'withdrawn' }) }),
      withdrawApplication: () => { status = 'withdrawn'; return { status }; },
    });
    page();
    fireEvent.click(await screen.findByRole('button', { name: 'Withdraw the request' }));
    const group = screen.getByRole('group', { name: 'Withdraw the request' });
    expect(within(group).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    fireEvent.click(within(group).getByRole('button', { name: 'Cancel' }));
    expect(callsTo('withdrawApplication')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Withdraw the request' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, withdraw' }));
    expect(await screen.findByText('You withdrew the request.')).toBeInTheDocument();
    expect(await screen.findByText(/This request is withdrawn/)).toBeInTheDocument();
    expect(callsTo('withdrawApplication')).toEqual([{ orgId: 'o1', appId: 'a1' }]);
    expect(screen.queryByRole('button', { name: 'Withdraw the request' })).not.toBeInTheDocument();
  });

  it('links to the accepted agreement, to read again', async () => {
    serveStatus({ status: 'approved', canEdit: false, canWithdraw: false, acceptance: { version: 1, name: 'Ana Owner', at: '2026-11-04T15:00:00.000Z' } });
    page();
    expect(await screen.findByRole('link', { name: 'Read the agreement' })).toHaveAttribute('href', '/organizations/o1/applications/a1/accepted-agreement');
  });

  it('shows a declined request with its note', async () => {
    serveStatus({ status: 'declined', note: 'This is not an event.', canEdit: false, canWithdraw: false });
    page();
    expect(await screen.findByRole('note')).toHaveTextContent('This is not an event.');
    expect(screen.getByText('This request is closed.')).toBeInTheDocument();
  });

  describe('the connected account', () => {
    const notConnected = { available: true, connected: false, displayName: null, connectedAt: null };

    it('connects and disconnects until the agreement is accepted', async () => {
      let linked = connections();
      serveApi({
        getApplication: () => ({ application: application({ connections: linked }) }),
        disconnectAccount: () => {
          linked = connections({ stripe: notConnected });
          return { connections: linked, errors: {}, revoked: true, shared: false };
        },
      });
      page();
      expect(await screen.findByText('Connected: NC Local')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
      fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
      expect(await screen.findByText('You disconnected your Stripe account.')).toBeInTheDocument();
      expect(await screen.findByRole('button', { name: 'Connect with Stripe' })).toBeInTheDocument();
      expect(callsTo('disconnectAccount')).toEqual([{ orgId: 'o1', appId: 'a1', provider: 'stripe' }]);
    });

    it('an Owner sees the Stripe sales impact and must type DISCONNECT on a built site', async () => {
      const built = connections({ canChange: false, canDisconnect: false, built: true, stripe: { available: true, connected: true, canEnd: true, displayName: 'NC Local', connectedAt: '2026-11-02T00:00:00.000Z' } });
      const linked = application({ status: 'ready', canEdit: false, canWithdraw: false, connections: built });
      serveApi({
        getApplication: () => ({ application: linked }),
        disconnectAccount: () => ({ connections: { ...built, stripe: notConnected }, errors: {}, revoked: true, shared: false }),
        stripeDisconnectContext: () => ({ nextEventDay: '2026-12-04', checkouts: { open: 2, paid: 7, more: false, lastPaidAt: '2026-11-28T15:00:00.000Z' } }),
      });
      page();
      fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
      const confirmation = screen.getByRole('group', { name: 'Disconnect your Stripe account' });
      expect(await within(confirmation).findByText(/Recent Stripe orders: 7 paid orders, the latest on 28 November 2026\. Buyers paying now: 2\. Next event day: 4 December 2026\./)).toBeInTheDocument();
      expect(callsTo('stripeDisconnectContext')).toEqual([{ orgId: 'o1', appId: 'a1' }]);
      expect(confirmation).toHaveTextContent('Open and scheduled paid ticket sales stop');
      expect(confirmation).toHaveTextContent('Reconnecting is not guaranteed.');
      const input = screen.getByRole('textbox', { name: 'Type DISCONNECT to confirm' });
      const button = screen.getByRole('button', { name: 'Disconnect' });
      expect(input).toHaveFocus();
      expect(button).toBeDisabled();
      fireEvent.change(input, { target: { value: 'disconnect' } });
      expect(button).toBeDisabled();
      expect(callsTo('disconnectAccount')).toEqual([]);
      fireEvent.change(input, { target: { value: 'DISCONNECT' } });
      fireEvent.click(button);
      expect(await screen.findByText(/Your site no longer sells paid tickets/)).toBeInTheDocument();
      expect(callsTo('disconnectAccount')).toEqual([{ orgId: 'o1', appId: 'a1', provider: 'stripe', confirmation: 'DISCONNECT' }]);
    });

    it('a built site names who removes an Eventbrite account', async () => {
      const built = connections({ canChange: false, canDisconnect: false, built: true, stripe: { available: true, connected: false, canEnd: true }, eventbrite: { available: true, connected: true, displayName: 'NC Local', connectedAt: '2026-11-02T00:00:00.000Z', event: null } });
      serveStatus({ status: 'ready', canEdit: false, canWithdraw: false, connections: built });
      page();
      expect(await screen.findByText(/To disconnect this account, ask/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
    });

    it('a closed request with an unfinished change still offers Disconnect', async () => {
      const unfinished = { available: true, connected: false, unfinished: true, displayName: null, connectedAt: null };
      serveStatus({ status: 'withdrawn', canEdit: false, canWithdraw: false, connections: connections({ canChange: false, stripe: unfinished }) });
      page();
      expect(await screen.findByText(/An earlier change to this account did not finish/)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
    });

    it('an Editor sees the account and cannot change it', async () => {
      serveStatus({ status: 'approved', canEdit: false, myRole: 'editor', connections: connections({ canChange: false, canDisconnect: false }) });
      page();
      expect(await screen.findByText('Connected: NC Local')).toBeInTheDocument();
      expect(screen.getByText('Only an Owner can change this account.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Connect again' })).not.toBeInTheDocument();
    });

    it('from acceptance on, the account cannot change while the build is well', async () => {
      serveStatus({ status: 'approved', canEdit: false, canWithdraw: false, connections: connections({ canChange: false, canDisconnect: false }) });
      page();
      expect(await screen.findByText('Connected: NC Local')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Connect again' })).not.toBeInTheDocument();
    });

    it('a closed request can only disconnect, and asks for nothing new', async () => {
      serveStatus({ status: 'withdrawn', canEdit: false, canWithdraw: false, connections: connections({ canChange: false, canDisconnect: true }) });
      page();
      expect(await screen.findByRole('button', { name: 'Disconnect' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Connect again' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Connect with Eventbrite' })).not.toBeInTheDocument();
    });

    it.each([
      ['moving', /moving the site from spreadsheet tickets to Stripe/],
      ['changing', /is changing from spreadsheet tickets to Stripe now/],
      ['saved', /with its next update/],
      ['failed', /An Owner can try again on the Ticketing page of the site/],
      ['done', null],
    ])('says where a first Stripe account from the site is: %s', async (stripeStart, words) => {
      const answers = { ...application().answers, tickets: { choice: 'spreadsheet' } };
      serveStatus({ status: 'launched', canEdit: false, answers, stripeStart, connections: connections({ canChange: false, canDisconnect: true }) });
      page();
      expect(await screen.findByText('Connected: NC Local')).toBeInTheDocument();
      if (words) expect(screen.getByText(words)).toBeInTheDocument();
      else expect(screen.queryByText(/spreadsheet tickets/)).not.toBeInTheDocument();
    });

    it('asks nothing of a request that needs no account', async () => {
      const answers = { ...application().answers, tickets: { choice: 'spreadsheet' } };
      serveStatus({ status: 'approved', canEdit: false, answers, connections: connections({ canChange: false, canDisconnect: false, stripe: notConnected }) });
      page();
      expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Connect with/ })).not.toBeInTheDocument();
    });
  });

  it('shows a load error', async () => {
    serveApi({ getApplication: () => { throw new Error('We could not find that request.'); } });
    page();
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not find that request.');
  });

  it('says when the copy of the agreement could not be emailed', async () => {
    render(
      <AuthContext.Provider value={fakeAuth()}>
        <MemoryRouter initialEntries={[{ pathname: '/organizations/o1/applications/a1', state: { copyFailed: true } }]}>
          <Routes><Route path="/organizations/:orgId/applications/:appId" element={<ApplicationStatus />} /></Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );
    expect(await screen.findByText(/could not email your copy of the agreement/)).toBeInTheDocument();
  });

  describe('a waiting build', () => {
    const WAITING = { status: 'building', myRole: 'owner', canEdit: false, canWithdraw: false,
      build: { ...progressAt(3), waiting: true } };

    it('lets an operator resume a wait through the existing action', async () => {
      let waiting = true;
      serveApi({
        getApplication: () => ({ application: application({ ...WAITING, operator: true, myRole: null, build: { ...progressAt(3), ...(waiting ? { waiting: true } : {}) } }) }),
        retryBuild: () => { waiting = false; return { started: true }; },
      });
      page();
      const button = await screen.findByRole('button', { name: 'Check again' });
      expect(screen.getByRole('note')).toHaveTextContent('Your web address needs more time');
      expect(screen.queryByText('The build did not finish')).not.toBeInTheDocument();
      expect(screen.queryByText('You can close this page')).not.toBeInTheDocument();
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
      const stages = screen.getAllByRole('listitem').filter((item) => item.classList.contains('stage'));
      expect(stages[1]).toHaveTextContent('Waiting');
      button.focus();
      expect(button).toHaveFocus();
      fireEvent.click(button);
      expect(await screen.findByText(/We started the build again/)).toBeInTheDocument();
      expect(callsTo('retryBuild')).toEqual([{ orgId: 'o1', appId: 'a1' }]);
      expect(screen.getByText('You can close this page')).toBeInTheDocument();
    });

    it.each(['owner', 'editor'])('shows a %s the wait while the hosting team handles it', async (myRole) => {
      serveStatus({ ...WAITING, myRole });
      page();
      expect(await screen.findByText(/The Event Runner team will check it again/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
      expect(screen.queryByText('The build did not finish')).not.toBeInTheDocument();
    });

    it('keeps reconnect recovery available if an account expires during the wait', async () => {
      serveStatus({ ...WAITING, build: { ...WAITING.build, needsReconnect: true },
        connections: connections({ stripe: { available: true, connected: false, displayName: null, connectedAt: null }, canChange: true, canDisconnect: true }) });
      page();
      expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Check again' })).not.toBeInTheDocument();
      expect(screen.queryByText('The build did not finish')).not.toBeInTheDocument();
    });
  });

  describe('a failed build', () => {
    const notConnected = { available: true, connected: false, displayName: null, connectedAt: null };
    const FAILED = { status: 'building', canEdit: false, canWithdraw: false, connections: connections({ canChange: false, canDisconnect: false }) };

    it('says the build did not finish and retries it, with no error text', async () => {
      let failed = true;
      serveApi({
        getApplication: () => ({ application: application({ ...FAILED, operator: true, myRole: null, build: failed ? { failed: true, needsReconnect: false } : { failed: false, needsReconnect: false } }) }),
        retryBuild: () => { failed = false; return { started: true }; },
      });
      page();
      expect(await screen.findByRole('note')).toHaveTextContent('The build did not finish');
      expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await screen.findByText(/We started the build again/)).toBeInTheDocument();
      expect(callsTo('retryBuild')).toEqual([{ orgId: 'o1', appId: 'a1' }]);
      expect(screen.queryByText('The build did not finish')).not.toBeInTheDocument();
      expect(screen.getByText('You can close this page')).toBeInTheDocument();
    });

    it('shows a refused retry', async () => {
      serveApi({
        getApplication: { application: application({ ...FAILED, operator: true, myRole: null, build: { failed: true, needsReconnect: false } }) },
        retryBuild: () => { throw new Error('You have retried this build too many times today.'); },
      });
      page();
      fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('too many times today');
    });

    it('a ticket account failure asks an Owner to reconnect first, and only that account', async () => {
      serveStatus({
        ...FAILED,
        build: { failed: true, needsReconnect: true },
        connections: connections({ canChange: false, canDisconnect: false, stripe: notConnected }),
      });
      page();
      expect(await screen.findByRole('note')).toHaveTextContent('could not use your Stripe account');
      expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    });

    it('shows the Eventbrite consent to an Owner who can reconnect, and not to an Editor', async () => {
      const eventbrite = {
        ...FAILED,
        answers: { ...fullAnswers(), tickets: { choice: 'eventbrite' } },
        build: { failed: true, needsReconnect: true },
        connections: connections({ canChange: false, canDisconnect: false, stripe: notConnected, eventbrite: notConnected }),
      };
      const consent = /By connecting, you authorize Event Runner to read your Eventbrite/;
      serveStatus(eventbrite);
      const { unmount } = page();
      expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
      expect(screen.getByText(consent)).toBeInTheDocument();
      unmount();
      serveStatus({ ...eventbrite, myRole: 'editor' });
      page();
      await screen.findByText(/Only an Owner can reconnect an account or retry the build/);
      expect(screen.queryByText(consent)).not.toBeInTheDocument();
    });

    it('lets an Owner reconnect a missing account while the hosting team handles a platform failure', async () => {
      serveStatus({
        ...FAILED,
        build: { failed: true, needsReconnect: true, needsHelp: true },
        connections: connections({ canChange: true, canDisconnect: false, stripe: notConnected }),
      });
      page();
      expect(await screen.findByText('Reconnect your Stripe account so the Event Runner team can continue setup.')).toBeInTheDocument();
      expect(screen.queryByText('Did not finish')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    });

    it('an account the build could not use is not called connected, and Reconnect comes before Retry', async () => {
      serveStatus({ ...FAILED, build: { failed: true, needsReconnect: true } });
      page();
      const note = await screen.findByRole('note');
      const reconnect = within(note).getByRole('button', { name: 'Reconnect' });
      const retry = within(note).getByRole('button', { name: 'Retry' });
      expect(reconnect.compareDocumentPosition(retry) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(note).getByText('We could not use this account: NC Local')).toBeInTheDocument();
      expect(screen.queryByText(/^Connected:/)).not.toBeInTheDocument();
    });

    it('once the Owner has reconnected, Retry leads and the new account is called connected', async () => {
      serveStatus({ ...FAILED, build: { failed: true, needsReconnect: true, reconnected: true } });
      page();
      const note = await screen.findByRole('note');
      expect(note).toHaveTextContent('You reconnected your Stripe account. Retry the build to continue.');
      expect(within(note).getByRole('button', { name: 'Retry' })).toHaveClass('primary');
      expect(within(note).getByRole('button', { name: 'Reconnect' })).not.toHaveClass('primary');
      expect(within(note).getByText('Connected: NC Local')).toBeInTheDocument();
    });

    it('an Editor can do neither, and is told who can', async () => {
      serveStatus({ ...FAILED, myRole: 'editor', build: { failed: true, needsReconnect: true } });
      page();
      expect(await screen.findByText(/Only an Owner can reconnect an account or retry the build/)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
    });

    it('an operator can retry and cannot reconnect', async () => {
      serveStatus({ ...FAILED, myRole: null, operator: true, build: { failed: true, needsReconnect: true } });
      page();
      expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument();
    });
  });

  it('never names the systems behind the console', async () => {
    serveStatus({
      status: 'building',
      canEdit: false,
      canWithdraw: false,
      answers: { ...application().answers, tickets: { choice: 'spreadsheet' } },
      connections: connections({ stripe: { available: true, connected: false, displayName: null, connectedAt: null } }),
      build: { failed: true, needsReconnect: false },
    });
    const { container } = page();
    await screen.findByText(/There is nothing you need to do/);
    expect(container.textContent).not.toMatch(/firebase|project|tenant|environment|webhook|secret|stripe|checkout/i);
  });
});
