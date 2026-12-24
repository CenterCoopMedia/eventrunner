// The speaker reminders page (functions/src/speakers/reminders.cjs). Mocks
// adminApi directly, as AdminEmailLog.test.jsx does: the endpoint is the
// only data source, and every reminder is rendered on the server.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';

const callMock = vi.fn();
const saveTextFile = vi.fn();
vi.mock('../adminApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useAdminApi: () => callMock,
}));
vi.mock('../downloadFile.js', () => ({ saveTextFile: (...args) => saveTextFile(...args) }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig: { timezone: 'UTC' } }),
}));

import AdminSpeakerReminders from './AdminSpeakerReminders.jsx';
import { AdminApiError } from '../adminApi.js';
import { noteAdminWrite } from '../adminWriteClock.js';

function row(id, name, missing, extra = {}) {
  return {
    id,
    name,
    status: 'accepted',
    hasEmail: true,
    readiness: {
      bio: missing.includes('bio'),
      headshot: missing.includes('headshot'),
      descriptionSessions: missing.includes('description') ? [{ id: 's2', title: 'Workshop' }] : [],
      materialsSessions: missing.includes('materials') ? [{ id: 's1', title: 'Panel one' }] : [],
      missing,
    },
    lastRemindedAt: null,
    lastRemindedItems: [],
    canRemindAfter: null,
    ...extra,
  };
}

const ROWS = [
  row('ada', 'Ada Lee', ['headshot', 'materials']),
  row('ben', 'Ben Ode', ['description'], {
    status: 'approved',
    lastRemindedAt: '2026-10-18T09:30:00.000Z',
    lastRemindedItems: ['description'],
    canRemindAfter: '2026-10-19T09:30:00.000Z',
  }),
  row('cal', 'Cal Done', []),
];

const PREVIEW = {
  topics: ['account', 'bio', 'headshot', 'description', 'materials'],
  recipients: [{
    speakerId: 'ada',
    name: 'Ada Lee',
    to: 'ada@example.test',
    items: ['headshot', 'materials'],
    subject: 'Items we still need for Example Event',
    html: '<p>Hi Ada Lee, &lt;b&gt;</p>',
    text: 'Hi Ada Lee,\n- Add a headshot to your speaker profile.',
  }],
  skipped: [{ speakerId: 'ben', name: 'Ben Ode', reason: 'recent', message: 'This speaker was reminded less than 24 hours ago.' }],
  usedFallback: false,
  wordingVersion: 'wording-v1',
  receipt: 'a'.repeat(64),
};

const TEMPLATE = {
  id: 'speaker.reminder',
  shipped: { subject: 'Items we still need for {{event_name}}', html: '<p>{{dashboard_url}}</p>', text: '{{dashboard_url}}' },
  saved: null,
  editor: {
    kind: 'plain',
    fields: {
      subject: 'Items we still need for {{event_name}}',
      greeting: 'Hi {{speaker_name}},',
      introduction: 'We still need these items:',
      biographyItem: 'Add a biography.',
      headshotItem: 'Add a headshot.',
      sessionDescriptionItem: 'Send a description for {{description_sessions}}.',
      materialsItem: 'Send materials for {{materials_sessions}}.',
      dueDateLine: 'Please send them by {{due_date}}.',
      buttonLabel: 'Open your speaker dashboard',
      backupLinkInstructions: 'If the button does not work, paste this address into your browser:',
      contactInstructions: 'Questions? Write to',
    },
  },
  reminderTokens: ['speaker_name', 'dashboard_url', 'materials_sessions'],
  globalTokens: ['event_name'],
  requiredTokens: ['dashboard_url'],
};

function serve(overrides = {}) {
  callMock.mockImplementation((name, body) => {
    expect(name).toBe('speakerReminders');
    const answer = overrides[body.action];
    if (answer instanceof Error) return Promise.reject(answer);
    if (typeof answer === 'function') return Promise.resolve().then(() => answer(body));
    if (answer !== undefined) return Promise.resolve(answer);
    if (body.action === 'list') return Promise.resolve({ speakers: ROWS });
    if (body.action === 'template') return Promise.resolve(TEMPLATE);
    if (body.action === 'preview') return Promise.resolve(PREVIEW);
    if (body.action === 'send') {
      return Promise.resolve({ batchId: body.batchId, sent: [{ speakerId: 'ada', name: 'Ada Lee' }], alreadySent: [], skipped: [], failed: [] });
    }
    return Promise.reject(new Error(`unexpected ${body.action}`));
  });
}

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{location.search}</p>;
}

function renderPage(path = '/admin/speakers/reminders/send') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/admin/speakers/reminders/send" element={<><AdminSpeakerReminders /><LocationProbe /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

function callsFor(action) {
  return callMock.mock.calls.filter(([, body]) => body.action === action).map(([, body]) => body);
}

beforeEach(() => {
  callMock.mockReset();
  saveTextFile.mockReset();
  serve();
});

describe('speaker reminders list', () => {
  it('shows each accepted speaker with the missing items and the last reminder in words', async () => {
    renderPage();
    const list = await screen.findByRole('list', { name: 'Accepted speakers' });
    const items = within(list).getAllByRole('listitem');
    // "Anything missing" leaves out the speaker who owes nothing.
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText('Missing: Headshot, Materials (Panel one).')).toBeInTheDocument();
    expect(within(items[0]).getByText('Not reminded yet.')).toBeInTheDocument();
    expect(within(items[1]).getByTestId('last-reminded-ben').textContent).toBe(
      'Last reminded Oct 18, 2026, 9:30 AM (UTC) about Session description. Can be reminded again after Oct 19, 2026, 9:30 AM (UTC).',
    );
    expect(within(items[1]).getByText('Approved')).toBeInTheDocument();
  });

  it('narrows by group, keeps the group in the address, and clears the selection', async () => {
    renderPage();
    await screen.findByRole('list', { name: 'Accepted speakers' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ada Lee' }));
    expect(screen.getByText('1 speaker selected')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'description' } });
    expect(screen.getByTestId('location').textContent).toBe('?show=description');
    expect(screen.getByText('No speakers selected')).toBeInTheDocument();
    const items = within(screen.getByRole('list', { name: 'Accepted speakers' })).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(within(items[0]).getByRole('checkbox', { name: 'Ben Ode' })).toBeInTheDocument();
  });

  it('shows the materials waiting for review as their own group, and exports that group', async () => {
    serve({
      list: {
        speakers: [
          ...ROWS.slice(0, 2),
          row('cal', 'Cal Done', [], {
            readiness: { ...row('cal', 'Cal Done', []).readiness, pendingMaterialsSessions: [{ id: 's3', title: 'Keynote' }] },
          }),
        ],
      },
      export: { filename: 'speaker-readiness-materialsPending-2026-10-19.csv', csv: 'x', rowCount: 1 },
    });
    renderPage();
    await screen.findByRole('list', { name: 'Accepted speakers' });
    fireEvent.change(screen.getByLabelText('Show'), { target: { value: 'materialsPending' } });
    expect(screen.getByTestId('location').textContent).toBe('?show=materialsPending');
    const items = within(screen.getByRole('list', { name: 'Accepted speakers' })).getAllByRole('listitem');
    expect(items).toHaveLength(1);
    expect(within(items[0]).getByText('Missing: Nothing missing.')).toBeInTheDocument();
    expect(within(items[0]).getByText('Waiting for review: Materials (Keynote).')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Export this list as CSV' }));
    await screen.findByText(/Exported 1 speaker to speaker-readiness-materialsPending-2026-10-19.csv/);
    expect(callsFor('export')).toEqual([{ action: 'export', group: 'materialsPending' }]);
  });

  it('opens with the speaker named in the address selected', async () => {
    renderPage('/admin/speakers/reminders/send?speaker=cal');
    const box = await screen.findByRole('checkbox', { name: 'Cal Done' });
    expect(box).toBeChecked();
  });

  it('says why when nothing is selected, and asks the server for nothing', async () => {
    renderPage();
    await screen.findByRole('list', { name: 'Accepted speakers' });
    fireEvent.click(screen.getByRole('button', { name: 'Preview reminders' }));
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Fix 1 thing before previewing.');
    await waitFor(() => expect(summary).toHaveFocus());
    fireEvent.click(within(summary).getByRole('button', { name: 'Select at least one speaker to preview.' }));
    expect(screen.getByRole('checkbox', { name: 'Ada Lee' })).toHaveFocus();
    expect(callsFor('preview')).toHaveLength(0);
  });

  it('marks the speaker list when more are selected than one send takes (issue 2622)', async () => {
    serve({ list: { speakers: ROWS, maxRecipients: 1 } });
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Select all shown' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview reminders' }));
    const summary = await screen.findByRole('alert');
    fireEvent.click(within(summary).getByRole('button', { name: 'Choose at most 1 speaker at a time. You selected 2.' }));
    expect(screen.getByRole('checkbox', { name: 'Ada Lee' })).toHaveFocus();
    expect(callsFor('preview')).toHaveLength(0);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ada Lee' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('marks the speaker list for the server\'s refusal of it (issue 2622)', async () => {
    serve({ preview: new AdminApiError({ code: 'bad-request', status: 400, message: 'speakerIds: Choose at most 200 speakers at a time.' }) });
    renderPage();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Ada Lee' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview reminders' }));
    const link = await screen.findByRole('button', { name: 'Choose at most 200 speakers at a time.' });
    fireEvent.click(link);
    expect(screen.getByRole('checkbox', { name: 'Ada Lee' })).toHaveFocus();
  });

  it('with no accepted speakers, says so, links to Speakers, and turns off selection and preview with the reason (issue 2009)', async () => {
    serve({ list: { speakers: [] } });
    renderPage();
    expect(await screen.findByText('No accepted speakers yet')).toBeInTheDocument();
    expect(screen.queryByText('No speaker matches this filter')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Speakers' })).toHaveAttribute('href', '/admin/speakers');
    expect(screen.queryByRole('button', { name: 'Show every accepted speaker' })).not.toBeInTheDocument();
    const reason = 'No speaker has accepted an invitation yet, so there is nobody to select or remind.';
    for (const name of ['Select all shown', 'Clear selection', 'Preview reminders']) {
      const button = screen.getByRole('button', { name });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(reason);
      fireEvent.click(button);
    }
    expect(screen.getByText('No speakers selected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Preview reminders' }));
    expect(screen.queryByText('Select at least one speaker to preview.')).not.toBeInTheDocument();
    expect(callsFor('preview')).toHaveLength(0);
  });

  it('tells a filter with no results apart, offers to clear it, and a populated list still previews after a selection', async () => {
    renderPage('/admin/speakers/reminders/send?show=bio');
    expect(await screen.findByText('No speaker matches this filter')).toBeInTheDocument();
    expect(screen.getByText('No accepted speaker is in “Biography missing”.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview reminders' })).toHaveAccessibleDescription(
      'Nobody is shown with this filter, so there is nobody to select or remind.');
    expect(screen.getByRole('button', { name: 'Select all shown' })).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Show every accepted speaker' }));
    await screen.findByRole('list', { name: 'Accepted speakers' });
    const preview = screen.getByRole('button', { name: 'Preview reminders' });
    expect(preview).not.toHaveAttribute('aria-disabled');
    expect(preview).not.toHaveAttribute('aria-describedby');
    fireEvent.click(screen.getByRole('button', { name: 'Select all shown' }));
    expect(screen.getByText('3 speakers selected')).toBeInTheDocument();
    fireEvent.click(preview);
    await waitFor(() => expect(callsFor('preview')).toHaveLength(1));
    expect(callsFor('preview')[0].speakerIds).toEqual(['ada', 'ben', 'cal']);
  });

  it('exports the group on screen and says where the file went', async () => {
    serve({ export: { filename: 'speaker-readiness-any-2026-10-19.csv', csv: 'x', rowCount: 2 } });
    renderPage();
    await screen.findByRole('list', { name: 'Accepted speakers' });
    fireEvent.click(screen.getByRole('button', { name: 'Export this list as CSV' }));
    expect(await screen.findByText(/Exported 2 speakers to speaker-readiness-any-2026-10-19.csv/)).toBeInTheDocument();
    expect(callsFor('export')).toEqual([{ action: 'export', group: 'any' }]);
    expect(saveTextFile).toHaveBeenCalledWith('speaker-readiness-any-2026-10-19.csv', 'x');
  });
});

describe('preview and send', () => {
  it('previews each message, confirms with the count, and sends the previewed batch', async () => {
    renderPage();
    await screen.findByRole('list', { name: 'Accepted speakers' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ada Lee' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ben Ode' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Biography' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview reminders' }));

    expect(await screen.findByText('1 speaker gets a reminder. 1 speaker gets none.')).toBeInTheDocument();
    const [previewCall] = callsFor('preview');
    expect(previewCall).toEqual({ action: 'preview', speakerIds: ['ada', 'ben'], topics: ['account', 'headshot', 'description', 'materials'] });
    expect(screen.getByRole('region', { name: 'Speakers who get no reminder' }).textContent).toContain(
      'Ben Ode: This speaker was reminded less than 24 hours ago.',
    );
    expect(screen.getByText('Items we still need for Example Event')).toBeInTheDocument();
    expect(screen.getByTestId('reminder-preview-text').textContent).toBe(PREVIEW.recipients[0].text);
    const frame = screen.getByTitle('Reminder to ada@example.test');
    expect(frame.getAttribute('sandbox')).toBe('');
    expect(frame.getAttribute('srcdoc')).toContain('Hi Ada Lee, &lt;b&gt;');

    fireEvent.click(screen.getByRole('button', { name: 'Send 1 reminder' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Send 1 reminder?' })).toBeInTheDocument();
    expect(within(dialog).getByText(/This speaker gets one email now.*Ada Lee\./)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send 1 reminder' }));

    expect(await screen.findByText('Sent 1 reminder.')).toBeInTheDocument();
    const [sendCall] = callsFor('send');
    expect(sendCall).toMatchObject({
      action: 'send',
      speakerIds: ['ada'],
      topics: ['account', 'headshot', 'description', 'materials'],
      confirmCount: 1,
      wordingVersion: 'wording-v1',
      receipt: 'a'.repeat(64),
    });
    expect(typeof sendCall.batchId).toBe('string');
    expect(sendCall.batchId.length).toBeGreaterThanOrEqual(8);
    await waitFor(() => expect(callsFor('list')).toHaveLength(2));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says the list has not caught up when its reload after a send fails, and keeps the latest of overlapping reads', async () => {
    const NEWER = [row('ada', 'Ada Lee-Okafor', ['headshot', 'materials']), ...ROWS.slice(1)];
    let releaseOlder;
    const lists = [
      () => ({ speakers: ROWS }),
      () => { throw new Error('unavailable'); },
      () => new Promise((resolve) => { releaseOlder = () => resolve({ speakers: ROWS }); }),
      () => ({ speakers: NEWER }),
    ];
    let listCall = 0;
    serve({
      list: () => lists[Math.min(listCall++, lists.length - 1)](),
      // The real endpoint call stamps the write clock (adminApi.js).
      send: (body) => { noteAdminWrite(); return { batchId: body.batchId, sent: [{ speakerId: 'ada', name: 'Ada Lee' }], alreadySent: [], skipped: [], failed: [] }; },
    });
    renderPage();
    await screen.findByRole('list', { name: 'Accepted speakers' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ada Lee' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview reminders' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send 1 reminder' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send 1 reminder' }));
    expect(await screen.findByText('The list has not caught up with your change yet.')).toBeInTheDocument();
    // An older read (slow) and a newer one (fast) overlap.
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(await screen.findByRole('checkbox', { name: 'Ada Lee-Okafor' })).toBeInTheDocument();
    await act(async () => { releaseOlder(); });
    expect(screen.getByRole('checkbox', { name: 'Ada Lee-Okafor' })).toBeInTheDocument();
    expect(screen.queryByText('The list has not caught up with your change yet.')).toBeNull();
  });

  it('keeps the warning when a newer reload fails and an older read answers after it', async () => {
    let releaseOlder;
    const lists = [
      () => ({ speakers: ROWS }),
      () => { throw new Error('unavailable'); },
      () => new Promise((resolve) => { releaseOlder = () => resolve({ speakers: ROWS }); }),
      () => { throw new Error('still unavailable'); },
    ];
    let listCall = 0;
    serve({
      list: () => lists[Math.min(listCall++, lists.length - 1)](),
      send: (body) => { noteAdminWrite(); return { batchId: body.batchId, sent: [{ speakerId: 'ada', name: 'Ada Lee' }], alreadySent: [], skipped: [], failed: [] }; },
    });
    renderPage();
    await screen.findByRole('list', { name: 'Accepted speakers' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ada Lee' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview reminders' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send 1 reminder' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Send 1 reminder' }));
    await screen.findByText('The list has not caught up with your change yet.');
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(callsFor('list')).toHaveLength(4));
    await act(async () => { releaseOlder(); });
    expect(screen.getByText('The list has not caught up with your change yet.')).toBeInTheDocument();
  });

  it('a second press while sending sends nothing more, and a failure stays in the dialog', async () => {
    let finish;
    serve({ send: () => new Promise((resolve) => { finish = resolve; }) });
    renderPage();
    await screen.findByRole('list', { name: 'Accepted speakers' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ada Lee' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview reminders' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send 1 reminder' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send 1 reminder' }));
    const busy = await within(dialog).findByRole('button', { name: 'Sending the reminders…' });
    fireEvent.click(busy);
    expect(callsFor('send')).toHaveLength(1);
    finish({ batchId: 'x', sent: [], alreadySent: [], skipped: [], failed: [{ speakerId: 'ada', name: 'Ada Lee' }] });
    expect(await screen.findByText('Sent 0 reminders. 1 speaker could not be emailed. Preview again to retry.')).toBeInTheDocument();
  });

  it('a server refusal of the send is shown in the dialog', async () => {
    serve({ send: new Error('This historical demo is read-only. Account, feedback, and email actions are disabled.') });
    renderPage();
    await screen.findByRole('list', { name: 'Accepted speakers' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ada Lee' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview reminders' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send 1 reminder' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Send 1 reminder' }));
    expect(await within(dialog).findByText(/historical demo is read-only/)).toBeInTheDocument();
  });

  it('a change to the items clears the preview', async () => {
    renderPage();
    await screen.findByRole('list', { name: 'Accepted speakers' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ada Lee' }));
    fireEvent.click(screen.getByRole('button', { name: 'Preview reminders' }));
    await screen.findByRole('button', { name: 'Send 1 reminder' });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Materials' }));
    expect(screen.queryByRole('button', { name: 'Send 1 reminder' })).toBeNull();
  });
});

describe('reminder wording', () => {
  it('keeps a submitted wording draft fixed until it is saved', async () => {
    let finish;
    serve({ saveTemplate: () => new Promise((resolve) => { finish = resolve; }) });
    renderPage();
    const item = await screen.findByLabelText('Materials item');
    fireEvent.change(item, { target: { value: 'Upload materials for {{materials_sessions}}.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save wording' }));
    await waitFor(() => expect(callsFor('saveTemplate')).toHaveLength(1));
    expect(item).toBeDisabled();
    await act(async () => finish({
      ...TEMPLATE,
      saved: { ...TEMPLATE.shipped, updatedAt: '2026-10-19T12:00:00.000Z', updatedBy: 'staff@example.test' },
      editor: { kind: 'plain', fields: { ...TEMPLATE.editor.fields, materialsItem: 'Upload materials for {{materials_sessions}}.' } },
    }));
    expect(item).not.toBeDisabled();
    expect(await screen.findByText('Wording saved. The next preview and send use it.')).toBeInTheDocument();
    fireEvent.change(item, { target: { value: 'New materials wording.' } });
    expect(screen.queryByText('Wording saved. The next preview and send use it.')).not.toBeInTheDocument();
  });

  it('retries a failed wording load without losing the reminder list', async () => {
    serve({ template: new Error('The wording could not be loaded.') });
    renderPage();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    serve();
    fireEvent.click(retry);
    expect(await screen.findByLabelText('Greeting')).toHaveValue(TEMPLATE.editor.fields.greeting);
    expect(callsFor('template')).toHaveLength(2);
  });
  it('lists the refused field at the top of the form, linked to the field (issue 2551)', async () => {
    serve({
      saveTemplate: () => {
        throw new AdminApiError({ code: 'bad-request', status: 400, message: 'materialsItem: unknown token {{nope}}' });
      },
    });
    renderPage();
    const item = await screen.findByLabelText('Materials item');
    fireEvent.change(item, { target: { value: 'Send {{nope}}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save wording' }));
    const link = await screen.findByRole('button', { name: /^Materials item: unknown token \{\{nope\}\}$/i });
    // One alert announces the refusal; the notice beside the buttons stays quiet.
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('This was not saved');
    screen.getByRole('button', { name: 'Save wording' }).focus();
    fireEvent.click(link);
    expect(item).toHaveFocus();
  });

  it('shows the server refusal of an unknown token and saves valid wording', async () => {
    serve({
      saveTemplate: (body) => {
        if (body.fields.materialsItem.includes('{{nope}}')) {
          throw new AdminApiError({ code: 'bad-request', status: 400, message: 'materialsItem: unknown token {{nope}}' });
        }
        return {
          ...TEMPLATE,
          saved: { ...TEMPLATE.shipped, updatedAt: '2026-10-19T12:00:00.000Z', updatedBy: 'staff@example.test' },
          editor: { kind: 'plain', fields: body.fields },
        };
      },
    });
    renderPage();
    const item = await screen.findByLabelText('Materials item');
    expect(screen.getByText('The shipped wording is in use.')).toBeInTheDocument();
    fireEvent.change(item, { target: { value: 'Send {{materials_sessions}} {{nope}}' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save wording' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/unknown token \{\{nope\}\}/);
    expect(item).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(item).toHaveFocus());

    fireEvent.change(item, { target: { value: 'Send {{materials_sessions}}.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save wording' }));
    expect(await screen.findByText('Wording saved. The next preview and send use it.')).toBeInTheDocument();
    expect(screen.getByText(/Saved wording, last changed Oct 19, 2026, 12:00 PM \(UTC\) by staff@example.test\./)).toBeInTheDocument();
    expect(callsFor('saveTemplate').at(-1)).toEqual({
      action: 'saveTemplate',
      fields: { ...TEMPLATE.editor.fields, materialsItem: 'Send {{materials_sessions}}.' },
      expected: { fields: TEMPLATE.editor.fields },
    });
    expect(screen.getByRole('button', { name: 'Use the shipped wording' })).toBeInTheDocument();
  });

  it('sends the wording as opened and keeps the typing when someone else changed it', async () => {
    const theirs = { ...TEMPLATE, saved: { ...TEMPLATE.shipped, updatedBy: 'staff@example.test' }, editor: { kind: 'plain', fields: { ...TEMPLATE.editor.fields, greeting: 'Hello {{speaker_name}},' } } };
    let reads = 0;
    serve({
      saveTemplate: new AdminApiError({ code: 'edit-conflict', status: 409, message: 'Someone else changed this.', conflict: { fields: ['greeting'] } }),
      template: () => { reads += 1; return reads === 1 ? TEMPLATE : theirs; },
    });
    renderPage();
    fireEvent.change(await screen.findByLabelText('Greeting'), { target: { value: 'Dear {{speaker_name}},' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save wording' }));
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(callsFor('saveTemplate')[0].expected).toEqual({ fields: TEMPLATE.editor.fields });
    expect(screen.getByLabelText('Greeting')).toHaveValue('Dear {{speaker_name}},');
    await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Greeting')).toHaveValue('Hello {{speaker_name}},');
  });

  it('keeps a structurally custom template read-only until staff reset it', async () => {
    const unsupported = {
      ...TEMPLATE,
      saved: { ...TEMPLATE.shipped, updatedAt: '2026-10-19T12:00:00.000Z', updatedBy: 'staff@example.test' },
      editor: { kind: 'unsupported', reason: 'The saved wording changes the email structure. Use the shipped wording before you edit these fields.' },
    };
    serve({ template: unsupported, resetTemplate: TEMPLATE });
    renderPage();
    expect(await screen.findByText(/changes the email structure/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Subject')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save wording' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Use the shipped wording' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Use the shipped wording' })).getByRole('button', { name: 'Delete the saved wording' }));
    expect(await screen.findByLabelText('Subject')).toHaveValue(TEMPLATE.editor.fields.subject);
  });
});
