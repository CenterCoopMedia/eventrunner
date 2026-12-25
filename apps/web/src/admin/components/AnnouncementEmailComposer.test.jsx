// The announcement email composer (issues #202, #203, #496, #497): compose,
// preview, test send, confirm with the count, chunked send, the paged
// history and its audited detail, reuse, saved messages, and the restore
// path. adminApi is mocked: the server contract is proven in
// functions/src/announcements/sends.test.cjs and messages.test.cjs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const call = vi.fn();
vi.mock('../adminApi.js', () => ({ useAdminApi: () => call }));
const showToast = vi.fn();
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast }) }));
const site = vi.hoisted(() => ({ eventConfig: { timezone: 'UTC' } }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig: site.eventConfig }),
}));

import AnnouncementEmailComposer, { countsSentence, draftProblems } from './AnnouncementEmailComposer.jsx';

const AUDIENCES = [
  { id: 'registered', label: 'Registered attendees', description: 'Approved attendees and people who claimed a ticket.' },
  { id: 'speakers', label: 'Speakers', description: 'Accounts linked to a speaker profile.' },
];

// A history row: a summary with no address and no message (issue #497).
const SENT = {
  id: 'send-old',
  status: 'sent',
  audience: 'speakers',
  audienceLabel: 'Speakers',
  subject: 'Speaker check-in moved',
  total: 3,
  processed: 3,
  counts: { sent: 2, failed: 1, uncertain: 0, skipped: 0, suppressed: 0 },
  auditGaps: 0,
  recipientRowsLinked: true,
  createdAt: Date.UTC(2026, 9, 1, 14, 0),
  createdBy: 'staff@example.org',
  busy: false,
};

// The same send from getAnnouncementSend: the frozen composition and the failures.
const DETAIL = {
  ...SENT,
  draft: {
    subject: 'Speaker check-in moved',
    message: 'Check in at the side door.',
    linkUrl: 'https://example.org/map',
    linkLabel: 'Open the map',
  },
  renderedSubject: 'Speaker check-in moved',
  html: '<!doctype html><html><body><p>Check in at the side door.</p></body></html>',
  text: 'Check in at the side door.\n\nUnsubscribe from announcements: https://site.example.org/unsubscribe?test=1',
  unsubscribeNote: 'Each recipient gets their own unsubscribe link at the end of the message.',
  failures: [{ email: 'gone@example.org', error: '406: Inactive recipient' }],
  failuresKept: 50,
};

const PREVIEW = {
  sendId: 'send-new-1',
  receipt: 'a'.repeat(64),
  audience: 'registered',
  audienceLabel: 'Registered attendees',
  recipientCount: 42,
  suppressedCount: 2,
  unusableCount: 0,
  subject: 'Doors open at nine',
  html: '<!doctype html><html><body><p>Doors open at nine.</p></body></html>',
  text: 'Doors open at nine.',
  from: 'Example Event <events@example.org>',
  replyTo: 'help@example.org',
  stream: 'announcements',
  unsubscribeNote: 'Each recipient gets their own unsubscribe link at the end of the message.',
  canSend: true,
  blocker: null,
};

function respond(given) {
  // Every composer lists its saved messages; a test that is not about them
  // gets an empty store.
  const handlers = {
    announcementMessages: { messages: [], max: 100 }, emailDesignSample: { people: [{ email: 'dana@example.org', name: '' }] }, ...given,
  };
  call.mockImplementation(async (name, body) => {
    const handler = handlers[name];
    if (!handler) throw new Error(`unexpected call ${name}`);
    return typeof handler === 'function' ? handler(body) : handler;
  });
}

const listResponse = (sends = [SENT], channel = { canSend: true, blocker: null, mode: 'app' }, nextCursor = null) => ({
  sends, nextCursor, audiences: AUDIENCES, channel,
});

async function renderLoaded() {
  render(<MemoryRouter><AnnouncementEmailComposer /></MemoryRouter>);
  await screen.findByLabelText('Audience');
}

function fillDraft() {
  fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Doors open at nine' } });
  fireEvent.change(screen.getByLabelText('Email message'), { target: { value: 'Doors open at nine.' } });
}

describe('AnnouncementEmailComposer', () => {
  beforeEach(() => {
    call.mockReset();
    showToast.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('explains the empty review area without exposing send actions before a preview', async () => {
    respond({ listAnnouncementSends: listResponse([]) });
    await renderLoaded();
    expect(screen.getByRole('heading', { name: 'Write your email' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review before sending' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Review your email' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Write email' })).toBeInTheDocument();
    expect(screen.queryByTitle('Email preview')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Send to/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send test' })).not.toBeInTheDocument();
    expect(call.mock.calls.filter(([name]) => name === 'previewAnnouncementEmail')).toHaveLength(0);
  });

  it('lists the audiences from the server and the send history with counts, and no address', async () => {
    respond({ listAnnouncementSends: listResponse() });
    await renderLoaded();
    expect(screen.getByLabelText('Audience')).toHaveValue('registered');
    expect(screen.getByText(/^Approved attendees and people who claimed a ticket\./)).toBeInTheDocument();

    expect(screen.getByText('Speaker check-in moved')).toBeInTheDocument();
    expect(screen.getByText('Sent', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText('Sent to 2 recipients of 3 addresses. 1 message failed.')).toBeInTheDocument();
    expect(screen.getByText(/Speakers · Oct 1, 2026, 2:00 PM UTC/)).toBeInTheDocument();
    expect(screen.queryByText('gone@example.org')).toBeNull();
    expect(screen.getByText(/Announcement emails from the past 90 days/)).toBeInTheDocument();
  });

  it('opens the frozen content of a send and failures on request, with a link to its recipient rows', async () => {
    respond({ listAnnouncementSends: listResponse(), getAnnouncementSend: { send: DETAIL } });
    await renderLoaded();
    expect(call.mock.calls.filter(([name]) => name === 'getAnnouncementSend')).toHaveLength(0);
    const toggle = screen.getByRole('button', { name: 'Show details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await act(async () => { fireEvent.click(toggle); });
    expect(call).toHaveBeenCalledWith('getAnnouncementSend', { id: 'send-old' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const region = screen.getByRole('region', { name: 'Speaker check-in moved: details' });
    expect(within(region).getByText(/This preview uses a sample unsubscribe link/i)).toBeInTheDocument();
    expect(within(region).getByTitle('Email preview')).toHaveAttribute('sandbox', '');
    expect(within(region).getByText('gone@example.org')).toBeInTheDocument();
    expect(within(region).getByText(/Delivery failed\. Check the email address before trying again\./)).toBeInTheDocument();
    expect(within(region).getByRole('link', { name: 'Open the recipient messages in the email log' }))
      .toHaveAttribute('href', '/admin/email-log?send=send-old');

    // Closing and opening again reads once: the content is kept.
    fireEvent.click(toggle);
    expect(screen.queryByRole('region', { name: 'Speaker check-in moved: details' })).toBeNull();
    await act(async () => { fireEvent.click(toggle); });
    expect(call.mock.calls.filter(([name]) => name === 'getAnnouncementSend')).toHaveLength(1);
  });

  it('for a send from before rows carried the send id, says where its messages are and offers no filtered link', async () => {
    const legacy = { ...SENT, recipientRowsLinked: false };
    respond({ listAnnouncementSends: listResponse([legacy]), getAnnouncementSend: { send: { ...DETAIL, recipientRowsLinked: false } } });
    await renderLoaded();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show details' })); });
    const region = screen.getByRole('region', { name: 'Speaker check-in moved: details' });
    expect(within(region).queryByRole('link', { name: /email log/ })).toBeNull();
    expect(within(region).getByText('Find these messages in the email log with the Announcement filter.')).toBeInTheDocument();
  });

  it('says when the email log could not record part of a send', async () => {
    respond({ listAnnouncementSends: listResponse([{ ...SENT, auditGaps: 2 }]) });
    await renderLoaded();
    expect(screen.getByText('Details are unavailable for 2 messages. The delivery counts are shown above.')).toBeInTheDocument();
  });

  it('pages the history: Show older sends adds the next page and moves focus to it', async () => {
    const older = { ...SENT, id: 'send-older', subject: 'An older note' };
    respond({
      listAnnouncementSends: (body) => (body.cursor
        ? listResponse([older], undefined, null)
        : listResponse([SENT], undefined, { createdAt: SENT.createdAt, id: 'send-old' })),
    });
    await renderLoaded();
    expect(screen.queryByText('An older note')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show older sends' })); });
    expect(call).toHaveBeenCalledWith('listAnnouncementSends', { cursor: { createdAt: SENT.createdAt, id: 'send-old' } });
    expect(screen.getByText('Speaker check-in moved')).toBeInTheDocument();
    const added = screen.getByText('An older note').closest('li');
    await waitFor(() => expect(added).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Show older sends' })).toBeNull();
  });

  it('marks the audience for the server\'s refusal of an audience too large for one send (issue 2616)', async () => {
    // resolveAudience's words (functions/src/announcements/audience.cjs) behind sends.cjs's prefix,
    // parsed as the real AdminApiError does.
    const { fieldErrorsOf } = await vi.importActual('../adminApi.js');
    const message = 'Invalid announcement: audience: This audience holds 5200 addresses, and one send may reach at most 5000. Choose a smaller audience.';
    respond({
      listAnnouncementSends: listResponse([]),
      previewAnnouncementEmail: () => {
        throw Object.assign(new Error(message), { status: 400, code: 'bad-request', fieldErrors: fieldErrorsOf(message) });
      },
    });
    await renderLoaded();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    const words = 'This audience holds 5200 addresses, and one send may reach at most 5000. Choose a smaller audience.';
    const audience = screen.getByLabelText('Audience');
    expect(audience).toHaveAttribute('aria-invalid', 'true');
    expect(audience).toHaveAccessibleDescription(expect.stringContaining(words));
    fireEvent.click(within(alert).getByRole('button', { name: words }));
    expect(audience).toHaveFocus();
  });

  it('previews without sending, then confirms the count before the send, and sends in chunks', async () => {
    let sendCalls = 0;
    respond({
      listAnnouncementSends: listResponse([]),
      previewAnnouncementEmail: PREVIEW,
      sendAnnouncementEmail: () => {
        sendCalls += 1;
        return sendCalls === 1
          ? { send: { ...SENT, id: 'send-new-1', status: 'sending', total: 42, processed: 20, counts: { sent: 20 }, failures: [] } }
          : { send: { ...SENT, id: 'send-new-1', status: 'sent', total: 42, processed: 42, counts: { sent: 42 }, failures: [] } };
      },
    });
    await renderLoaded();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));

    const heading = await screen.findByRole('heading', { name: 'Preview' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(call).toHaveBeenCalledWith('previewAnnouncementEmail', {
      draft: { subject: 'Doors open at nine', message: 'Doors open at nine.' },
      audience: 'registered',
    });
    expect(screen.getByText('42 recipients: Registered attendees')).toBeInTheDocument();
    expect(screen.getByText('2 addresses are left out because they unsubscribed.')).toBeInTheDocument();
    expect(screen.getByText('Example Event <events@example.org>')).toBeInTheDocument();
    expect(screen.getByText(/own unsubscribe link/)).toBeInTheDocument();
    const frame = screen.getByTitle('Email preview');
    expect(frame).toHaveAttribute('sandbox', '');
    expect(call.mock.calls.filter(([name]) => name === 'sendAnnouncementEmail')).toHaveLength(0);

    // The first button only opens the confirmation; nothing is sent yet.
    fireEvent.click(screen.getByRole('button', { name: 'Send to 42 recipients' }));
    const confirm = await screen.findByRole('heading', { name: 'Send this email to 42 recipients?' });
    await waitFor(() => expect(confirm).toHaveFocus());
    expect(call.mock.calls.filter(([name]) => name === 'sendAnnouncementEmail')).toHaveLength(0);

    const region = confirm.closest('section');
    await act(async () => {
      fireEvent.click(within(region).getByRole('button', { name: 'Send to 42 recipients' }));
    });
    await screen.findByText(/The send is complete\. Sent to 42 recipients of 42 addresses\./);
    const sends = call.mock.calls.filter(([name]) => name === 'sendAnnouncementEmail');
    expect(sends[0][1]).toEqual({
      sendId: 'send-new-1',
      receipt: 'a'.repeat(64),
      draft: { subject: 'Doors open at nine', message: 'Doors open at nine.' },
      audience: 'registered',
    });
    expect(sends[1][1]).toEqual({ sendId: 'send-new-1' });
    // The form is cleared, with no field marked, and the history reloaded.
    expect(screen.getByLabelText('Subject')).toHaveValue('');
    expect(screen.getByLabelText('Subject')).not.toHaveAttribute('aria-invalid');
    expect(screen.getByLabelText('Email message')).not.toHaveAttribute('aria-invalid');
    expect(call.mock.calls.filter(([name]) => name === 'listAnnouncementSends')).toHaveLength(2);
  });

  it('names each missing field at the field and in one alert that links them, and sends no preview request (issues 2001, 2616)', async () => {
    respond({ listAnnouncementSends: listResponse([]), previewAnnouncementEmail: PREVIEW });
    await renderLoaded();
    const subject = screen.getByLabelText('Subject');
    const message = screen.getByLabelText('Email message');
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));

    const summary = await screen.findByRole('alert');
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent('Fix 2 things before previewing.');
    fireEvent.click(within(summary).getByRole('button', { name: 'Write the message that recipients will read.' }));
    expect(message).toHaveFocus();
    fireEvent.click(within(summary).getByRole('button', { name: 'Write a subject for the email.' }));
    expect(subject).toHaveFocus();
    expect(subject).toHaveAttribute('aria-invalid', 'true');
    expect(subject).toHaveAccessibleDescription('Write a subject for the email.');
    expect(message).toHaveAttribute('aria-invalid', 'true');
    expect(message).toHaveAccessibleDescription(expect.stringContaining('Write the message that recipients will read.'));
    expect(screen.queryByText(/Invalid announcement|must contain text/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Preview' })).toBeEnabled();

    // Only the message missing, as whitespace: the subject keeps its text and its message clears.
    fireEvent.change(subject, { target: { value: 'Doors open at nine' } });
    expect(subject).not.toHaveAttribute('aria-invalid');
    fireEvent.change(message, { target: { value: '  \n ' } });
    fireEvent.submit(subject.closest('form'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Fix 1 thing before previewing.'));
    expect(screen.getByRole('alert')).toHaveFocus();
    expect(subject).toHaveValue('Doors open at nine');
    expect(message).toHaveAttribute('aria-invalid', 'true');

    // A button link needs its label, and a label needs its link.
    fireEvent.change(message, { target: { value: 'Doors open at nine.' } });
    fireEvent.change(screen.getByLabelText('Button link (optional)'), { target: { value: 'https://example.org/map' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
    expect(screen.getByLabelText('Button label (optional)')).toHaveAccessibleDescription(
      expect.stringContaining('Write a label for the button, or clear the button link.'));
    expect(call.mock.calls.filter(([name]) => name === 'previewAnnouncementEmail')).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Button link (optional)'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });
    expect(call).toHaveBeenCalledWith('previewAnnouncementEmail', {
      draft: { subject: 'Doors open at nine', message: 'Doors open at nine.' },
      audience: 'registered',
    });
  });

  it('asks for a full web address and for a link when only a label is given', () => {
    const base = { audience: 'registered', subject: 'S', message: 'M' };
    expect(draftProblems({ ...base, linkUrl: 'example.org', linkLabel: 'Open' })).toEqual({
      linkUrl: 'Enter a full web address that starts with https://.',
    });
    expect(draftProblems({ ...base, linkUrl: '', linkLabel: 'Open' })).toEqual({
      linkUrl: 'Enter the web address the button opens, or clear the button label.',
    });
    expect(draftProblems({ ...base, linkUrl: 'https://example.org', linkLabel: 'Open' })).toEqual({});
  });

  it('drops the preview on any edit, and Go back returns focus to the send button', async () => {
    respond({ listAnnouncementSends: listResponse([]), previewAnnouncementEmail: PREVIEW });
    await renderLoaded();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });

    fireEvent.click(screen.getByRole('button', { name: 'Send to 42 recipients' }));
    await screen.findByRole('heading', { name: 'Send this email to 42 recipients?' });
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send to 42 recipients' })).toHaveFocus());

    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'Changed' } });
    expect(screen.queryByRole('heading', { name: 'Preview' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Send to/ })).not.toBeInTheDocument();
  });

  it('shows measured batches after one second and explains a stalled count without restarting the send', async () => {
    const pending = [];
    respond({
      listAnnouncementSends: listResponse([]),
      previewAnnouncementEmail: { ...PREVIEW, recipientCount: 400 },
      sendAnnouncementEmail: () => new Promise((resolve) => pending.push(resolve)),
    });
    await renderLoaded();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });
    fireEvent.click(screen.getByRole('button', { name: 'Send to 400 recipients' }));
    const confirm = await screen.findByRole('heading', { name: 'Send this email to 400 recipients?' });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    await act(async () => {
      fireEvent.click(within(confirm.closest('section')).getByRole('button', { name: 'Send to 400 recipients' }));
    });
    const status = screen.getByText('Sending. 0 addresses of 400 handled.');
    expect(status).toHaveAttribute('role', 'status');
    expect(screen.queryByRole('progressbar')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(999); });
    expect(screen.queryByRole('progressbar')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1); });
    const bar = screen.getByRole('progressbar', { name: status.textContent });
    expect(bar).toHaveAttribute('max', '400');
    expect(bar).toHaveAttribute('value', '0');
    expect(bar).toHaveAttribute('aria-labelledby', status.id);
    expect(bar.closest('[aria-live], [role="status"]')).toBeNull();

    const batch = { ...SENT, id: PREVIEW.sendId, status: 'sending', total: 400,
      processed: 200, counts: { sent: 180, failed: 5, skipped: 15 } };
    await act(async () => { pending.shift()({ send: batch }); });
    expect(status).toHaveTextContent('Sending. 200 addresses of 400 handled.');
    expect(bar).toHaveAttribute('value', '200');
    await act(async () => { vi.advanceTimersByTime(9999); });
    expect(status).not.toHaveTextContent('The count has not changed');
    await act(async () => { vi.advanceTimersByTime(1); });
    expect(status).toHaveTextContent('The count has not changed for ten seconds.');
    // A repeated server count does not restart the no-change clock.
    await act(async () => { pending.shift()({ send: batch }); });
    expect(status).toHaveTextContent('The count has not changed for ten seconds.');
    await act(async () => { pending.shift()({ send: { ...batch, processed: 300 } }); });
    expect(status).toHaveTextContent('Sending. 300 addresses of 400 handled.');
    expect(status).not.toHaveTextContent('The count has not changed');
    expect(bar).toHaveAttribute('value', '300');
    await act(async () => {
      pending.shift()({ send: { ...batch, status: 'sent', processed: 400, counts: { sent: 380, failed: 5, skipped: 15 } } });
    });
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(status).toBeEmptyDOMElement();
    expect(screen.getByText(/The send is complete\. Sent to 380 recipients of 400 addresses\./)).toBeInTheDocument();
    const sends = call.mock.calls.filter(([name]) => name === 'sendAnnouncementEmail');
    expect(sends).toHaveLength(4);
    expect(sends.slice(1).map(([, body]) => body)).toEqual(Array(3).fill({ sendId: PREVIEW.sendId }));
  });

  it('holds the send with the reason, and lets an Owner near the event send anyway after a warning (issue 671)', async () => {
    const blocker = 'Since Nov 25, 2026, this site sent 615 emails: 64 bounced and 0 were reported as spam. Announcement email is on hold.';
    let canSendAnyway = false;
    respond({
      listAnnouncementSends: listResponse([]),
      previewAnnouncementEmail: () => ({ ...PREVIEW, canSend: false, blocker, canSendAnyway }),
      sendAnnouncementEmail: { send: { ...SENT, id: PREVIEW.sendId, total: 42, processed: 42, counts: { sent: 42 } } },
    });
    await renderLoaded();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(blocker)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Send / })).toBeNull();

    canSendAnyway = true;
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Send anyway to 42 recipients' }));
    expect(screen.getByText(blocker)).toBeInTheDocument();
    const confirm = screen.getByRole('heading', { name: 'Send this email to 42 recipients?' }).closest('section');
    expect(within(confirm).getByText(/can stop all email from this site, sign-in codes and tickets included\. Support is told/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(within(confirm).getByRole('button', { name: 'Send anyway to 42 recipients' })); });
    expect(call.mock.calls.find(([name]) => name === 'sendAnnouncementEmail')[1].sendOverHold).toBe(true);
  });

  it('asks before the rest of a stopped send goes out over a hold (issue 671)', async () => {
    const partial = { ...SENT, id: 'send-part', status: 'sending', total: 400, processed: 200, counts: { sent: 200 } };
    respond({
      listAnnouncementSends: listResponse([partial], { canSend: false, blocker: 'On hold.', mode: null, canSendAnyway: true }),
      sendAnnouncementEmail: { send: { ...partial, status: 'sent', processed: 400, counts: { sent: 400 } } },
    });
    await renderLoaded();
    fireEvent.click(screen.getByRole('button', { name: 'Send the rest anyway' }));
    const question = screen.getByRole('region', { name: 'Send the rest of this email' });
    expect(within(question).getByText(/Support is told that you sent this one/)).toHaveFocus();
    expect(call.mock.calls.some(([name]) => name === 'sendAnnouncementEmail')).toBe(false);
    await act(async () => { fireEvent.click(within(question).getByRole('button', { name: 'Send the rest anyway' })); });
    expect(call.mock.calls.find(([name]) => name === 'sendAnnouncementEmail')[1]).toEqual({ sendId: 'send-part', sendOverHold: true });
  });

  it('starts continued progress at the saved count and clears it on error before a fresh continuation', async () => {
    const partial = { ...SENT, id: 'send-part', status: 'sending', total: 400, processed: 200, counts: { sent: 200 } };
    const pending = [];
    respond({
      listAnnouncementSends: listResponse([partial]),
      sendAnnouncementEmail: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
    });
    await renderLoaded();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue sending' })); });
    const status = screen.getByText('Sending. 200 addresses of 400 handled.');
    expect(screen.queryByRole('progressbar')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(10000); });
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '200');
    expect(status).toHaveTextContent('The count has not changed for ten seconds.');
    await act(async () => { pending.shift().reject(new Error('Connection interrupted')); });
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(status).toBeEmptyDOMElement();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue sending' })); });
    expect(status).toHaveTextContent('Sending. 200 addresses of 400 handled.');
    expect(status).not.toHaveTextContent('The count has not changed');
    expect(screen.queryByRole('progressbar')).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', '200');
    await act(async () => {
      pending.shift().resolve({ send: { ...partial, status: 'sent', processed: 400, counts: { sent: 400 } } });
    });
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(status).toBeEmptyDOMElement();
    expect(call.mock.calls.filter(([name]) => name === 'sendAnnouncementEmail').map(([, body]) => body))
      .toEqual([{ sendId: partial.id }, { sendId: partial.id }]);
  });

  it('sends a test to the signed-in address', async () => {
    respond({
      listAnnouncementSends: listResponse([]),
      previewAnnouncementEmail: PREVIEW,
      sendAnnouncementTest: { sentTo: 'staff@example.org' },
    });
    await renderLoaded();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send test' })); });
    expect(call).toHaveBeenCalledWith('sendAnnouncementTest', { draft: { subject: 'Doors open at nine', message: 'Doors open at nine.' } }, { alreadyDone: 'unconfirmed' });
    expect(showToast).toHaveBeenCalledWith('Test email sent to staff@example.org.');
    fireEvent.change(screen.getByRole('combobox', { name: 'Send the test to' }), { target: { value: 'dana@example.org' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send test' })); });
    expect(call).toHaveBeenLastCalledWith('sendAnnouncementTest', { draft: { subject: 'Doors open at nine', message: 'Doors open at nine.' }, to: 'dana@example.org' }, { alreadyDone: 'unconfirmed' });
    // Back from the confirmation, the field shows the person the test goes to, also when the list does not load.
    call.mockImplementation(async () => { throw new Error('offline'); });
    fireEvent.click(screen.getByRole('button', { name: /^Send to \d+ recipients?$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
    expect(screen.getByRole('combobox', { name: 'Send the test to' })).toHaveDisplayValue('dana@example.org');
    await screen.findByRole('option', { name: 'The other people did not load' });
    expect(screen.getByRole('combobox', { name: 'Send the test to' })).toHaveDisplayValue('dana@example.org');
  });

  it('still sends a test to the organizer when the other people do not load', async () => {
    respond({
      listAnnouncementSends: listResponse([]),
      previewAnnouncementEmail: PREVIEW,
      emailDesignSample: () => { throw new Error('offline'); },
    });
    await renderLoaded();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('option', { name: 'The other people did not load' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Send the test to' })).toHaveValue('');
  });

  it('shows the blocker and offers no send when the channel cannot send', async () => {
    const blocker = 'Announcement email needs the Postmark or console email provider.';
    respond({
      listAnnouncementSends: listResponse([], { canSend: false, blocker, mode: null }),
      previewAnnouncementEmail: { ...PREVIEW, canSend: false, blocker, receipt: null },
    });
    await renderLoaded();
    expect(screen.getByText(blocker)).toBeInTheDocument();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });
    expect(screen.getAllByText(blocker)).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /Send to/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send test' })).not.toBeInTheDocument();
  });

  it('shows a stale-preview refusal, focuses it, and drops the preview', async () => {
    const stale = Object.assign(new Error('The audience or the email changed after the preview. Preview the email again.'), {
      code: 'preview-stale', fieldErrors: [],
    });
    respond({
      listAnnouncementSends: listResponse([]),
      previewAnnouncementEmail: PREVIEW,
      sendAnnouncementEmail: () => { throw stale; },
    });
    await renderLoaded();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });
    fireEvent.click(screen.getByRole('button', { name: 'Send to 42 recipients' }));
    const confirm = await screen.findByRole('heading', { name: 'Send this email to 42 recipients?' });
    await act(async () => {
      fireEvent.click(within(confirm.closest('section')).getByRole('button', { name: 'Send to 42 recipients' }));
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Preview the email again before sending.');
    await waitFor(() => expect(alert).toHaveFocus());
    expect(screen.queryByRole('heading', { name: 'Preview' })).not.toBeInTheDocument();
  });

  it.each([
    [500, 'internal', 'Part of the send failed before it reached the email provider. Continue the send to try again.',
      'Part of the send failed before it reached the email provider. Continue the send to try again.'],
    [409, 'channel-changed', 'The announcement stream or its unsubscribe handling changed after this send started. Restore it, then continue the send.',
      'The announcement stream or its unsubscribe handling changed after this send started. Restore it, then continue the send.'],
    [500, 'unknown', 'The request could not be completed. Try again.',
      'The email action could not be confirmed. Keep this page open and contact support for help.'],
  ])('keeps safe recovery after a %s %s response and continues the same send', async (status, code, message, expected) => {
    const partial = { ...SENT, id: PREVIEW.sendId, subject: PREVIEW.subject, audience: 'registered',
      status: 'sending', total: 42, processed: 21, counts: { sent: 21 } };
    let started = false;
    let continuedBody;
    respond({
      listAnnouncementSends: () => listResponse(started ? [partial] : []),
      previewAnnouncementEmail: PREVIEW,
      sendAnnouncementEmail: (body) => {
        if (!started) {
          started = true;
          throw Object.assign(new Error(message), { status, code });
        }
        continuedBody = body;
        return { send: { ...partial, status: 'sent', processed: 42, counts: { sent: 42 } } };
      },
    });
    await renderLoaded();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });
    fireEvent.click(screen.getByRole('button', { name: 'Send to 42 recipients' }));
    const confirm = await screen.findByRole('heading', { name: 'Send this email to 42 recipients?' });
    await act(async () => {
      fireEvent.click(within(confirm.closest('section')).getByRole('button', { name: 'Send to 42 recipients' }));
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(expected);
    expect(alert).not.toHaveTextContent('This email was not sent');
    expect(screen.getByLabelText('Subject')).toHaveValue(PREVIEW.subject);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Continue sending' })); });
    await screen.findByText(/The send is complete\. Sent to 42 recipients of 42 addresses\./);
    expect(continuedBody).toEqual({ sendId: PREVIEW.sendId });
  });

  it('loads a past send into the form with Use this message, through the audited detail', async () => {
    respond({ listAnnouncementSends: listResponse(), getAnnouncementSend: { send: DETAIL } });
    await renderLoaded();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Use this message' })); });
    expect(call).toHaveBeenCalledWith('getAnnouncementSend', { id: 'send-old' });
    expect(screen.getByLabelText('Audience')).toHaveValue('speakers');
    expect(screen.getByLabelText('Subject')).toHaveValue('Speaker check-in moved');
    expect(screen.getByLabelText('Subject')).toHaveFocus();
    expect(screen.getByLabelText('Email message')).toHaveValue('Check in at the side door.');
    expect(screen.getByLabelText('Button link (optional)')).toHaveValue('https://example.org/map');
    expect(screen.getByLabelText('Button label (optional)')).toHaveValue('Open the map');
  });

  it('says when the failed address list is cut short, and where the rest are', async () => {
    const counts = { sent: 100, failed: 280, uncertain: 20 };
    const many = { ...SENT, total: 400, counts };
    const failures = Array.from({ length: 50 }, (_, n) => ({ email: `f${n}@example.org`, error: '503: Unavailable' }));
    respond({ listAnnouncementSends: listResponse([many]), getAnnouncementSend: { send: { ...DETAIL, total: 400, counts, failures } } });
    await renderLoaded();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show details' })); });
    expect(screen.getByText('Failed addresses (first 50 of 300)')).toBeInTheDocument();
    expect(screen.getByText(/The email log has every recipient message of this send\./)).toBeInTheDocument();
  });

  it('retries the failed addresses of a send as a new previewed send, once', async () => {
    const failed = { ...SENT, retryCount: 2, retriedBy: null };
    respond({
      listAnnouncementSends: listResponse([failed, { ...SENT, id: 'send-done', subject: 'Already retried', retryCount: 1, retriedBy: 'send-later' }]),
      getAnnouncementSend: { send: { ...DETAIL, retryCount: 2, retriedBy: null } },
      previewAnnouncementEmail: { ...PREVIEW, audience: 'speakers', audienceLabel: 'Speakers', recipientCount: 2, retryOf: 'send-old' },
      sendAnnouncementEmail: { send: { ...SENT, id: 'send-new-1', total: 2, processed: 2, counts: { sent: 2 }, failures: [], retryOf: 'send-old' } },
    });
    await renderLoaded();
    // One retry per send: the row that was retried offers none.
    expect(screen.getAllByRole('button', { name: /Retry .* failed addresses?/ })).toHaveLength(1);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry 2 failed addresses' })); });
    expect(screen.getByLabelText('Subject')).toHaveValue('Speaker check-in moved');
    expect(screen.getByLabelText('Subject')).toHaveFocus();
    expect(screen.getByText('This email goes only to the 2 addresses that failed in "Speaker check-in moved".')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });
    expect(call).toHaveBeenCalledWith('previewAnnouncementEmail', {
      draft: { subject: 'Speaker check-in moved', message: 'Check in at the side door.', linkUrl: 'https://example.org/map', linkLabel: 'Open the map' },
      audience: 'speakers',
      retryOf: 'send-old',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send to 2 recipients' }));
    const confirm = await screen.findByRole('heading', { name: 'Send this email to 2 recipients?' });
    await act(async () => {
      fireEvent.click(within(confirm.closest('section')).getByRole('button', { name: 'Send to 2 recipients' }));
    });
    await screen.findByText(/The send is complete/);
    const [, body] = call.mock.calls.find(([name]) => name === 'sendAnnouncementEmail');
    expect(body).toMatchObject({ sendId: 'send-new-1', audience: 'speakers', retryOf: 'send-old' });
    expect(screen.queryByText(/This email goes only to/)).not.toBeInTheDocument();
  });

  it('drops a retry when staff pick another audience or cancel it', async () => {
    respond({
      listAnnouncementSends: listResponse([{ ...SENT, retryCount: 1, retriedBy: null }]),
      getAnnouncementSend: { send: DETAIL },
      previewAnnouncementEmail: PREVIEW,
    });
    await renderLoaded();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry 1 failed address' })); });
    fireEvent.click(screen.getByRole('button', { name: 'Send to the whole audience instead' }));
    expect(screen.queryByText(/This email goes only to/)).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry 1 failed address' })); });
    fireEvent.change(screen.getByLabelText('Audience'), { target: { value: 'registered' } });
    expect(screen.queryByText(/This email goes only to/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });
    expect(call.mock.calls.find(([name]) => name === 'previewAnnouncementEmail')[1]).not.toHaveProperty('retryOf');
  });

  it('says that a message was already sent, and sends a second copy only from its own question', async () => {
    respond({
      listAnnouncementSends: listResponse(),
      previewAnnouncementEmail: {
        ...PREVIEW,
        alreadySent: { count: 40, at: Date.parse('2026-12-22T19:05:00Z'), by: 'staff@example.org', key: 'c'.repeat(32) },
      },
      sendAnnouncementEmail: () => { throw Object.assign(new Error('This message was already sent to 42 people on this list.'), { code: 'already-sent', status: 409 }); },
    });
    await renderLoaded();
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByText(/^This message was already sent to 40 of these 42 people, last on Dec 22, 2026.*, by staff@example\.org\. If you send it again, they get a second copy\.$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send to 42 recipients' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send again to 42 recipients' }));
    const confirm = await screen.findByRole('heading', { name: 'Send this email again to 42 recipients?' });
    const region = confirm.closest('section');
    expect(within(region).getByText(/^40 people were already sent this message, last on Dec 22, 2026.*\. They get a second copy\. A sent email cannot be recalled\.$/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(within(region).getByRole('button', { name: 'Send again to 42 recipients' })); });
    expect(call.mock.calls.find(([name]) => name === 'sendAnnouncementEmail')[1].sendAgain).toBe('c'.repeat(32));
    // Somebody else sent it in the meantime: the old preview is gone, the text stays.
    expect(await screen.findByText(/already sent to 42 people on this list/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Preview' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Subject')).toHaveValue('Doors open at nine');
  });

  it('continues a send that stopped part way', async () => {
    const partial = { ...SENT, id: 'send-part', status: 'sending', total: 400, processed: 200, counts: { sent: 200 }, failures: [] };
    let calls = 0;
    respond({
      listAnnouncementSends: () => listResponse(calls === 0 ? [partial] : [{ ...partial, status: 'sent', processed: 400, counts: { sent: 400 } }]),
      sendAnnouncementEmail: () => {
        calls += 1;
        return { send: { ...partial, status: 'sent', processed: 400, counts: { sent: 400 } } };
      },
    });
    await renderLoaded();
    expect(screen.getByText('Sent to 200 recipients of 400 addresses. 200 addresses are still to send.')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Continue sending' })); });
    expect(call).toHaveBeenCalledWith('sendAnnouncementEmail', { sendId: 'send-part' });
    await screen.findByText(/The send is complete/);
  });

  it('marks a scheduled reminder send, offers no continue for it, and names a stopped send', async () => {
    const scheduled = {
      ...SENT,
      id: 'reminder-attendees-2026-12-01-7d',
      status: 'sending',
      audience: 'registered',
      audienceLabel: 'Registered attendees',
      subject: 'Your event is 7 days away',
      total: 400,
      processed: 200,
      counts: { sent: 200 },
      failures: [],
      createdBy: null,
      scheduled: true,
    };
    const stopped = { ...scheduled, id: 'reminder-attendees-2026-12-01-1d', status: 'stopped', subject: 'Your event is 1 day away' };
    respond({ listAnnouncementSends: listResponse([scheduled, stopped]) });
    await renderLoaded();
    const rows = screen.getAllByRole('listitem').filter((row) => within(row).queryByText(/Your event is/));
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText(/Scheduled attendee reminder/)).toBeInTheDocument();
    expect(within(rows[0]).getByText(/Remaining reminders are scheduled for daytime hours\./)).toBeInTheDocument();
    expect(within(rows[0]).queryByRole('button', { name: 'Continue sending' })).toBeNull();
    expect(within(rows[1]).getByText('Stopped')).toBeInTheDocument();
    expect(within(rows[1]).getByText(/200 addresses were not sent\./)).toBeInTheDocument();
  });

  it.each([
    [{ removed: true, provider: 'removed' }, /^This address gets announcement email again\.$/, ''],
    [{ removed: false, provider: 'none' }, /^This address was not unsubscribed\. Nothing changed\.$/, 'back@example.org'],
    [{ removed: false, provider: 'refused' }, /^This address was not restored\. The email service blocks it/, 'back@example.org'],
    [{ removed: false, provider: 'newer' }, /the person unsubscribed again just now\.$/, 'back@example.org'],
    [{ removed: false, provider: 'unknown' }, /^This address was not restored, because the email service gave no clear answer/, 'back@example.org'],
  ])('restores an unsubscribed address only after a second press: %j', async (answer, words, left) => {
    respond({ listAnnouncementSends: listResponse([]), removeEmailSuppression: answer });
    await renderLoaded();
    const field = screen.getByRole('textbox', { name: 'Restore an unsubscribed address' });
    fireEvent.change(field, { target: { value: 'back@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Restore address' }));
    expect(screen.getByRole('heading', { name: 'Send announcements to back@example.org again?' })).toHaveFocus();
    expect(call).not.toHaveBeenCalledWith('removeEmailSuppression', expect.anything(), expect.anything());
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Restore this address' })); });
    expect(call).toHaveBeenCalledWith('removeEmailSuppression', { email: 'back@example.org' }, { alreadyDone: 'unconfirmed' });
    expect(showToast.mock.lastCall[0]).toMatch(words);
    expect(field).toHaveValue(left);
    expect(screen.getByRole('button', { name: 'Restore address' })).toHaveFocus();
  });

  it('states every count it has and nothing it does not', () => {
    expect(countsSentence({ status: 'sent', total: 1, processed: 1, counts: { sent: 1 } }))
      .toBe('Sent to 1 recipient of 1 address.');
    expect(countsSentence({ status: 'sent', total: 5, processed: 5, counts: { sent: 1, uncertain: 1, skipped: 2, suppressed: 1 } }))
      .toBe('Sent to 1 recipient of 5 addresses. 1 message has an unknown result. 2 recipients were already handled. 1 address unsubscribed during the send.');
  });
});

// --- Saved messages (issue #496) ---------------------------------------------

const SAVED = [
  { id: 'msg-aaaa-1111', name: 'Weekly note', subject: 'This week', updatedAt: Date.UTC(2026, 9, 2, 9, 0) },
  { id: 'msg-bbbb-2222', name: 'Weekly note', subject: 'Last week', updatedAt: Date.UTC(2026, 9, 1, 9, 0) },
];
const LOADED = {
  id: 'msg-aaaa-1111',
  name: 'Weekly note',
  updatedAt: SAVED[0].updatedAt,
  draft: { subject: 'This week', message: 'Doors open at nine.', linkUrl: 'https://example.org/schedule', linkLabel: 'Read the schedule' },
};

/** A store the mocked endpoint keeps, so a save or rename shows in the list. */
function savedStore(initial = SAVED) {
  let messages = initial.map((m) => ({ ...m }));
  return (body) => {
    if (body.action === 'list') return { messages, max: 100 };
    if (body.action === 'load') return { message: { ...LOADED, id: body.id } };
    if (body.action === 'save') {
      const saved = { id: body.id ?? 'msg-new-0001', name: body.name, subject: body.draft.subject, updatedAt: Date.UTC(2026, 9, 3, 9, 0) };
      messages = [saved, ...messages.filter((m) => m.id !== saved.id)];
      return { message: saved };
    }
    if (body.action === 'rename') {
      messages = messages.map((m) => (m.id === body.id ? { ...m, name: body.name } : m));
      return { message: messages.find((m) => m.id === body.id) };
    }
    if (body.action === 'remove') {
      messages = messages.filter((m) => m.id !== body.id);
      return { removed: body.id };
    }
    throw new Error(`unexpected action ${body.action}`);
  };
}

const savedPanel = () => screen.getByRole('heading', { level: 2, name: 'Saved messages' }).closest('section');
const savedRow = (subject) => within(savedPanel()).getByText(subject).closest('li');
const actionsOf = (name) => call.mock.calls.filter(([n, body]) => n === 'announcementMessages' && body.action === name);

describe('AnnouncementEmailComposer saved messages', () => {
  beforeEach(() => {
    call.mockReset();
    showToast.mockReset();
  });

  it('lists saved messages with their names and when each changed, and says when there are none', async () => {
    respond({ listAnnouncementSends: listResponse([]), announcementMessages: savedStore() });
    await renderLoaded();
    await within(savedPanel()).findByText('This week');
    // Two messages may share a name; the time tells them apart.
    expect(within(savedPanel()).getAllByText('Weekly note')).toHaveLength(2);
    expect(within(savedRow('This week')).getByText(/Changed Oct 2, 2026, 9:00 AM UTC/)).toBeInTheDocument();
    expect(within(savedRow('Last week')).getByText(/Changed Oct 1, 2026, 9:00 AM UTC/)).toBeInTheDocument();
  });

  it('shows the empty state with no saved messages', async () => {
    respond({ listAnnouncementSends: listResponse([]), announcementMessages: savedStore([]) });
    await renderLoaded();
    expect(await within(savedPanel()).findByText('No saved messages yet. Write a message, name it, then save it.')).toBeInTheDocument();
  });

  it('saves the draft as a new message under a name, and sends nothing', async () => {
    respond({ listAnnouncementSends: listResponse([]), announcementMessages: savedStore([]) });
    await renderLoaded();
    fillDraft();
    fireEvent.change(screen.getByLabelText('Name for this message'), { target: { value: 'Doors note' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save new message' })); });
    expect(actionsOf('save')[0][1]).toEqual({
      action: 'save',
      name: 'Doors note',
      draft: { subject: 'Doors open at nine', message: 'Doors open at nine.' },
    });
    expect(await within(savedPanel()).findByText('Doors note')).toBeInTheDocument();
    expect(showToast).toHaveBeenCalledWith('Saved "Doors note".');
    expect(call.mock.calls.some(([name]) => /^(previewAnnouncementEmail|sendAnnouncement)/.test(name))).toBe(false);
  });

  it('loads a saved message into an empty draft, keeps the audience, and focuses the subject', async () => {
    respond({ listAnnouncementSends: listResponse([]), announcementMessages: savedStore() });
    await renderLoaded();
    fireEvent.change(screen.getByLabelText('Audience'), { target: { value: 'speakers' } });
    await within(savedPanel()).findByText('This week');
    await act(async () => { fireEvent.click(within(savedRow('This week')).getByRole('button', { name: 'Load' })); });
    expect(actionsOf('load')[0][1]).toEqual({ action: 'load', id: 'msg-aaaa-1111' });
    expect(screen.getByLabelText('Subject')).toHaveValue('This week');
    expect(screen.getByLabelText('Email message')).toHaveValue('Doors open at nine.');
    expect(screen.getByLabelText('Button link (optional)')).toHaveValue('https://example.org/schedule');
    expect(screen.getByLabelText('Audience')).toHaveValue('speakers');
    await waitFor(() => expect(screen.getByLabelText('Subject')).toHaveFocus());
    expect(screen.getByText('Using “Weekly note”. Save changes to update the saved message.')).toBeInTheDocument();
  });

  it('asks before it replaces a draft with edits; cancel keeps the draft, replace drops the preview', async () => {
    respond({ listAnnouncementSends: listResponse([]), previewAnnouncementEmail: PREVIEW, announcementMessages: savedStore() });
    await renderLoaded();
    await within(savedPanel()).findByText('This week');
    fillDraft();
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Preview' });

    const load = within(savedRow('This week')).getByRole('button', { name: 'Load' });
    fireEvent.click(load);
    const ask = await screen.findByRole('heading', { name: 'Replace your draft with "Weekly note"?' });
    await waitFor(() => expect(ask).toHaveFocus());
    expect(actionsOf('load')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Keep my draft' }));
    expect(screen.queryByRole('heading', { name: /Replace your draft/ })).toBeNull();
    expect(screen.getByLabelText('Subject')).toHaveValue('Doors open at nine');
    expect(screen.getByRole('heading', { name: 'Preview' })).toBeInTheDocument();
    await waitFor(() => expect(within(savedRow('This week')).getByRole('button', { name: 'Load' })).toHaveFocus());

    fireEvent.click(within(savedRow('This week')).getByRole('button', { name: 'Load' }));
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: 'Replace draft' })); });
    expect(screen.getByLabelText('Subject')).toHaveValue('This week');
    // The old preview and its confirmation are gone; nothing was sent.
    expect(screen.queryByRole('heading', { name: 'Preview' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Send to/ })).toBeNull();
    expect(call.mock.calls.filter(([name]) => name === 'sendAnnouncementEmail')).toHaveLength(0);
  });

  it('asks before a load when a loaded message was cleared: an empty form is still a change', async () => {
    respond({ listAnnouncementSends: listResponse([]), announcementMessages: savedStore() });
    await renderLoaded();
    await within(savedPanel()).findByText('This week');
    await act(async () => { fireEvent.click(within(savedRow('This week')).getByRole('button', { name: 'Load' })); });
    for (const label of ['Subject', 'Email message', 'Button link (optional)', 'Button label (optional)']) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: '' } });
    }
    fireEvent.click(within(savedRow('Last week')).getByRole('button', { name: 'Load' }));
    expect(await screen.findByRole('heading', { name: 'Replace your draft with "Weekly note"?' })).toBeInTheDocument();
    expect(actionsOf('load')).toHaveLength(1);
  });

  it('updates the loaded message by its id, and renames one of two with the same name', async () => {
    respond({ listAnnouncementSends: listResponse([]), announcementMessages: savedStore() });
    await renderLoaded();
    await within(savedPanel()).findByText('This week');
    await act(async () => { fireEvent.click(within(savedRow('This week')).getByRole('button', { name: 'Load' })); });
    fireEvent.change(screen.getByLabelText('Subject'), { target: { value: 'This week, changed' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    expect(actionsOf('save')[0][1]).toMatchObject({ action: 'save', id: 'msg-aaaa-1111', name: 'Weekly note' });
    expect(actionsOf('save')[0][1].draft.subject).toBe('This week, changed');

    const other = savedRow('Last week');
    fireEvent.click(within(other).getByRole('button', { name: 'Rename' }));
    const field = within(savedRow('Last week')).getByLabelText('New name');
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveValue('Weekly note');
    fireEvent.change(field, { target: { value: 'Old weekly note' } });
    await act(async () => { fireEvent.click(within(savedRow('Last week')).getByRole('button', { name: 'Save name' })); });
    expect(actionsOf('rename')[0][1]).toEqual({ action: 'rename', id: 'msg-bbbb-2222', name: 'Old weekly note' });
    expect(within(savedRow('Last week')).getByText('Old weekly note')).toBeInTheDocument();
    await waitFor(() => expect(within(savedRow('Last week')).getByRole('button', { name: 'Rename' })).toHaveFocus());
  });

  it('after an update that kept someone else\'s change, keeps the typed text and says how to see theirs', async () => {
    const store = savedStore();
    let saved = false;
    respond({
      listAnnouncementSends: listResponse([]),
      announcementMessages: (body) => {
        if (body.action === 'save') saved = true;
        if (body.action === 'load' && saved) {
          return { message: { ...LOADED, name: 'Weekly note, renamed', draft: { ...LOADED.draft, subject: 'Their subject' } } };
        }
        return store(body);
      },
    });
    await renderLoaded();
    await within(savedPanel()).findByText('This week');
    await act(async () => { fireEvent.click(within(savedRow('This week')).getByRole('button', { name: 'Load' })); });
    fireEvent.change(screen.getByLabelText('Name for this message'), { target: { value: 'Weekly note, renamed' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save changes' })); });
    expect(actionsOf('load').at(-1)[1]).toEqual({ action: 'load', id: 'msg-aaaa-1111' });
    // The composer is not replaced under someone who may still be typing.
    expect(screen.getByLabelText('Subject')).not.toHaveValue('Their subject');
    expect(showToast).toHaveBeenCalledWith('Saved "Weekly note, renamed". Someone else\'s change to another part of it was kept. Load it again to see the whole message.');
    // The draft differs from the stored message, so it stays unsaved.
    fireEvent.click(within(savedRow('Last week')).getByRole('button', { name: 'Load' }));
    expect(await screen.findByRole('heading', { name: /^Replace your draft with/ })).toBeInTheDocument();
  });

  it('removes a saved message after a confirmation, and the loaded copy stays in the form', async () => {
    respond({ listAnnouncementSends: listResponse([]), announcementMessages: savedStore() });
    await renderLoaded();
    await within(savedPanel()).findByText('This week');
    await act(async () => { fireEvent.click(within(savedRow('This week')).getByRole('button', { name: 'Load' })); });
    fireEvent.click(within(savedRow('This week')).getByRole('button', { name: 'Remove Weekly note' }));
    await act(async () => { fireEvent.click(within(savedPanel()).getByRole('button', { name: 'Remove "Weekly note"' })); });
    expect(actionsOf('remove')[0][1]).toEqual({ action: 'remove', id: 'msg-aaaa-1111' });
    expect(within(savedPanel()).queryByText('This week')).toBeNull();
    expect(screen.getByLabelText('Subject')).toHaveValue('This week');
    // The copy has no saved message to update any more.
    expect(screen.queryByRole('button', { name: /^Update "/ })).toBeNull();
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'Saved messages' })).toHaveFocus());
  });

  it('does not store a new message twice after a lost answer', async () => {
    const lost = Object.assign(new Error('lost'), { code: 'unconfirmed', status: 0 });
    respond({
      listAnnouncementSends: listResponse([]),
      announcementMessages: (body) => { if (body.action === 'save') throw lost; return savedStore([])(body); },
    });
    await renderLoaded();
    fillDraft();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save new message' })); });
    expect(within(savedPanel()).getByText(/copy your text, then reload this page and start again/)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save new message' })); });
    expect(call.mock.calls.filter(([, body]) => body?.action === 'save')).toHaveLength(1);
  });

  it('shows a refusal from the server next to the save', async () => {
    const refused = Object.assign(new Error('Invalid message: name: must contain text'), {
      code: 'bad-request', fieldErrors: [{ field: 'name', message: 'must contain text' }],
    });
    respond({
      listAnnouncementSends: listResponse([]),
      announcementMessages: (body) => { if (body.action === 'save') throw refused; return savedStore([])(body); },
    });
    await renderLoaded();
    fillDraft();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save new message' })); });
    const alert = within(savedPanel()).getByRole('alert');
    expect(alert).toHaveTextContent('The message could not be saved. Check the message and try again.');
  });
});

describe('AnnouncementEmailComposer Spanish version', () => {
  beforeEach(() => {
    call.mockReset();
    showToast.mockReset();
    site.eventConfig = { timezone: 'UTC', contentLanguages: { default: 'en', available: ['en', 'es'] } };
  });
  afterEach(() => { site.eventConfig = { timezone: 'UTC' }; });

  it('shows the Spanish fields only on a bilingual site', async () => {
    site.eventConfig = { timezone: 'UTC' };
    respond({ listAnnouncementSends: listResponse([]) });
    await renderLoaded();
    expect(screen.queryByLabelText('Spanish subject')).toBeNull();
  });

  it('refuses half a Spanish version before any request, then sends both halves with the preview', async () => {
    const previews = [];
    respond({
      listAnnouncementSends: listResponse([]),
      previewAnnouncementEmail: (body) => {
        previews.push(body);
        return { ...PREVIEW, spanish: { recipientCount: 3, subject: 'Las puertas abren a las nueve', html: '<html lang="es"><body><p>Trae tu gafete.</p></body></html>', text: 'Trae tu gafete.' } };
      },
    });
    await renderLoaded();
    expect(screen.getByRole('group', { name: 'Spanish version (optional)' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Spanish button label')).toBeNull();
    fillDraft();
    fireEvent.change(screen.getByLabelText('Spanish subject'), { target: { value: 'Las puertas abren a las nueve' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByLabelText('Spanish message')).toHaveAccessibleDescription(expect.stringContaining('Write the Spanish message, or clear the Spanish subject.'));
    expect(previews).toHaveLength(0);

    fireEvent.change(screen.getByLabelText('Spanish message'), { target: { value: 'Trae tu gafete.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    await screen.findByRole('heading', { name: 'Spanish version' });
    expect(previews[0].draft).toEqual({
      subject: 'Doors open at nine', message: 'Doors open at nine.',
      spanishSubject: 'Las puertas abren a las nueve', spanishMessage: 'Trae tu gafete.',
    });
    expect(screen.getByText('3 recipients use the site in Spanish and get the Spanish version. Everyone else gets the English version.')).toBeInTheDocument();
  });

  it('asks for the Spanish button words when the email has a button', async () => {
    respond({ listAnnouncementSends: listResponse([]) });
    await renderLoaded();
    fillDraft();
    fireEvent.change(screen.getByLabelText('Button link (optional)'), { target: { value: 'https://example.org/schedule' } });
    fireEvent.change(screen.getByLabelText('Button label (optional)'), { target: { value: 'Read the schedule' } });
    fireEvent.change(screen.getByLabelText('Spanish subject'), { target: { value: 'Asunto' } });
    fireEvent.change(screen.getByLabelText('Spanish message'), { target: { value: 'Mensaje' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByLabelText('Spanish button label')).toHaveAccessibleDescription(expect.stringContaining('Write the button label in Spanish.'));
    expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Write the button label in Spanish.' })).toBeInTheDocument();
  });
});
