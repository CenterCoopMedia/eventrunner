// The speaker email wording page (functions/src/speakers/mailTemplates.cjs).
// Mocks adminApi directly, as AdminSpeakerReminders.test.jsx does: the
// endpoint is the only data source, and every preview renders on the server.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { AdminApiError } from '../adminApi.js';

const callMock = vi.fn();
vi.mock('../adminApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useAdminApi: () => callMock,
}));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig: { timezone: 'UTC' } }),
}));

import AdminSpeakerMail from './AdminSpeakerMail.jsx';

const INVITE = {
  id: 'speaker.invite',
  shipped: { subject: 'You are invited to speak at {{event_name}}', html: '<p>{{invite_url}}</p>', text: '{{invite_url}}' },
  saved: null,
  savedErrors: [],
  editor: {
    kind: 'plain',
    fields: {
      subject: 'You are invited to speak at {{event_name}}',
      greeting: 'Hi {{speaker_name}},',
      invitation: 'You are invited to take part in {{event_name}}.',
      signInInstructions: 'Sign in to connect this invitation to your account.',
      buttonLabel: 'Accept your invitation',
      backupLinkInstructions: 'If the button does not work, paste this address into your browser:',
      contactInstructions: 'Questions? Write to',
    },
  },
  tokens: ['speaker_name', 'invite_url', 'invite_type', 'admin_contact_email'],
  globalTokens: ['event_name'],
  requiredTokens: ['invite_url'],
};
const ACCEPTED = {
  id: 'speaker.accepted',
  shipped: { subject: 'You are confirmed for {{event_name}}', html: '<p>{{profile_wizard_url}}</p>', text: '{{profile_wizard_url}}' },
  saved: null,
  savedErrors: [],
  editor: {
    kind: 'plain',
    fields: {
      subject: 'You are confirmed for {{event_name}}',
      greeting: 'Hi {{speaker_name}},',
      confirmation: 'Your place is confirmed.',
      profileInstructions: 'Write your speaker profile:',
      buttonLabel: 'Write your speaker profile',
      reviewNote: 'An organizer reviews it before publication.',
    },
  },
  tokens: ['speaker_name', 'profile_wizard_url', 'deadline'],
  globalTokens: ['event_name'],
  requiredTokens: ['profile_wizard_url'],
};

function saved(entry, fields) {
  return {
    ...entry,
    saved: { ...entry.shipped, subject: fields.subject, updatedAt: '2026-10-20T12:00:00.000Z', updatedBy: 'staff@example.test' },
    editor: { kind: 'plain', fields: { ...entry.editor.fields, ...fields } },
  };
}

function serve(handlers = {}) {
  callMock.mockImplementation((name, body) => {
    expect(name).toBe('speakerMailTemplates');
    const answer = handlers[body.action];
    if (typeof answer === 'function') return Promise.resolve().then(() => answer(body));
    if (answer instanceof Error) return Promise.reject(answer);
    if (answer) return Promise.resolve(answer);
    if (body.action === 'templates') return Promise.resolve({ templates: [INVITE, ACCEPTED] });
    return Promise.reject(new Error(`unexpected ${body.action}`));
  });
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AdminSpeakerMail />
    </MemoryRouter>,
  );
}

async function invitationForm() {
  return within(await screen.findByRole('form', { name: 'Invitation wording' }));
}

beforeEach(() => {
  callMock.mockReset();
});

describe('speaker email wording', () => {
  it('shows both messages with labelled fields, their tokens, and the shipped state', async () => {
    serve();
    renderPage();
    const invite = await invitationForm();
    expect(invite.getByLabelText('Subject')).toHaveValue(INVITE.shipped.subject);
    expect(invite.getByLabelText('Greeting')).toHaveValue(INVITE.editor.fields.greeting);
    expect(invite.getByLabelText('Button label')).toHaveValue(INVITE.editor.fields.buttonLabel);
    expect(invite.queryByLabelText('HTML body')).toBeNull();
    expect(invite.queryByLabelText('Plain text body')).toBeNull();
    expect(invite.getByText('The shipped wording is in use.')).toBeInTheDocument();
    expect(invite.getByText('{{speaker_name}} {{invite_url}} {{invite_type}} {{admin_contact_email}}')).toBeInTheDocument();
    expect(invite.queryByRole('button', { name: 'Use the shipped wording' })).toBeNull();
    const accepted = within(screen.getByRole('form', { name: 'Acceptance confirmation wording' }));
    expect(accepted.getByLabelText('Subject')).toHaveValue(ACCEPTED.shipped.subject);
  });

  it('lists the refused field at the top of the form, linked to the field (issue 2551)', async () => {
    serve({
      saveTemplate: new AdminApiError({ code: 'bad-request', status: 400, message: 'invitation: unknown token {{nope}}' }),
    });
    renderPage();
    const invite = await invitationForm();
    fireEvent.change(invite.getByLabelText('Invitation'), { target: { value: 'Join us {{nope}}' } });
    fireEvent.click(invite.getByRole('button', { name: 'Save wording' }));
    const link = await invite.findByRole('button', { name: 'Invitation: unknown token {{nope}}' });
    // One alert announces the refusal; the notice beside the buttons stays quiet.
    expect(invite.getAllByRole('alert')).toHaveLength(1);
    expect(invite.getByRole('alert')).toHaveTextContent('This was not saved');
    invite.getByLabelText('Subject').focus();
    fireEvent.click(link);
    expect(invite.getByLabelText('Invitation')).toHaveFocus();
  });

  it('lists the field that a refused preview names, linked to the field (issue 2622)', async () => {
    serve({ preview: new AdminApiError({ code: 'bad-request', status: 400, message: 'invitation: unknown token {{nope}}' }) });
    renderPage();
    const invite = await invitationForm();
    fireEvent.change(invite.getByLabelText('Invitation'), { target: { value: 'Join us {{nope}}' } });
    fireEvent.click(invite.getByRole('button', { name: 'Preview' }));
    const link = await invite.findByRole('button', { name: 'Invitation: unknown token {{nope}}' });
    expect(invite.getByRole('alert')).toHaveTextContent('The preview was not prepared');
    invite.getByLabelText('Subject').focus();
    fireEvent.click(link);
    expect(invite.getByLabelText('Invitation')).toHaveFocus();
  });

  it('marks the field the server refused for an unknown token, moves focus there, and stores nothing', async () => {
    serve({
      saveTemplate: new AdminApiError({ code: 'bad-request', status: 400, message: 'invitation: unknown token {{nope}}' }),
    });
    renderPage();
    const invite = await invitationForm();
    fireEvent.change(invite.getByLabelText('Invitation'), { target: { value: 'Join us at {{event_name}} {{nope}}' } });
    fireEvent.click(invite.getByRole('button', { name: 'Save wording' }));
    expect(await invite.findByRole('alert')).toHaveTextContent('Invitation: unknown token {{nope}}');
    const field = invite.getByLabelText('Invitation');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(field).toHaveFocus());
    expect(callMock).toHaveBeenCalledWith('speakerMailTemplates', {
      action: 'saveTemplate',
      templateId: 'speaker.invite',
      fields: { ...INVITE.editor.fields, invitation: 'Join us at {{event_name}} {{nope}}' },
      expected: { fields: INVITE.editor.fields },
    });
  });

  it('sends the wording as opened and keeps the typing when someone else changed it', async () => {
    const theirs = saved(INVITE, { greeting: 'Hello {{speaker_name}},' });
    let reads = 0;
    serve({
      saveTemplate: new AdminApiError({ code: 'edit-conflict', status: 409, message: 'Someone else changed this.', conflict: { fields: ['greeting'] } }),
      templates: () => { reads += 1; return { templates: [reads === 1 ? INVITE : theirs, ACCEPTED] }; },
    });
    renderPage();
    const invite = await invitationForm();
    fireEvent.change(invite.getByLabelText('Greeting'), { target: { value: 'Dear {{speaker_name}},' } });
    fireEvent.click(invite.getByRole('button', { name: 'Save wording' }));
    expect(await invite.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(callMock.mock.calls.find(([, body]) => body.action === 'saveTemplate')[1].expected).toEqual({ fields: INVITE.editor.fields });
    expect(invite.getByLabelText('Greeting')).toHaveValue('Dear {{speaker_name}},');
    await waitFor(() => expect(reads).toBe(2));
    fireEvent.click(invite.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(invite.getByLabelText('Greeting')).toHaveValue('Hello {{speaker_name}},');
  });

  it('retries a failed read of their wording, then saves mine over only the refused field', async () => {
    const theirs = saved(INVITE, { greeting: 'Hello {{speaker_name}},', subject: 'Their subject' });
    let reads = 0;
    let saves = 0;
    serve({
      saveTemplate: (body) => {
        saves += 1;
        if (saves === 1) throw new AdminApiError({ code: 'edit-conflict', status: 409, message: 'Someone else changed this.', conflict: { fields: ['greeting'] } });
        return { template: saved(INVITE, body.fields) };
      },
      templates: () => {
        reads += 1;
        if (reads === 2) throw new Error('offline');
        return { templates: [reads === 1 ? INVITE : theirs, ACCEPTED] };
      },
    });
    renderPage();
    const invite = await invitationForm();
    fireEvent.change(invite.getByLabelText('Greeting'), { target: { value: 'Dear {{speaker_name}},' } });
    fireEvent.click(invite.getByRole('button', { name: 'Save wording' }));
    await invite.findByText(/Their version could not be read/);
    expect(invite.getByRole('button', { name: 'Discard mine and load theirs' })).toBeDisabled();
    fireEvent.click(invite.getByRole('button', { name: 'Try again' }));
    fireEvent.click(invite.getByText('See their version'));
    await waitFor(() => expect(invite.getByRole('button', { name: 'Save mine anyway' })).toBeEnabled());
    await act(async () => { fireEvent.click(invite.getByRole('button', { name: 'Save mine anyway' })); });
    const retry = callMock.mock.calls.filter(([, body]) => body.action === 'saveTemplate')[1][1];
    expect(retry.fields.greeting).toBe('Dear {{speaker_name}},');
    // The refused field is compared with theirs; the subject this editor left alone keeps its opened value.
    expect(retry.expected.fields).toEqual({ ...INVITE.editor.fields, greeting: 'Hello {{speaker_name}},' });
  });

  it('saves the wording, says the next email uses it, and offers the shipped wording back', async () => {
    serve({
      saveTemplate: (body) => ({ template: saved(INVITE, body.fields) }),
      resetTemplate: { template: INVITE },
    });
    renderPage();
    const invite = await invitationForm();
    fireEvent.change(invite.getByLabelText('Subject'), { target: { value: 'Join us at {{event_name}}' } });
    expect(invite.getByText(/The form has changes that are not saved\./)).toBeInTheDocument();
    fireEvent.click(invite.getByRole('button', { name: 'Save wording' }));
    expect(await invite.findByRole('status')).toHaveTextContent('Invitation wording saved. The next email uses it.');
    expect(invite.getByText(/Saved wording is in use, last changed Oct 20, 2026, 12:00 PM \(UTC\) by staff@example\.test\./)).toBeInTheDocument();
    expect(invite.getByLabelText('Subject')).toHaveValue('Join us at {{event_name}}');

    fireEvent.click(invite.getByRole('button', { name: 'Use the shipped wording' }));
    const confirm = invite.getByRole('region', { name: 'Use the shipped invitation wording' });
    expect(confirm).toHaveTextContent('The saved wording is deleted and every later invitation email uses the shipped wording.');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Delete the saved wording' }));
    expect(await invite.findByText('Invitation uses the shipped wording again.')).toBeInTheDocument();
    expect(invite.getByLabelText('Subject')).toHaveValue(INVITE.shipped.subject);
    expect(callMock).toHaveBeenCalledWith('speakerMailTemplates', { action: 'resetTemplate', templateId: 'speaker.invite' });
  });

  it('keeps the submitted fields fixed while a save is in flight', async () => {
    let finish;
    serve({ saveTemplate: () => new Promise((resolve) => { finish = resolve; }) });
    renderPage();
    const invite = await invitationForm();
    const subject = invite.getByLabelText('Subject');
    fireEvent.change(subject, { target: { value: 'Join {{event_name}}' } });
    fireEvent.click(invite.getByRole('button', { name: 'Save wording' }));
    await waitFor(() => expect(subject).toBeDisabled());
    await act(async () => finish({ template: saved(INVITE, { subject: 'Join {{event_name}}' }) }));
    expect(subject).not.toBeDisabled();
    expect(subject).toHaveValue('Join {{event_name}}');
  });

  it('previews the form wording with the exact subject, html and text the server rendered', async () => {
    serve({
      preview: (body) => ({
        preview: {
          id: body.templateId,
          source: 'draft',
          usedFallback: false,
          problems: [],
          warnings: [],
          subject: 'Join us at Example Event',
          html: '<p>Dear Sample Speaker</p>',
          text: 'Dear Sample Speaker\n\n--\nExample Org',
        },
      }),
    });
    renderPage();
    const invite = await invitationForm();
    fireEvent.change(invite.getByLabelText('Subject'), { target: { value: 'Join us at {{event_name}}' } });
    fireEvent.click(invite.getByRole('button', { name: 'Preview' }));
    const region = await screen.findByRole('region', { name: 'Invitation preview' });
    expect(within(region).getByTestId('mail-preview-subject')).toHaveTextContent('Join us at Example Event');
    expect(within(region).getByText('The wording in the form, not saved')).toBeInTheDocument();
    expect(within(region).getByTestId('mail-preview-text').textContent).toBe('Dear Sample Speaker\n\n--\nExample Org');
    expect(within(region).getByTitle('Invitation preview, HTML version')).toHaveAttribute('sandbox', '');
    expect(invite.getByRole('status')).toHaveTextContent('Preview ready. It shows the wording in the form, not saved.');
    expect(callMock).toHaveBeenCalledWith('speakerMailTemplates', {
      action: 'preview',
      templateId: 'speaker.invite',
      fields: { ...INVITE.editor.fields, subject: 'Join us at {{event_name}}' },
    });

    // A change to the words clears a preview of other words.
    fireEvent.change(invite.getByLabelText('Subject'), { target: { value: 'Other' } });
    expect(screen.queryByRole('region', { name: 'Invitation preview' })).toBeNull();
  });

  it('previews unchanged words as the wording in use, without sending them', async () => {
    serve({
      templates: { templates: [saved(INVITE, { subject: 'Saved {{event_name}}' }), ACCEPTED] },
      preview: {
        preview: {
          id: 'speaker.invite', source: 'saved', usedFallback: false, problems: [], warnings: [],
          subject: 'Saved Example Event', html: '<p>x</p>', text: 'x',
        },
      },
    });
    renderPage();
    const invite = await invitationForm();
    fireEvent.click(invite.getByRole('button', { name: 'Preview' }));
    const region = await screen.findByRole('region', { name: 'Invitation preview' });
    expect(within(region).getByText('The saved wording')).toBeInTheDocument();
    expect(callMock).toHaveBeenLastCalledWith('speakerMailTemplates', { action: 'preview', templateId: 'speaker.invite' });
  });

  it('says when saved wording fails its check and speakers get the shipped wording', async () => {
    serve({
      templates: {
        templates: [{
          ...INVITE,
          saved: { ...INVITE.shipped, text: 'No link.', updatedAt: '2026-10-20T12:00:00.000Z', updatedBy: 'staff@example.test' },
          savedErrors: ['text: missing required token {{invite_url}}'],
          editor: { kind: 'unsupported', reason: 'The saved wording changes the email structure. Use the shipped wording before you edit these fields.' },
        }, ACCEPTED],
      },
    });
    renderPage();
    const invite = await invitationForm();
    expect(invite.getByText(/The saved wording fails its check, so speakers get the shipped wording: text: missing required token/)).toBeInTheDocument();
    expect(invite.getByText(/changes the email structure/)).toBeInTheDocument();
    expect(invite.queryByRole('button', { name: 'Save wording' })).toBeNull();
    expect(invite.getByRole('button', { name: 'Preview' })).toBeInTheDocument();
    expect(invite.getByRole('button', { name: 'Use the shipped wording' })).toBeInTheDocument();
  });

  it('keeps a valid custom structure read-only until staff reset it', async () => {
    const custom = {
      ...INVITE,
      saved: { ...INVITE.shipped, updatedAt: '2026-10-20T12:00:00.000Z', updatedBy: 'staff@example.test' },
      editor: { kind: 'unsupported', reason: 'The saved wording changes the email structure. Use the shipped wording before you edit these fields.' },
    };
    serve({
      templates: { templates: [custom, ACCEPTED] },
      preview: {
        preview: {
          id: 'speaker.invite', source: 'saved', usedFallback: false, problems: [], warnings: [],
          subject: 'Custom invitation', html: '<p>Custom</p>', text: 'Custom',
        },
      },
      resetTemplate: { template: INVITE },
    });
    renderPage();
    const invite = await invitationForm();
    expect(invite.queryByLabelText('Subject')).toBeNull();
    fireEvent.click(invite.getByRole('button', { name: 'Preview' }));
    expect(await screen.findByRole('region', { name: 'Invitation preview' })).toHaveTextContent('Custom invitation');
    fireEvent.click(invite.getByRole('button', { name: 'Use the shipped wording' }));
    fireEvent.click(within(invite.getByRole('region', { name: 'Use the shipped invitation wording' })).getByRole('button', { name: 'Delete the saved wording' }));
    expect(await invite.findByLabelText('Subject')).toHaveValue(INVITE.editor.fields.subject);
  });

  it('shows a load failure', async () => {
    serve({ templates: new Error('Admin access required.') });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('The email wording did not load. Reload the page in a minute.');
  });

  it('asks for a new sign-in when the session has expired', async () => {
    serve({ templates: Object.assign(new Error('Your session has expired. Sign in again.'), { code: 'unauthenticated', status: 401 }) });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Your sign-in has expired, so the wording is hidden. Sign in again to see it.');
  });

  it('says the wording is hidden when access is refused', async () => {
    serve({ templates: Object.assign(new Error('Admin access required.'), { status: 403 }) });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('This account does not have staff access, so the wording is hidden. Ask an event admin for access, or sign in with the account that has it.');
  });
});
