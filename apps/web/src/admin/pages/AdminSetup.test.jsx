// "Set up your event" (ADR 0007): every step's state is the state
// webMcpCheckEventReadiness answered, and the only write is the operator's
// legal sign-off through updateEventConfig.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

vi.mock('../../lib/configSource.js', () => ({ subscribeConfigDoc: () => () => {} }));
vi.mock('../../lib/contentSource.js', () => ({
  streamAnswers: () => false,
  subscribeContentCollection: () => () => {},
  subscribeSpeakersPublic: () => () => {},
}));
vi.mock('../../lib/profileSource.js', () => ({ subscribeOwnProfile: () => () => {} }));
// The admin collections each test serves, by name (#2007); empty by default.
const adminDocs = vi.hoisted(() => ({}));
vi.mock('../adminSource.js', () => ({
  subscribeAdminCollection: (name, onNext) => {
    onNext(adminDocs[name] ?? []);
    return () => {};
  },
}));
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: class {},
  onAuthStateChanged: (_auth, next) => {
    next({ uid: 'admin-1', email: 'admin@example.org', getIdToken: async () => 'id-token' });
    return () => {};
  },
  signInWithCustomToken: vi.fn(),
  signInWithPopup: vi.fn(),
  signOut: vi.fn(),
}));

// The tier probe: admin_logs answers for an operator and is refused for staff.
const tier = { value: 'operator' };
vi.mock('firebase/firestore', () => ({
  collection: vi.fn((_db, name) => ({ name })),
  doc: vi.fn(() => ({})),
  onSnapshot: vi.fn(() => () => {}),
  query: vi.fn((ref) => ref),
  limit: vi.fn(() => ({})),
  getDocs: vi.fn((ref) => (ref?.name === 'admin_logs' && tier.value === 'staff'
    ? Promise.reject(Object.assign(new Error('denied'), { code: 'permission-denied' }))
    : Promise.resolve({ docs: [], metadata: { fromCache: false } }))),
}));

import App from '../../App.jsx';
import { markTourDone } from '../tourState.js';
import { SETUP_STEPS, joinSetupSteps } from '../setupSteps.js';
import { primaryButtonClass, secondaryButtonClass } from '../components/formControls.jsx';

const ROW_IDS = ['legal', 'sender', 'seeded', 'branding', 'admins', 'ticketing', 'auth'];

/** The endpoint's answer, with the named rows met. */
function readiness(readyIds) {
  const items = ROW_IDS.map((name) => ({
    name,
    label: name,
    state: readyIds.includes(name) ? 'ready' : 'action-required',
  }));
  return { ready: items.every((item) => item.state === 'ready'), mailingAddressReady: true, checks: { items, total: items.length, truncated: 0 } };
}

function okResponse(body) {
  return { ok: true, status: 200, json: async () => body };
}
function errorResponse(status, code, message) {
  return { ok: false, status, json: async () => ({ error: { code, message } }) };
}

function endpoints() {
  return fetch.mock.calls.map(([url]) => String(url).split('/').pop());
}

async function renderSetup(path = '/admin/setup') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
  return screen.findByRole('heading', { level: 1, name: 'Set up your event' }, { timeout: 10_000 });
}

/** The open step: its heading and the region it names. */
async function openStep(title) {
  const heading = await screen.findByRole('heading', { level: 2, name: title });
  return heading.closest('section');
}

function stepList() {
  return screen.getByRole('list', { name: 'Setup steps' });
}

function hostingCheck(name) {
  return within(screen.getByRole('region', { name: 'Hosting status' })).getByRole('heading', { name }).closest('li');
}

/** Hosting status is read-only: no control of any kind, not even a help icon. */
function expectReadOnly(region) {
  expect(within(region).queryAllByRole('button')).toEqual([]);
  expect(within(region).queryAllByRole('link')).toEqual([]);
}

beforeEach(() => {
  markTourDone('admin-1');
  tier.value = 'operator';
  globalThis.fetch = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('joinSetupSteps', () => {
  it('has one step for every launch-readiness row', () => {
    expect(SETUP_STEPS.map((s) => s.id).sort()).toEqual([...ROW_IDS].sort());
  });

  it('keeps a row it does not know, under the server label', () => {
    const steps = joinSetupSteps([{ name: 'future-row', label: 'Future row', state: 'action-required' }]);
    expect(steps).toEqual([expect.objectContaining({ id: 'future-row', title: 'Future row', owner: 'host', ready: false })]);
  });
});

describe('the setup stepper', () => {
  it('opens the first client task that is not done, and lists client tasks with their state', async () => {
    fetch.mockResolvedValueOnce(okResponse(readiness(['admins', 'ticketing'])));
    await renderSetup();

    await screen.findByText('2 of 6 steps done');
    expect(endpoints()).toEqual(['webMcpCheckEventReadiness']);

    const step = await openStep('Upload your logos');
    expect(within(step).getByText('Step 2 of 6')).toBeInTheDocument();
    expect(within(step).getByText('To do')).toBeInTheDocument();
    expect(within(step).getByText('Who does this: You')).toBeInTheDocument();
    expect(within(step).getByRole('link', { name: 'Open Branding' })).toHaveAttribute('href', '/admin/branding');
    expect(within(step).getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/admin/setup/team');
    expect(within(step).getByRole('link', { name: 'Next: Replace the placeholder text' })).toHaveAttribute('href', '/admin/setup/text');

    // Only client-owned and shared tasks are numbered, in order, with state in words.
    const items = within(stepList()).getAllByRole('link');
    expect(items.map((link) => link.getAttribute('href'))).toEqual([
      '/admin/setup/team', '/admin/setup/logos', '/admin/setup/text',
      '/admin/setup/legal', '/admin/setup/email', '/admin/setup/tickets',
    ]);
    expect(items[0]).toHaveTextContent('Add a second operatorDone');
    expect(items[1]).toHaveTextContent('Upload your logosTo do');
    expect(items[1]).toHaveAttribute('aria-current', 'step');
    expect(items.filter((link) => link.hasAttribute('aria-current'))).toHaveLength(1);
    // On a narrow screen the list folds into one line above the step.
    expect(screen.getByText('Step 2 of 6: Show all steps')).toBeInTheDocument();
  });

  it('moves between steps by address, and puts the focus on the new step', async () => {
    fetch.mockResolvedValueOnce(okResponse(readiness([])));
    await renderSetup('/admin/setup/text');
    const step = await openStep('Replace the placeholder text');
    expect(within(step).getByText('Step 3 of 6')).toBeInTheDocument();

    fireEvent.click(within(step).getByRole('link', { name: 'Next: Approve the privacy policy and terms' }));
    const next = await openStep('Approve the privacy policy and terms');
    await waitFor(() => expect(document.activeElement).toBe(within(next).getByRole('heading', { level: 2 })));
    expect(within(next).getByRole('link', { name: 'Open the privacy policy' })).toHaveAttribute('href', '/admin/pages/privacy');
    // One check for the whole visit, not one per step.
    expect(endpoints()).toEqual(['webMcpCheckEventReadiness']);
  });

  it('has no Back on the first step and no Next on the last', async () => {
    fetch.mockResolvedValueOnce(okResponse(readiness([])));
    await renderSetup('/admin/setup/team');
    const first = await openStep('Add a second operator');
    expect(within(first).queryByRole('link', { name: 'Back' })).toBeNull();

    fireEvent.click(within(stepList()).getByRole('link', { name: /Connect ticket sales/ }));
    const last = await openStep('Connect ticket sales');
    expect(within(last).getByText('Step 6 of 6')).toBeInTheDocument();
    expect(within(last).queryByRole('link', { name: /^Next/ })).toBeNull();
    expect(within(last).getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/admin/setup/email');
  });

  it('sends an unknown step address to the first open step', async () => {
    fetch.mockResolvedValueOnce(okResponse(readiness(['admins'])));
    await renderSetup('/admin/setup/no-such-step');
    await openStep('Upload your logos');
  });

  it('redirects a hosting step address to client setup and keeps hosting status visible', async () => {
    fetch.mockResolvedValueOnce(okResponse(readiness(['admins'])));
    await renderSetup('/admin/setup/sign-in');
    await openStep('Upload your logos');
    const hosting = screen.getByRole('region', { name: 'Hosting status' });
    expect(within(hosting).getByRole('heading', { level: 3, name: 'Google sign-in' })).toBeInTheDocument();
    expect(within(hosting).getByText('Awaiting Event Runner setup')).toBeInTheDocument();
    expect(within(hosting).queryByRole('link')).toBeNull();
    expectReadOnly(hosting);
    expect(within(stepList()).queryByRole('link', { name: /Google sign-in/ })).toBeNull();
  });

  it('speaks of the event email in plain words', async () => {
    fetch.mockResolvedValueOnce(okResponse(readiness([])));
    await renderSetup('/admin/setup/email');
    const step = await openStep('Set up your event email');
    expect(within(step).getByText('Who does this: You and the Event Runner team')).toBeInTheDocument();
    expect(step.textContent).not.toMatch(/SPF|DKIM|DMARC|DNS/);
  });

  it.each(['operator', 'staff'])('shows %s a missing mailing-address advisory without blocking launch readiness', async (role) => {
    tier.value = role;
    fetch.mockResolvedValueOnce(okResponse({ ...readiness(ROW_IDS), mailingAddressReady: false }));
    await renderSetup();
    expect(await screen.findByText('Your setup tasks and launch checks are ready. Your site is ready to share.')).toBeInTheDocument();
    const hosting = screen.getByRole('region', { name: 'Hosting status' });
    const address = within(hosting).getByRole('heading', { name: 'Email mailing address' }).closest('li');
    expect(address).toHaveTextContent('Contact the Event Runner team to set it.');
    expect(address).toHaveTextContent('Announcements and reminders need your mailing address');
    expect(within(address).queryByRole('textbox')).toBeNull();
    expectReadOnly(address);
    expect(endpoints()).toEqual(['webMcpCheckEventReadiness']);
    expect(screen.getByText('6 of 6 steps done')).toBeInTheDocument();
  });

  it('lets an operator mark the legal review complete, and checks again', async () => {
    fetch
      .mockResolvedValueOnce(okResponse(readiness([])))
      .mockResolvedValueOnce(okResponse({ ok: true }))
      .mockResolvedValueOnce(okResponse(readiness(['legal'])));
    await renderSetup('/admin/setup/legal');
    const legal = await openStep('Approve the privacy policy and terms');

    // One filled action: Approve is the work here, so Next is secondary.
    expect(within(legal).getByRole('button', { name: 'Approve' }).className).toBe(primaryButtonClass);
    expect(within(legal).getByRole('link', { name: /^Next:/ }).className).toBe(secondaryButtonClass);

    // The box must be ticked first; the press without it saves nothing.
    fireEvent.click(within(legal).getByRole('button', { name: 'Approve' }));
    expect(within(legal).getByText('Tick the box to confirm the review first.')).toBeInTheDocument();
    expect(endpoints()).toEqual(['webMcpCheckEventReadiness']);

    fireEvent.click(within(legal).getByRole('checkbox'));
    fireEvent.click(within(legal).getByRole('button', { name: 'Approve' }));

    await screen.findByText('1 of 6 steps done');
    expect(endpoints()).toEqual(['webMcpCheckEventReadiness', 'updateEventConfig', 'webMcpCheckEventReadiness']);
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ event: {
      changes: { legal: { reviewRequired: false } },
      expected: { legal: { reviewRequired: true } },
    } });
    const done = await openStep('Approve the privacy policy and terms');
    expect(within(done).getByText('Done')).toBeInTheDocument();
    expect(within(done).queryByRole('checkbox')).toBeNull();
  });

  it('states a refused legal save in place and keeps the step open', async () => {
    fetch
      .mockResolvedValueOnce(okResponse(readiness([])))
      .mockResolvedValueOnce(errorResponse(403, 'forbidden', 'Operator access required.'));
    await renderSetup('/admin/setup/legal');
    const legal = await openStep('Approve the privacy policy and terms');
    fireEvent.click(within(legal).getByRole('checkbox'));
    fireEvent.click(within(legal).getByRole('button', { name: 'Approve' }));

    expect(await within(legal).findByRole('alert')).toHaveTextContent('The legal review could not be approved. Try again.');
    expect(within(legal).getByText('To do')).toBeInTheDocument();
  });

  it('gives staff no operator links and no legal sign-off', async () => {
    tier.value = 'staff';
    fetch.mockResolvedValueOnce(okResponse(readiness([])));
    await renderSetup('/admin/setup/team');
    const team = await openStep('Add a second operator');
    expect(within(team).queryByRole('link', { name: 'Open Access' })).toBeNull();
    expect(within(team).getByText('An operator completes this step.')).toBeInTheDocument();

    fireEvent.click(within(team).getByRole('link', { name: /^Next/ }));
    fireEvent.click(within(await openStep('Upload your logos')).getByRole('link', { name: /^Next/ }));
    fireEvent.click(within(await openStep('Replace the placeholder text')).getByRole('link', { name: /^Next/ }));
    const legal = await openStep('Approve the privacy policy and terms');
    expect(within(legal).queryByRole('checkbox')).toBeNull();
    expect(within(legal).getByRole('link', { name: 'Open the privacy policy' })).toBeInTheDocument();
    const hosting = screen.getByRole('region', { name: 'Hosting status' });
    expect(within(hosting).getByText('Awaiting Event Runner setup')).toBeInTheDocument();
    expect(within(hosting).queryByRole('link')).toBeNull();
    expectReadOnly(hosting);
    expect(endpoints()).toEqual(['webMcpCheckEventReadiness']);
  });

  // #2007: the step names each published block that still has placeholder
  // text, where it is, and what clears it.
  it('lists each published placeholder block with its page and section, linked to its editor', async () => {
    Object.assign(adminDocs, {
      cmsPages: [
        { id: 'home', title: 'Home', visible: true, sections: [{ id: 'hero', label: 'Opening' }, { id: 'faq', label: 'Questions' }] },
        { id: 'travel', title: 'Travel', visible: false, sections: [{ id: 'faq', label: 'Questions' }] },
      ],
      cmsPages_drafts: [],
      cmsContent: [
        // On no page: still counted, listed after the placed blocks.
        { id: 'stats__attendees', section: 'stats', field: 'attendees', blockType: 'stat', value: '0', label: 'attendees expected', takeaway: '[Replace] State it.', visible: true, seeded: true },
        { id: 'hero__subtitle', section: 'hero', field: 'subtitle', value: '[Replace] Your tagline', visible: true, seeded: true },
        // Copied from a template: no [Replace], but seeded until an edit is published.
        { id: 'faq__wifi', section: 'faq', field: 'wifi', question: 'Is there wifi?', visible: true, seeded: true },
        { id: 'faq__parking', section: 'faq', field: 'parking', question: '[Replace] Where do I park?', visible: true, seeded: true },
        { id: 'faq__food', section: 'faq', field: 'food', question: 'Is lunch served?', visible: true },
        // Filled from the event settings and meant to stay the seed's.
        { id: 'info__when', section: 'info', field: 'when', blockType: 'fact', value: 'June 1–2', visible: true, seeded: true },
      ],
      cmsContent_drafts: [
        { id: 'faq__parking', section: 'faq', field: 'parking', question: 'Where do I park?', status: 'dirty' },
      ],
    });
    try {
      fetch.mockResolvedValueOnce(okResponse(readiness(ROW_IDS.filter((id) => id !== 'seeded'))));
      await renderSetup('/admin/setup/text');
      const step = await openStep('Replace the placeholder text');
      expect(within(step).getByText(/Edit each one and publish it\./)).toBeInTheDocument();
      expect(within(step).getByText(/This check reads the published text\./)).toBeInTheDocument();
      fireEvent.click(await within(step).findByText('Show the 4 blocks'));
      const list = within(step).getByRole('list', { name: 'Blocks with placeholder text' });
      const items = within(list).getAllByRole('listitem');
      expect(items).toHaveLength(4);
      expect(items[3]).toHaveTextContent('attendees expected');
      expect(items[3]).toHaveTextContent('Not on any page');
      expect(within(items[3]).getByRole('link')).toHaveAttribute('href', '/admin/pages#unplaced-stats__attendees');
      expect(items.find((item) => item.textContent.includes('Is there wifi?'))).toHaveTextContent('Home › Questions; Travel › Questions (not shown to visitors)');
      const tagline = items.find((item) => item.textContent.includes('Your tagline'));
      expect(within(tagline).getByRole('link')).toHaveAttribute('href', '/admin/pages/home/sections/hero/blocks/subtitle');
      expect(tagline).toHaveTextContent('Home › Opening');
      expect(tagline).toHaveTextContent('Not edited yet.');
      const parking = items.find((item) => item.textContent.includes('Where do I park?'));
      expect(parking).toHaveTextContent('Home › Questions; Travel › Questions (not shown to visitors)');
      expect(parking).toHaveTextContent('Edited. Publish it to clear this.');
      expect(within(list).queryByText(/Is lunch served/)).toBeNull();
      expect(within(list).queryByText(/June 1–2|When/)).toBeNull();
    } finally {
      for (const key of Object.keys(adminDocs)) delete adminDocs[key];
    }
  });

  it('says so when every step is done', async () => {
    fetch.mockResolvedValueOnce(okResponse(readiness(ROW_IDS)));
    await renderSetup();
    expect(await screen.findByText('Your setup tasks and launch checks are ready. Your site is ready to share.')).toBeInTheDocument();
    expect(within(hostingCheck('Google sign-in')).getByText('Ready', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('6 of 6 steps done')).toBeInTheDocument();
    await openStep('Add a second operator');
  });

  it('finishes client tasks while hosting is pending, and rechecks before announcing readiness', async () => {
    fetch
      .mockResolvedValueOnce(okResponse(readiness(['admins', 'branding', 'seeded', 'legal', 'sender', 'ticketing'])))
      .mockResolvedValueOnce(okResponse(readiness(ROW_IDS)));
    await renderSetup();
    await screen.findByText('6 of 6 steps done');
    expect(screen.getByText('Your setup tasks are done. Awaiting Event Runner setup before you share your site.')).toBeInTheDocument();
    expect(screen.queryByText(/Your site is ready to share/)).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Hosting status' })).getByText('Awaiting Event Runner setup')).toBeInTheDocument();
    await openStep('Add a second operator');

    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByText(/Your site is ready to share/)).toBeInTheDocument();
    expect(screen.getByText('6 of 6 steps done')).toBeInTheDocument();
    expect(within(hostingCheck('Google sign-in')).getByText('Ready', { exact: true })).toBeInTheDocument();
  });

  it('keeps a future host check read-only and outside completed client tasks', async () => {
    const result = readiness(ROW_IDS);
    result.ready = false;
    result.checks.items.push({ name: 'future-row', label: 'Future hosting check', state: 'action-required' });
    result.checks.total += 1;
    fetch.mockResolvedValueOnce(okResponse(result));
    await renderSetup('/admin/setup/future-row');
    await openStep('Add a second operator');
    expect(screen.getByText('6 of 6 steps done')).toBeInTheDocument();
    expect(within(stepList()).getAllByRole('link')).toHaveLength(6);
    const hosting = screen.getByRole('region', { name: 'Hosting status' });
    expect(within(hosting).getByRole('heading', { name: 'Future hosting check' })).toBeInTheDocument();
    expect(within(hosting).getByText('Awaiting Event Runner setup')).toBeInTheDocument();
    expect(within(hosting).queryByRole('link')).toBeNull();
    expectReadOnly(hosting);
    expect(screen.queryByText(/Your site is ready to share/)).toBeNull();
  });

  it('states a failed first check with the server words and no steps', async () => {
    fetch.mockResolvedValueOnce(errorResponse(503, 'unavailable', 'The diagnostic is temporarily unavailable.'));
    await renderSetup();
    expect(await screen.findByRole('alert')).toHaveTextContent('The setup could not be checked. Try again.');
    expect(screen.queryByRole('list', { name: 'Setup steps' })).toBeNull();
  });

  it('states the work on Try again while the retry runs, then shows the steps', async () => {
    fetch.mockResolvedValueOnce(errorResponse(503, 'unavailable', 'Down.'));
    await renderSetup();
    const retry = within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' });
    let release;
    fetch.mockReturnValueOnce(new Promise((resolve) => { release = resolve; }));
    retry.focus();
    fireEvent.click(retry);

    await waitFor(() => expect(retry).toHaveAccessibleName('Checking the setup…'));
    expect(retry).toHaveAttribute('aria-busy', 'true');
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(endpoints()).toEqual(['webMcpCheckEventReadiness', 'webMcpCheckEventReadiness']);

    release(okResponse(readiness(['admins'])));
    await screen.findByText('1 of 6 steps done');
    expect(screen.queryByRole('alert')).toBeNull();
    // The retry is gone, so the focus moves to Check again.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Check again' })));
  });

  it('keeps the last results under a caution when a second check fails', async () => {
    fetch
      .mockResolvedValueOnce(okResponse(readiness(ROW_IDS)))
      .mockResolvedValueOnce(errorResponse(503, 'unavailable', 'Down.'));
    await renderSetup();
    await screen.findByText('6 of 6 steps done');
    expect(screen.getByText(/Your site is ready to share/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(screen.queryByText(/Your site is ready to share/)).toBeNull();
    await waitFor(() => expect(screen.getByText(/The setup could not be checked/)).toBeInTheDocument());
    expect(stepList()).toBeInTheDocument();
    expect(screen.getByText('6 of 6 steps done')).toBeInTheDocument();
    expect(within(hostingCheck('Google sign-in')).getByText('Ready', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/Your site is ready to share/)).toBeNull();
  });
});

describe('the first-visit tour on the setup page', () => {
  it('waits on the setup page and opens on the next admin page', async () => {
    window.localStorage.clear();
    fetch.mockResolvedValue(okResponse(readiness([])));
    await renderSetup();
    await openStep('Add a second operator');
    expect(screen.queryByRole('heading', { name: 'Welcome to the admin panel' })).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Overview' }));
    expect(await screen.findByRole('heading', { name: 'Welcome to the admin panel' })).toBeInTheDocument();
  });
});
