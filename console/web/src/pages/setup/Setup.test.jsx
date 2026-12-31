import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useNavigate } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callApi } from '../../api.js';
import { application, callsTo, emptyAnswers, serveApi, smallEventsAnswers } from '../../test/application.js';
import { renderPage } from '../../test/renderPage.jsx';
import { renderSetup } from '../../test/setupPage.jsx';
import { keepAnswer, readKeptAnswer } from '../../setup/keptAnswers.js';
import Setup from './Setup.jsx';

vi.mock('../../api.js', () => ({ callApi: vi.fn() }));

beforeEach(() => {
  serveApi();
});

function setupViewport(wide) {
  const query = new EventTarget();
  query.matches = wide;
  vi.stubGlobal('matchMedia', () => query);
  return (next) => {
    query.matches = next;
    query.dispatchEvent(new Event('change'));
  };
}

describe('Setup', () => {
  it('keeps only setup fields before any save or page lifecycle callback', async () => {
    const app = application();
    const event = app.answers.event;
    app.answers.event = {
      ...event,
      password: 'synthetic password',
      days: event.days.map((day) => ({ ...day, card: 'synthetic card' })),
      venue: { ...event.venue, key: 'synthetic key', token: 'synthetic token' },
    };
    serveApi({ getApplication: { application: app } });
    renderSetup('event');
    fireEvent.change(await screen.findByLabelText('Event name'), { target: { value: 'Unfinished event' } });

    expect(callsTo('saveApplicationStep')).toHaveLength(0);
    const stored = window.sessionStorage.getItem('console.setup.ana:["o1","a1","event"]');
    expect(JSON.parse(stored)).toEqual({ step: 'event', answers: { ...event, name: 'Unfinished event' } });
    expect(window.localStorage.length).toBe(0);
  });

  it('offers a partial older answer and keeps fields that were absent from the copy', async () => {
    const scope = { userId: 'ana', orgId: 'o1', appId: 'a1' };
    keepAnswer(scope, { step: 'event', answers: { name: 'Older draft', venue: { name: 'Kept venue' } } });
    renderSetup('event');
    const use = await screen.findByRole('button', { name: 'Use kept answer' });
    expect(screen.getByLabelText('Event name')).toHaveValue('NC Local News Summit');
    expect(screen.getByLabelText('Venue name')).toHaveValue('City Hall');
    expect(callsTo('saveApplicationStep')).toHaveLength(0);

    fireEvent.click(use);
    expect(await screen.findByText('Draft restored.')).toBeInTheDocument();
    expect(screen.getByLabelText('Event name')).toHaveValue('Older draft');
    expect(screen.getByLabelText('Venue name')).toHaveValue('Kept venue');
    expect(screen.getByLabelText('Venue address')).toHaveValue('2 Main Street');
    expect(screen.getByLabelText('Date')).toHaveValue('2027-05-13');
    fireEvent.click(screen.getByRole('button', { name: 'Next: Your web address' }));
    await screen.findByRole('heading', { name: 'Your web address' });
    expect(readKeptAnswer(scope, 'event')).toBeNull();
  });

  it('keeps the latest edit when a save from before a page remount finishes', async () => {
    const scope = { userId: 'ana', orgId: 'o1', appId: 'a1' };
    let finish;
    serveApi({ saveApplicationStep: (body) => new Promise((resolve) => {
      if (!finish) finish = () => resolve({ step: body.step, saved: true, errors: {} });
    }) });
    const first = renderSetup('organization');
    fireEvent.change(await screen.findByLabelText('Organization name'), { target: { value: 'First edit' } });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    first.unmount();

    const second = renderSetup('organization');
    await screen.findByRole('button', { name: 'Use kept answer' });
    fireEvent.change(screen.getByLabelText('Organization name'), { target: { value: 'Latest edit' } });
    await act(async () => finish());
    expect(readKeptAnswer(scope, 'organization')?.answers.name).toBe('Latest edit');
    second.unmount();

    renderSetup('organization');
    fireEvent.click(await screen.findByRole('button', { name: 'Use kept answer' }));
    expect(screen.getByLabelText('Organization name')).toHaveValue('Latest edit');
  });

  it.each(['use', 'discard'])('offers a failed answer after reload and lets the reader %s it explicitly', async (choice) => {
    const scope = { userId: 'ana', orgId: 'o1', appId: 'a1' };
    serveApi({ saveApplicationStep: () => { throw new Error('Offline'); } });
    const first = renderSetup('organization');
    const field = await screen.findByLabelText('Organization name');
    fireEvent.change(field, { target: { value: 'Unsaved organization' } });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    await screen.findByText(/Not saved/);
    await act(async () => first.unmount());
    serveApi();
    callApi.mockClear();
    renderSetup('organization');
    const use = await screen.findByRole('button', { name: 'Use kept answer' });
    expect(screen.getByLabelText('Organization name')).toHaveValue('NC Local');
    expect(callsTo('saveApplicationStep')).toHaveLength(0);
    fireEvent.click(choice === 'use' ? use : screen.getByRole('button', { name: 'Discard kept answer' }));
    expect(screen.queryByRole('button', { name: 'Use kept answer' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Organization name')).toHaveFocus();
    if (choice === 'use') {
      expect(screen.getByLabelText('Organization name')).toHaveValue('Unsaved organization');
      fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
      await screen.findByRole('heading', { name: 'Your event' });
      expect(callsTo('saveApplicationStep')[0].answers.name).toBe('Unsaved organization');
    }
    expect(readKeptAnswer(scope, 'organization')).toBeNull();
  });

  it('offers no answer from another user in this tab', async () => {
    keepAnswer({ userId: 'someone-else', orgId: 'o1', appId: 'a1' }, { step: 'organization', answers: { name: 'Private answer' } });
    renderSetup('organization');
    await screen.findByLabelText('Organization name');
    expect(screen.queryByRole('button', { name: 'Use kept answer' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Organization name')).toHaveValue('NC Local');
  });

  it('keeps a refused answer after another step saves and the optimistic answer is shown again', async () => {
    const scope = { userId: 'ana', orgId: 'o1', appId: 'a1' };
    serveApi({ saveApplicationStep: (body) => ({ step: body.step, saved: body.step !== 'webAddress',
      answers: body.answers, errors: body.step === 'webAddress' ? { 'webAddress.name': 'That name is taken.' } : {} }) });
    const first = renderSetup('web-address');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'taken-name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.change(await screen.findByLabelText('Event name'), { target: { value: 'Saved event edit' } });
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    expect(screen.getByText('Saved.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next: Your web address' }));
    expect(await screen.findByLabelText('Name')).toHaveValue('taken-name');
    expect(screen.getByRole('button', { name: 'Use kept answer' })).toBeInTheDocument();
    expect(readKeptAnswer(scope, 'webAddress').answers.name).toBe('taken-name');
    await act(async () => first.unmount());
    serveApi();
    renderSetup('web-address');
    expect(await screen.findByRole('button', { name: 'Use kept answer' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('nclocal');
    fireEvent.click(screen.getByRole('button', { name: 'Use kept answer' }));
    expect(screen.getByLabelText('Name')).toHaveValue('taken-name');
  });

  it('shows one step per page with a step list, its progress and the current step', async () => {
    serveApi({
      getApplication: { application: application({ progress: { organization: true, event: true, team: true } }) },
    });
    renderSetup('event');
    expect(await screen.findByRole('heading', { level: 1, name: 'Your event' })).toBeInTheDocument();
    expect(screen.getByText('Step 3 of 9')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Setup steps' });
    expect(within(nav).getByText('3 of 9 steps done')).toBeInTheDocument();
    const links = within(nav).getAllByRole('link');
    expect(links.map((l) => l.textContent.replace(/^[✓\d]+/, ''))).toEqual([
      'What will you run?To do', 'Your organizationDone', 'Your eventDone', 'Your web addressTo do', 'Your teamDone', 'TicketsTo do', 'EmailTo do', 'ReviewTo do', 'AgreementTo do',
    ]);
    expect(links[2]).toHaveAttribute('aria-current', 'step');
    expect(links[1]).toHaveAccessibleName('Your organization Done');
    expect(within(links[1]).getByText('Done')).not.toHaveClass('visually-hidden');
    expect(links[3]).toHaveAttribute('href', '/organizations/o1/applications/a1/web-address');
    expect(callApi).toHaveBeenCalledWith('getApplication', { orgId: 'o1', appId: 'a1' });
  });

  it('shows the optional team step as To do until there are two Owners without locking setup', async () => {
    serveApi({ getApplication: { application: application({ ownersNeeded: 1 }) } });
    renderSetup('review');
    await screen.findByRole('heading', { level: 1, name: 'Review' });
    const nav = screen.getByRole('navigation', { name: 'Setup steps' });
    const team = within(nav).getByRole('link', { name: 'Your team To do' });
    expect(within(team).getByText('To do')).not.toHaveClass('visually-hidden');
    expect(within(nav).getByText('7 of 9 steps done')).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Agreement To do' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next: Agreement' })).toBeInTheDocument();
    fireEvent.click(team);
    expect(await screen.findByRole('heading', { level: 1, name: 'Your team' })).toBeInTheDocument();
  });

  it.each([
    [{ errors: { 'event.name': 'Enter the event name.' } }, 'Finish the answers that need attention first.'],
    [{ signups: { open: false } }, 'This site is not taking sign-ups right now. Try again later.'],
  ])('explains a locked Agreement in visible words', async (overrides, reason) => {
    serveApi({ getApplication: { application: application(overrides) } });
    renderSetup('organization');
    await screen.findByRole('heading', { level: 1, name: 'Your organization' });
    const nav = screen.getByRole('navigation', { name: 'Setup steps' });
    const row = within(nav).getByText('Agreement').closest('li');
    expect(within(row).getByText('Not started')).not.toHaveClass('visually-hidden');
    expect(within(row).getByText(reason)).toBeInTheDocument();
    expect(within(row).queryByRole('link')).not.toBeInTheDocument();
  });

  it('folds the single step list behind the step line on a narrow screen', async () => {
    setupViewport(false);
    renderSetup('event');
    await screen.findByRole('heading', { level: 1, name: 'Your event' });
    const nav = screen.getByRole('navigation', { name: 'Setup steps' });
    const toggle = within(nav).getByRole('button', { name: 'Step 3 of 9: Show all steps' });
    expect(screen.getAllByText(/Step 3 of 9/)).toHaveLength(1);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(within(nav).queryByRole('list')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const links = within(nav).getAllByRole('link');
    expect(links).toHaveLength(9);
    expect(links[2]).toHaveAttribute('aria-current', 'step');
    links[4].focus();
    fireEvent.keyDown(links[4], { key: 'Escape' });
    expect(within(nav).queryByRole('list')).not.toBeInTheDocument();
    expect(toggle).toHaveFocus();
  });

  it('keeps the current step and draft when the layout changes across the breakpoint', async () => {
    const resize = setupViewport(false);
    renderSetup('organization');
    const name = await screen.findByLabelText('Organization name');
    fireEvent.change(name, { target: { value: 'Edited organization' } });
    act(() => resize(true));
    expect(screen.queryByRole('button', { name: /Show all steps/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole('navigation', { name: 'Setup steps' })).toHaveLength(1);
    expect(screen.getByRole('link', { name: /Your organization/ })).toHaveAttribute('aria-current', 'step');
    expect(name).toHaveValue('Edited organization');
    act(() => resize(false));
    expect(screen.getByRole('button', { name: 'Step 2 of 9: Show all steps' })).toHaveAttribute('aria-expanded', 'false');
    expect(name).toHaveValue('Edited organization');
  });

  it('saves a draft through a folded step link and closes the list on the next step', async () => {
    setupViewport(false);
    renderSetup('organization');
    const name = await screen.findByLabelText('Organization name');
    fireEvent.change(name, { target: { value: 'Edited organization' } });
    fireEvent.click(screen.getByRole('button', { name: 'Step 2 of 9: Show all steps' }));
    fireEvent.click(screen.getByRole('link', { name: /Your event/ }));
    await screen.findByRole('heading', { level: 1, name: 'Your event' });
    expect(callsTo('saveApplicationStep')[0].answers.name).toBe('Edited organization');
    expect(screen.getByRole('button', { name: 'Step 3 of 9: Show all steps' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('a change to small events swaps the steps and the errors at once', async () => {
    serveApi({
      getApplication: { application: application({ answers: { ...emptyAnswers(), site: { kind: 'conference' } }, errors: { 'event.name': 'Enter the event name.', 'tickets.choice': 'Choose how you sell tickets.' } }) },
      saveApplicationStep: (body) => ({ step: body.step, saved: true, errors: { 'organizer.summary': 'Say in one sentence what your organization does.' } }),
    });
    renderSetup('site');
    fireEvent.click(await screen.findByRole('radio', { name: /^Small events/ }));
    const nav = screen.getByRole('navigation', { name: 'Setup steps' });
    expect(within(nav).queryByRole('link', { name: /Your event|Tickets/ })).not.toBeInTheDocument();
    fireEvent.click(within(nav).getByRole('link', { name: /Review/ }));
    const problems = await screen.findByRole('region', { name: 'Answers that need attention' });
    expect(within(problems).getAllByRole('link').map((link) => link.textContent)).toEqual(['Say in one sentence what your organization does.']);
  });

  it('a change of site kind opens the agreement when that kind takes sign-ups', async () => {
    serveApi({
      getApplication: { application: application({ answers: { ...application().answers, site: smallEventsAnswers().site }, signups: { open: false } }) },
      saveApplicationStep: (body) => ({ step: body.step, saved: true, errors: {}, signups: { open: body.answers.kind === 'conference' } }),
    });
    renderSetup('site');
    fireEvent.click(await screen.findByRole('radio', { name: /^A conference/ }));
    const nav = screen.getByRole('navigation', { name: 'Setup steps' });
    fireEvent.click(within(nav).getByRole('link', { name: /Review/ }));
    expect(await within(nav).findByRole('link', { name: /Agreement/ })).toBeInTheDocument();
  });

  it('Next and Back move between steps at their own addresses', async () => {
    renderSetup('site');
    await screen.findByRole('heading', { level: 1, name: 'What will you run?' });
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your organization' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'What will you run?' })).toBeInTheDocument();
  });

  it.each([{ failsOnce: false, outcome: 'succeeds' }, { failsOnce: true, outcome: 'fails' }])('keeps both edits after browser Back when the first save $outcome', async ({ failsOnce }) => {
    const scope = { userId: 'ana', orgId: 'o1', appId: 'a1' };
    let failEvent = failsOnce;
    serveApi({ saveApplicationStep: (body) => {
      if (body.step === 'event' && failEvent) {
        failEvent = false;
        throw new Error('Offline');
      }
      return { step: body.step, saved: true, errors: {} };
    } });
    function HistoryBack() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate(-1)}>Browser Back</button>;
    }
    renderPage(<><HistoryBack /><Setup /></>, {
      path: '/organizations/o1/applications/a1/organization', route: '/organizations/:orgId/applications/:appId/:step',
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Next: Your event' }));
    const eventName = await screen.findByLabelText('Event name');

    vi.useFakeTimers();
    try {
      fireEvent.change(eventName, { target: { value: 'Edited event' } });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Browser Back' })));
      expect(callsTo('saveApplicationStep')).toHaveLength(0);

      fireEvent.change(screen.getByLabelText('Organization name'), { target: { value: 'Edited organization' } });
      act(() => window.dispatchEvent(new Event('pagehide')));
      expect(readKeptAnswer(scope, 'event')?.answers.name).toBe('Edited event');
      expect(readKeptAnswer(scope, 'organization')?.answers.name).toBe('Edited organization');
      await act(async () => {});

      const saves = () => callsTo('saveApplicationStep').map(({ step, answers }) => [step, answers.name]);
      expect(saves()).toEqual([
        ['event', 'Edited event'], ['organization', 'Edited organization'],
      ]);
      if (failsOnce) {
        expect(screen.getByText('Not saved. Offline')).toBeInTheDocument();
        expect(readKeptAnswer(scope, 'event')?.answers.name).toBe('Edited event');
        const warning = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(warning);
        expect(warning.defaultPrevented).toBe(true);
        await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save again' })));
        expect(saves()).toEqual([
          ['event', 'Edited event'], ['organization', 'Edited organization'], ['event', 'Edited event'],
        ]);
      }
      expect(screen.getByText('Saved.')).toBeInTheDocument();
      expect(readKeptAnswer(scope, 'event')).toBeNull();
      expect(readKeptAnswer(scope, 'organization')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('saves a pending answer to its original request after opening another request', async () => {
    const first = application();
    const second = application({ id: 'a2', answers: {
      ...first.answers, organization: { ...first.answers.organization, name: 'Another organization' },
    } });
    serveApi({ getApplication: ({ appId }) => ({ application: appId === 'a1' ? first : second }) });
    function OpenAnotherRequest() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate('/organizations/o1/applications/a2/organization')}>Open another request</button>;
    }
    renderPage(<><OpenAnotherRequest /><Setup /></>, {
      path: '/organizations/o1/applications/a1/organization', route: '/organizations/:orgId/applications/:appId/:step',
    });
    const organizationName = await screen.findByLabelText('Organization name');

    vi.useFakeTimers();
    try {
      fireEvent.change(organizationName, { target: { value: 'First request edit' } });
      await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Open another request' })));
      expect(screen.getByLabelText('Organization name')).toHaveValue('Another organization');
      expect(callsTo('saveApplicationStep')).toMatchObject([
        { orgId: 'o1', appId: 'a1', step: 'organization', answers: { name: 'First request edit' } },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['your organization', 'your event', 'your web address', 'your team', 'tickets', 'email'])('returns from editing %s without saving when nothing changed', async (title) => {
    renderSetup('review');
    fireEvent.click(await screen.findByRole('link', { name: `Edit ${title}` }));
    const back = await screen.findByRole('button', { name: 'Back to Review' });
    expect(screen.queryByRole('button', { name: /^Next:/ })).not.toBeInTheDocument();
    fireEvent.click(back);
    expect(await screen.findByRole('heading', { level: 1, name: 'Review' })).toBeInTheDocument();
    expect(callsTo('saveApplicationStep')).toHaveLength(0);
  });

  it('waits for the changed answer to save, then returns to Review with its remaining problems', async () => {
    let finish;
    serveApi({ saveApplicationStep: (body) => new Promise((resolve) => {
      finish = () => resolve({ step: body.step, saved: true, errors: { 'organization.website': 'Use a complete website address.' } });
    }) });
    renderSetup('review');
    fireEvent.click(await screen.findByRole('link', { name: 'Edit your organization' }));
    fireEvent.change(await screen.findByLabelText('Website (optional)'), { target: { value: 'nclocal.org' } });
    const back = screen.getByRole('button', { name: 'Back to Review' });
    fireEvent.click(back);
    await waitFor(() => expect(callsTo('saveApplicationStep')).toHaveLength(1));
    expect(back).toBeDisabled();
    expect(screen.getByRole('heading', { level: 1, name: 'Your organization' })).toBeInTheDocument();
    finish();
    await screen.findByRole('heading', { level: 1, name: 'Review' });
    expect(screen.getByText('nclocal.org')).toBeInTheDocument();
    expect(callsTo('saveApplicationStep')[0].answers.website).toBe('nclocal.org');
    const problems = screen.getByRole('region', { name: 'Answers that need attention' });
    expect(problems).toHaveTextContent('Use a complete website address.');
    expect(problems).toHaveTextContent('Your organization: Use a complete website address.');
    fireEvent.click(within(problems).getByRole('link', { name: 'Use a complete website address.' }));
    const website = await screen.findByLabelText('Website (optional)');
    await waitFor(() => expect(website).toHaveFocus());
    const stepProblems = screen.getByRole('region', { name: 'Answers that need attention' });
    expect(within(stepProblems).getByRole('link', { name: 'Use a complete website address.' }))
      .toHaveAttribute('href', '/organizations/o1/applications/a1/organization?check=1&from=review#f-organization-website');
    expect(screen.getByRole('button', { name: 'Back to Review' })).toBeInTheDocument();
  });

  it.each([['Next', /^Next:/, 'button'], ['Close setup', 'Close setup', 'link']])('leaves a field tapped during the save after %s focused and enabled, and stays on the step', async (_, name, role) => {
    let finish;
    const answers = { ...emptyAnswers(), organization: { name: 'NC Local', website: '', address: '' } };
    serveApi({
      getApplication: { application: application({ answers }) },
      saveApplicationStep: (body) => new Promise((resolve) => {
        finish = () => resolve({ step: body.step, saved: true, errors: { 'event.name': 'Enter the event name.' } });
      }),
    });
    renderSetup('event');
    fireEvent.change(await screen.findByLabelText('Short name'), { target: { value: 'Awards' } });
    fireEvent.click(screen.getByRole(role, { name }));
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    const address = screen.getByLabelText('Venue address');
    const date = screen.getByLabelText('Date');
    expect(address).toBeEnabled();
    act(() => address.focus());
    await act(async () => finish());
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.getByLabelText('Venue address')).toBe(address);
    expect(address).toHaveFocus();
    expect(date).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Next:/ })).toBeEnabled();
  });

  it('goes to the next field with the Next key of a touch keyboard, and sends the step from the last field', async () => {
    vi.stubGlobal('matchMedia', (media) => ({ media, matches: media === '(pointer: coarse)', addEventListener() {}, removeEventListener() {} }));
    renderSetup('email');
    const sender = await screen.findByLabelText('Sender name');
    const reply = screen.getByLabelText('Reply address');
    sender.focus();
    // fireEvent returns false when the key's own action, sending the form, is stopped.
    expect(fireEvent.keyDown(sender, { key: 'Enter' })).toBe(false);
    expect(reply).toHaveFocus();
    expect(fireEvent.keyDown(reply, { key: 'Enter' })).toBe(true);
  });

  it('keeps Enter as the send key of a desktop keyboard', async () => {
    renderSetup('email');
    expect(fireEvent.keyDown(await screen.findByLabelText('Sender name'), { key: 'Enter' })).toBe(true);
  });

  it('turns keyboard help off only for a web address, an email address and the site name', async () => {
    const withHelp = (el) => el.autocomplete !== 'off' && el.getAttribute('spellcheck') !== 'false' && el.getAttribute('autocapitalize') !== 'none';
    const without = [];
    for (const [step, answers] of [['organization'], ['event'], ['organizer', smallEventsAnswers()], ['web-address'], ['email']]) {
      serveApi(answers ? { getApplication: { application: application({ answers }) } } : {});
      const { container, unmount } = renderSetup(step);
      await waitFor(() => expect(container.querySelector('.step-body .field')).not.toBeNull());
      without.push(...[...container.querySelectorAll('.step-body .field :is(input, textarea)')].filter((el) => !withHelp(el)).map((el) => el.name));
      unmount();
    }
    expect(without).toEqual(['organization.website', 'organizer.contactEmail', 'webAddress.name', 'email.replyTo']);
  });

  it.each(['transport failure', 'refused answer'])('stays on a Review edit after a %s, then returns after a successful save', async (outcome) => {
    let fail = true;
    const SHORT = 'Use 3 to 27 lowercase letters, numbers and hyphens.';
    serveApi({ saveApplicationStep: (body) => {
      if (fail && outcome === 'transport failure') throw new Error('We could not reach the server. Try again.');
      return { step: body.step, saved: !fail, errors: fail ? { 'webAddress.name': SHORT } : {} };
    } });
    renderSetup('web-address', { query: '?from=review' });
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: outcome === 'refused answer' ? 'ab' : 'nclocal2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Review' }));
    expect(await screen.findByText(/Not saved\./)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Your web address' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Next:/ })).not.toBeInTheDocument();
    if (outcome === 'refused answer') {
      await waitFor(() => expect(screen.getByLabelText('Name')).toHaveAccessibleDescription(new RegExp(SHORT.replaceAll('.', '\\.'))));
      expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
      expect(screen.getByRole('region', { name: 'Answers that need attention' })).toHaveTextContent(SHORT);
      expect(screen.getByRole('button', { name: 'Back to Review' })).toBeInTheDocument();
    }
    fail = false;
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'nclocal3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Review' }));
    await screen.findByRole('heading', { level: 1, name: 'Review' });
    expect(screen.getByText('nclocal3.eventrunner.org')).toBeInTheDocument();
    expect(callsTo('saveApplicationStep')).toHaveLength(2);
  });

  it('Back, the step list and Close move without checking field errors', async () => {
    serveApi({ getApplication: { application: application({ errors: {
      'organization.address': 'Enter the mailing address.', 'event.name': 'Enter the event name.', 'email.replyTo': 'Enter a reply address.',
    } }) } });
    renderSetup('event', { query: '?check=1' });
    await screen.findByRole('heading', { level: 1, name: 'Your event' });
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    await screen.findByRole('heading', { level: 1, name: 'Your organization' });
    fireEvent.click(screen.getByRole('link', { name: /Email/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Email' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Close setup' }));
    expect(await screen.findByText('Status page')).toBeInTheDocument();
    expect(callsTo('saveApplicationStep')).toHaveLength(0);
  });

  it('saves as the reader types, after a pause, and says Saved quietly', async () => {
    serveApi({ getApplication: { application: application({ answers: emptyAnswers() }) } });
    renderSetup('organization');
    const field = await screen.findByLabelText('Mailing address');
    fireEvent.change(field, { target: { value: '1 Main' } });
    fireEvent.change(field, { target: { value: '1 Main Street, Raleigh' } });
    expect(screen.getByText('Saving.')).toBeInTheDocument();
    await waitFor(() => expect(callsTo('saveApplicationStep')).toHaveLength(1), { timeout: 2000 });
    expect(callsTo('saveApplicationStep')[0]).toEqual({
      orgId: 'o1',
      appId: 'a1',
      step: 'organization',
      answers: { name: 'NC Local', website: '', address: '1 Main Street, Raleigh' },
    });
    expect(await screen.findByText('Saved.')).toHaveAttribute('role', 'status');
  });

  it.each(['valid', 'invalid'])('Next checks the %s result of a waiting save', async (outcome) => {
    const message = 'Use a complete website address.';
    serveApi({
      getApplication: { application: application({ answers: emptyAnswers() }) },
      saveApplicationStep: (body) => ({ step: body.step, saved: true, answers: body.answers,
        errors: outcome === 'invalid' ? { 'organization.website': message } : {} }),
    });
    renderSetup('organization');
    fireEvent.change(await screen.findByLabelText('Website (optional)'), { target: { value: 'nclocal.org' } });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    if (outcome === 'valid') await screen.findByRole('heading', { level: 1, name: 'Your event' });
    else {
      const problems = await screen.findByRole('region', { name: 'Answers that need attention' });
      expect(within(problems).getByRole('listitem')).toHaveTextContent(message);
      expect(screen.getByRole('heading', { level: 1, name: 'Your organization' })).toBeInTheDocument();
      await waitFor(() => expect(screen.getByLabelText('Website (optional)')).toHaveFocus());
    }
    expect(callsTo('saveApplicationStep')[0].answers.website).toBe('nclocal.org');
  });

  it('closing setup saves waiting changes before opening the status page', async () => {
    serveApi({ getApplication: { application: application({ answers: emptyAnswers() }) } });
    renderSetup('organization');
    fireEvent.change(await screen.findByLabelText('Website (optional)'), { target: { value: 'nclocal.org' } });
    fireEvent.click(screen.getByRole('link', { name: 'Close setup' }));
    await screen.findByText('Status page');
    expect(callsTo('saveApplicationStep')[0].answers.website).toBe('nclocal.org');
  });

  it('waits for Next to show errors and keeps them until a save confirms validity', async () => {
    serveApi({
      getApplication: { application: application({ answers: emptyAnswers(), errors: { 'organization.address': 'Enter the mailing address.' } }) },
      saveApplicationStep: (body) => ({
        step: body.step, saved: true, answers: body.answers,
        errors: body.answers.address === '1 Main Street, Raleigh' ? {} : { 'organization.address': 'Use at least 10 characters.' },
      }),
    });
    renderSetup('organization');
    const field = await screen.findByLabelText('Mailing address');
    expect(screen.queryByText('Enter the mailing address.')).not.toBeInTheDocument();
    fireEvent.blur(field);
    expect(screen.queryByText('Enter the mailing address.')).not.toBeInTheDocument();
    fireEvent.change(field, { target: { value: '1 Main' } });
    expect(screen.queryByText('Enter the mailing address.')).not.toBeInTheDocument();
    await waitFor(() => expect(callsTo('saveApplicationStep')).toHaveLength(1), { timeout: 2000 });
    await screen.findByText('Saved.');
    expect(screen.queryByText('Use at least 10 characters.')).not.toBeInTheDocument();
    expect(field).not.toHaveAttribute('aria-invalid');
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    const problems = await screen.findByRole('region', { name: 'Answers that need attention' });
    expect(within(problems).getByRole('listitem')).toHaveTextContent('Use at least 10 characters.');
    const link = within(problems).getByRole('link', { name: 'Use at least 10 characters.' });
    expect(link).toHaveAttribute('href', '/organizations/o1/applications/a1/organization?check=1#f-organization-address');
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('Saved. Some answers still need attention.')).toHaveAttribute('role', 'status');
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
    link.focus();
    fireEvent.click(link);
    expect(field).toHaveFocus();
    expect(field.getAttribute('aria-describedby')).toContain('f-organization-address-error');
    fireEvent.change(field, { target: { value: '1 Main Street, Raleigh' } });
    expect(field).toHaveAccessibleDescription(/Use at least 10 characters/);
    await waitFor(() => expect(field).not.toHaveAttribute('aria-invalid'), { timeout: 2000 });
    expect(screen.queryByRole('region', { name: 'Answers that need attention' })).not.toBeInTheDocument();
    expect(callsTo('saveApplicationStep')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    await screen.findByRole('heading', { level: 1, name: 'Your event' });
    expect(callsTo('saveApplicationStep')).toHaveLength(2);
  });

  it('with ?check=1 shows every error and focuses the first field with one', async () => {
    serveApi({
      getApplication: {
        application: application({
          answers: emptyAnswers(),
          errors: { 'organization.address': 'Enter the mailing address.', 'event.name': 'Enter the event name.' },
        }),
      },
    });
    renderSetup('organization', { query: '?check=1' });
    const field = await screen.findByLabelText('Mailing address');
    expect(field).toHaveAccessibleDescription(/Enter the mailing address/);
    expect(screen.queryByText('Enter the event name.')).not.toBeInTheDocument();
    await waitFor(() => expect(field).toHaveFocus());
  });

  it('Next focuses a group error when no individual field has an error', async () => {
    const answers = emptyAnswers();
    answers.event.days = Array.from({ length: 15 }, (_, i) => ({
      date: `2027-05-${String(i + 1).padStart(2, '0')}`, startTime: '09:00', endTime: '17:00',
    }));
    serveApi({ getApplication: { application: application({ answers, errors: { 'event.days': 'Add 14 days or fewer.' } }) } });
    renderSetup('event');
    await screen.findByRole('heading', { level: 1, name: 'Your event' });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    await waitFor(() => expect(screen.getByText('Add 14 days or fewer.', { selector: '.field-error' })).toHaveFocus());
    expect(callsTo('saveApplicationStep')).toHaveLength(0);
  });

  it('with ?check=1 the focus stays where the reader types after the first focus', async () => {
    serveApi({
      getApplication: {
        application: application({
          answers: emptyAnswers(),
          errors: { 'organization.name': 'Enter the name.', 'organization.address': 'Enter the mailing address.' },
        }),
      },
      saveApplicationStep: (body) => ({
        step: body.step, saved: true, answers: body.answers, errors: { 'organization.name': 'Enter the name.', 'organization.address': 'Use at least 10 characters.' },
      }),
    });
    renderSetup('organization', { query: '?check=1' });
    const name = await screen.findByLabelText('Organization name');
    await waitFor(() => expect(name).toHaveFocus());
    const address = screen.getByLabelText('Mailing address');
    address.focus();
    fireEvent.change(address, { target: { value: '1 Main' } });
    expect(address).toHaveFocus();
    await waitFor(() => expect(callsTo('saveApplicationStep')).toHaveLength(1), { timeout: 2000 });
    await screen.findByText('Saved. Some answers still need attention.');
    expect(address).toHaveFocus();
  });

  it('sends a request the reader cannot change to its status page', async () => {
    serveApi({ getApplication: { application: application({ status: 'approved', canEdit: false }) } });
    renderSetup('event');
    expect(await screen.findByText('Status page')).toBeInTheDocument();
  });

  it('sends an unknown step to the first step', async () => {
    renderSetup('nowhere');
    expect(await screen.findByRole('heading', { level: 1, name: 'What will you run?' })).toBeInTheDocument();
  });

  it('updates load errors and recovers when setup can be reloaded', async () => {
    let failure = 'We could not load setup. Try again.';
    serveApi({ getApplication: () => {
      if (failure) throw new Error(failure);
      return { application: application() };
    } });
    renderSetup('event');
    expect(await screen.findByRole('alert')).toHaveTextContent(failure);
    failure = 'The event is still unavailable. Try again later.';
    fireEvent.click(screen.getByRole('button', { name: 'Reload setup' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(failure));
    failure = '';
    fireEvent.click(screen.getByRole('button', { name: 'Reload setup' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your event' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says when a save fails', async () => {
    serveApi({
      getApplication: { application: application({ answers: emptyAnswers() }) },
      saveApplicationStep: () => { throw new Error('Your site is being built, so you cannot change this now.'); },
    });
    renderSetup('organization');
    fireEvent.change(await screen.findByLabelText('Website (optional)'), { target: { value: 'x.org' } });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    expect(await screen.findByText(/Not saved. Your site is being built/)).toBeInTheDocument();
  });

  it.each([0, 408, 429, 503])('offers Save again for status %s and keeps focus on the result through the retry', async (status) => {
    let finish;
    let calls = 0;
    serveApi({ saveApplicationStep: (body) => {
      if (++calls === 1) throw Object.assign(new Error('Try again.'), { status, code: status ? 'unavailable' : 'network' });
      return new Promise((resolve) => { finish = () => resolve({ step: body.step, saved: true, errors: {} }); });
    } });
    renderSetup('organization');
    fireEvent.change(await screen.findByLabelText('Organization name'), { target: { value: 'Retry this answer' } });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    const retry = await screen.findByRole('button', { name: 'Save again' });
    retry.focus();
    fireEvent.click(retry);
    await waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(screen.getByRole('group', { name: 'Save status' })).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
    await act(async () => finish());
    await screen.findByText('Saved.');
    expect(screen.queryByRole('button', { name: 'Save again' })).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Save status' })).toHaveFocus();
    expect(callsTo('saveApplicationStep').map((body) => body.answers.name)).toEqual(['Retry this answer', 'Retry this answer']);
  });

  it('keeps a 409 refusal visible without a retry or sign-in action', async () => {
    serveApi({ saveApplicationStep: () => { throw Object.assign(new Error('This request is locked.'), { status: 409, code: 'locked' }); } });
    renderSetup('organization');
    fireEvent.change(await screen.findByLabelText('Organization name'), { target: { value: 'Refused edit' } });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    expect(await screen.findByText('Not saved. This request is locked.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save again' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in again' })).not.toBeInTheDocument();
  });

  it('keeps the typed answer and session when storage cannot retain a recovery copy', async () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage blocked'); });
    try {
      serveApi({ saveApplicationStep: () => { throw Object.assign(new Error('Sign in to continue.'), { status: 401, code: 'unauthorized' }); } });
      const { auth } = renderSetup('organization');
      fireEvent.change(await screen.findByLabelText('Organization name'), { target: { value: 'Keep in the form' } });
      fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
      fireEvent.click(await screen.findByRole('button', { name: 'Sign in again' }));
      await screen.findByText('Your browser could not keep this answer. Copy it somewhere safe before leaving setup to sign in again.');
      expect(auth.signOut).not.toHaveBeenCalled();
      expect(screen.getByLabelText('Organization name')).toHaveValue('Keep in the form');
    } finally {
      blocked.mockRestore();
    }
  });

  it('holds the request while the server kept an older web address, until a name saves', async () => {
    const TAKEN = 'Another event already uses this name. Choose another name.';
    serveApi({
      checkWebAddress: (body) => ({ name: body.name, address: `${body.name}.eventrunner.org`, available: body.name !== 'taken' }),
      saveApplicationStep: (body) => (body.answers.name === 'taken'
        ? { step: body.step, saved: false, answers: body.answers, errors: { 'webAddress.name': TAKEN } }
        : { step: body.step, saved: true, answers: body.answers, errors: {} }),
    });
    renderSetup('web-address');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'taken' } });
    fireEvent.click(screen.getByRole('link', { name: /Review/ }));
    await screen.findByRole('heading', { level: 1, name: 'Review' });
    const held = screen.getByText(/is not saved/);
    const next = screen.getByRole('button', { name: 'Next: Agreement' });
    expect(next).toBeEnabled();
    fireEvent.click(next);
    await waitFor(() => expect(document.getElementById('review-not-saved')).toHaveFocus());
    expect(screen.getByRole('heading', { name: 'Review' })).toBeInTheDocument();
    expect(callsTo('getAgreement')).toHaveLength(0);
    expect(held).toHaveTextContent('Your web address is not saved. Fix it before you continue.');
    expect(within(screen.getByRole('navigation', { name: 'Setup steps' })).getByText('Save the answers that have not been saved first.')).toBeInTheDocument();
    expect(within(held).getByRole('link', { name: 'Your web address' }))
      .toHaveAttribute('href', '/organizations/o1/applications/a1/web-address?check=1&from=review');
    fireEvent.click(within(held).getByRole('link', { name: 'Your web address' }));
    await screen.findByLabelText('Name');
    fireEvent.click(screen.getByRole('button', { name: 'Back to Review' }));
    await waitFor(() => expect(screen.getByLabelText('Name')).toHaveFocus());
    expect(screen.getByRole('heading', { level: 1, name: 'Your web address' })).toBeInTheDocument();
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'nclocal2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Back to Review' }));
    await screen.findByRole('heading', { level: 1, name: 'Review' });
    expect(screen.getByRole('button', { name: /^Next:/ })).toBeInTheDocument();
    expect(screen.queryByText(/is not saved/)).not.toBeInTheDocument();
  });

  it('Next stays on the web address step when the server refuses the name', async () => {
    const SHORT = 'Use 3 to 27 lowercase letters, numbers and hyphens.';
    serveApi({
      checkWebAddress: (body) => ({ name: body.name, address: `${body.name}.eventrunner.org`, available: false, message: SHORT }),
      saveApplicationStep: (body) => ({ step: body.step, saved: false, answers: body.answers, errors: { 'webAddress.name': SHORT } }),
    });
    renderSetup('web-address');
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    expect(await screen.findByText('Not saved. Check the answer.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Your web address' })).toBeInTheDocument();
  });

  it('stays on the step when a save fails, and Next tries the same answers again', async () => {
    let calls = 0;
    serveApi({
      getApplication: { application: application({ answers: emptyAnswers() }) },
      saveApplicationStep: (body) => {
        calls += 1;
        if (calls === 1) throw new Error('We could not reach the server. Try again.');
        return { step: body.step, saved: true, answers: body.answers, errors: {} };
      },
    });
    renderSetup('organization');
    fireEvent.change(await screen.findByLabelText('Website (optional)'), { target: { value: 'x.org' } });
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    expect(await screen.findByText(/Not saved. We could not reach the server/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Your organization' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Next:/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your event' })).toBeInTheDocument();
    expect(callsTo('saveApplicationStep').map((b) => b.answers.website)).toEqual(['x.org', 'x.org']);
  });

  describe('the agreement', () => {
    const NAV = { name: 'Setup steps' };

    it('Next on Review opens the agreement', async () => {
      serveApi({ getAgreement: { agreement: { version: 1, title: 'Test agreement', body: 'Test text.' }, accepted: null } });
      renderSetup('review');
      fireEvent.click(await screen.findByRole('button', { name: /^Next:/ }));
      expect(await screen.findByRole('heading', { level: 1, name: 'Agreement' })).toBeInTheDocument();
      expect(screen.getByText('Step 9 of 9')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Back' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Next:/ })).not.toBeInTheDocument();
    });

    it('with an answer that needs attention, the agreement stays closed and its address goes to Review', async () => {
      serveApi({ getApplication: { application: application({ errors: { 'event.name': 'Enter the event name.' } }) } });
      renderSetup('agreement');
      expect(await screen.findByRole('heading', { level: 1, name: 'Review' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Next:/ })).not.toBeInTheDocument();
      expect(within(screen.getByRole('navigation', NAV)).queryByRole('link', { name: /Agreement/ })).not.toBeInTheDocument();
    });

    it('when sign-ups are closed, the request stays at Review and the page says why', async () => {
      serveApi({ getApplication: { application: application({ signups: { open: false } }) } });
      renderSetup('agreement');
      expect(await screen.findByRole('heading', { level: 1, name: 'Review' })).toBeInTheDocument();
      expect(screen.getByText('This site is not taking sign-ups right now. We saved your answers. Try again later.')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Next:/ })).not.toBeInTheDocument();
    });

    it('after acceptance every step goes to the status page, for a member too', async () => {
      serveApi({ getApplication: { application: application({ status: 'approved', canEdit: false, canAccept: false, canWithdraw: false }) } });
      renderSetup('agreement');
      expect(await screen.findByText('Status page')).toBeInTheDocument();
    });

    it('an operator who is not on the team goes to the status page', async () => {
      serveApi({ getApplication: { application: application({ myRole: null, canEdit: false, canAccept: false, operator: true }) } });
      renderSetup('agreement');
      expect(await screen.findByText('Status page')).toBeInTheDocument();
    });
  });
});
