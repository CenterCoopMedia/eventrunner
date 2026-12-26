// The registration form editor (ADR 0008 §4): the standard set, custom
// questions, the shared check before a save, the revision guard, and the
// attendee preview of the unsaved form.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const callMock = vi.fn();
const showToastMock = vi.fn();
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: showToastMock }) }));

vi.mock('../adminApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useAdminApi: () => callMock,
}));
let pushForm;
let failForm;
vi.mock('../../lib/registrationFormSource.js', () => ({
  subscribeRegistrationForm: (onNext, onError) => { pushForm = onNext; failForm = onError; return () => {}; },
}));

import AdminRegistrationForm from './AdminRegistrationForm.jsx';

const SAVED = {
  revision: 2,
  standard: { organization: { enabled: true, required: true }, dietary: { enabled: true, required: false } },
  custom: [{ id: 'q_shirt', kind: 'one_choice', label: 'T-shirt size', help: '', choices: ['S', 'M'], required: false }],
};

const saveBar = () => screen.queryByRole('region', { name: 'Unsaved changes' });
const save = () => fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));

async function renderPage(stored = SAVED) {
  render(<MemoryRouter><AdminRegistrationForm /></MemoryRouter>);
  await act(async () => { pushForm(stored); });
}
const preview = () => within(screen.getByRole('region', { name: "Preview of the attendee's questions" }));

beforeEach(() => {
  callMock.mockReset();
});

function addChoice(value) {
  const box = screen.getByLabelText('Choices');
  fireEvent.change(box, { target: { value } });
  fireEvent.keyDown(box, { key: 'Enter' });
}

describe('AdminRegistrationForm', () => {
  it('loads the saved form into the editor and the preview', async () => {
    await renderPage();
    expect(screen.queryByText(/Revision/)).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Ask: Organization' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Required: Organization' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Required: Job title' })).toBeDisabled();
    expect(preview().getByLabelText('Organization (required)')).toBeInTheDocument();
    expect(preview().getByRole('group', { name: 'T-shirt size' })).toBeInTheDocument();
    expect(preview().queryByLabelText(/Job title/)).not.toBeInTheDocument();
    expect(saveBar()).toBeNull();
  });

  it('shows a change in the preview at once, before it is saved', async () => {
    await renderPage();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask: Job title' }));
    expect(preview().getByLabelText('Job title')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add a question' }));
    const added = screen.getAllByRole('textbox', { name: /^Question/ }).at(-1);
    fireEvent.change(added, { target: { value: 'Badge name' } });
    expect(preview().getByLabelText('Badge name')).toBeInTheDocument();
  });

  it('keeps phone off for an older form, then previews and saves Ask and Required', async () => {
    callMock.mockResolvedValue({ revision: 3 });
    await renderPage({ ...SAVED, standard: {}, custom: [] });
    expect(screen.getByRole('checkbox', { name: 'Ask: Phone number' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Required: Phone number' })).toBeDisabled();
    expect(screen.queryByLabelText('Phone number')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask: Phone number' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Required: Phone number' }));
    const phone = preview().getByLabelText('Phone number (required)');
    expect(phone).toHaveAttribute('type', 'tel');
    expect(phone).toHaveAttribute('autocomplete', 'tel');
    fireEvent.click(preview().getByRole('button', { name: 'Check answers' }));
    expect(preview().getByText('Answer this question.')).toBeInTheDocument();
    fireEvent.change(phone, { target: { value: 'call me' } });
    fireEvent.click(preview().getByRole('button', { name: 'Check answers' }));
    expect(phone).toHaveAttribute('aria-invalid', 'true');
    // The refused check moves focus to the refused answer (issue #2020), and
    // keeps what was typed.
    expect(phone).toHaveFocus();
    expect(phone).toHaveValue('call me');
    fireEvent.change(phone, { target: { value: '+44 20 7946 0958' } });
    fireEvent.click(preview().getByRole('button', { name: 'Check answers' }));
    expect(preview().getByText('These answers pass. An attendee could continue.')).toBeInTheDocument();
    save();
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    expect(callMock.mock.calls[0][1].form).toMatchObject({ standard: { phone: { enabled: true, required: true } }, custom: [] });
  });

  it('rewords a standard question for attendees and saves the wording under the same id', async () => {
    callMock.mockResolvedValue({ revision: 3 });
    await renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: 'Attendee wording: Organization' }), { target: { value: 'Organization or school' } });
    expect(preview().getByLabelText('Organization or school (required)')).toBeInTheDocument();
    // The staff name stays, so the editor and exports still say Organization.
    expect(screen.getByRole('checkbox', { name: 'Ask: Organization' })).toBeChecked();
    save();
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    expect(callMock.mock.calls[0][1].form.standard.organization).toEqual({ enabled: true, required: true, label: 'Organization or school' });
  });

  it('treats cleared wording as the standard wording, so nothing is left to save', async () => {
    await renderPage();
    const wording = screen.getByRole('textbox', { name: 'Attendee wording: Organization' });
    fireEvent.change(wording, { target: { value: 'School' } });
    fireEvent.change(wording, { target: { value: '' } });
    expect(preview().getByLabelText('Organization (required)')).toBeInTheDocument();
    expect(saveBar()).toBeNull();
  });

  it('sees saved wording with spaces trimmed as unchanged, so the save bar goes after the save', async () => {
    callMock.mockResolvedValue({ revision: 3 });
    await renderPage();
    fireEvent.change(screen.getByRole('textbox', { name: 'Attendee wording: Organization' }), { target: { value: ' Organization or school ' } });
    save();
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    await act(async () => { pushForm({ ...SAVED, revision: 3, standard: { ...SAVED.standard, organization: { enabled: true, required: true, label: 'Organization or school' } } }); });
    await waitFor(() => expect(saveBar()).toBeNull());
  });

  it('orders standard and custom questions together and saves that order', async () => {
    callMock.mockResolvedValue({ revision: 3 });
    await renderPage();
    const order = within(screen.getByRole('list', { name: 'Question order' }));
    expect(order.getAllByText(/^\d+\. /).map((node) => node.textContent)).toEqual(['1. Organization', '2. Dietary needs', '3. T-shirt size']);
    fireEvent.click(order.getByRole('button', { name: 'Move T-shirt size up' }));
    fireEvent.click(order.getByRole('button', { name: 'Move T-shirt size up' }));
    expect(screen.getByText('T-shirt size moved to position 1 of 3.')).toBeInTheDocument();
    const fields = preview().getAllByText(/T-shirt size|Organization \(required\)|Dietary needs/).map((node) => node.textContent);
    expect(fields[0]).toBe('T-shirt size');
    save();
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    expect(callMock.mock.calls[0][1].form.order.filter((id) => ['q_shirt', 'organization', 'dietary'].includes(id))).toEqual(['q_shirt', 'organization', 'dietary']);
  });

  it('names a mistake on its field without calling the server', async () => {
    await renderPage({ ...SAVED, custom: [] });
    fireEvent.click(screen.getByRole('button', { name: 'Add a question' }));
    fireEvent.change(screen.getByLabelText('Answer type'), { target: { value: 'one_choice' } });
    addChoice('Only one');
    save();
    // In the summary, and on the field it names.
    expect((await screen.findAllByText(/Question 1: Enter a question\./)).length).toBe(2);
    expect(screen.getAllByText(/Question 1: Add at least two choices/).length).toBe(2);
    expect(callMock).not.toHaveBeenCalled();
  });

  it('saves the form with the revision it loaded, with choices one per line', async () => {
    callMock.mockResolvedValue({ revision: 3 });
    await renderPage();
    addChoice('S');
    addChoice(' M ');
    addChoice('L');
    save();
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    const [name, body] = callMock.mock.calls[0];
    expect(name).toBe('updateRegistrationForm');
    expect(body.expectedRevision).toBe(2);
    expect(body.form.custom[0]).toEqual({ id: 'q_shirt', kind: 'one_choice', label: 'T-shirt size', help: '', choices: ['S', 'M', 'L'], required: false });
    expect(body.form.standard.organization).toEqual({ enabled: true, required: true });
    expect(await screen.findByText('Registration form saved.')).toBeInTheDocument();
  });

  it('stops a save when someone else saved first, and keeps the edits until the current version is loaded', async () => {
    await renderPage();
    fireEvent.change(preview().getByLabelText('Organization (required)'), { target: { value: 'Example News' } });
    fireEvent.click(preview().getByRole('button', { name: 'Check answers' }));
    expect(preview().getByText('These answers pass. An attendee could continue.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask: Job title' }));
    await act(async () => { pushForm({ ...SAVED, revision: 3 }); });
    expect(screen.getByText(/Someone saved the registration form after you opened it/)).toBeInTheDocument();
    // Save changes sends nothing and puts the focus on the notice.
    save();
    expect(callMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByText(/Someone saved the registration form after you opened it/).closest('[tabindex="-1"]'));
    expect(screen.getByRole('checkbox', { name: 'Ask: Job title' })).toBeChecked();
    expect(preview().getByLabelText('Organization (required)')).toHaveValue('Example News');
    fireEvent.click(screen.getByRole('button', { name: 'Load the current version' }));
    await screen.findByText('Current version loaded.');
    expect(screen.getByRole('checkbox', { name: 'Ask: Job title' })).not.toBeChecked();
    expect(saveBar()).toBeNull();
    expect(preview().getByLabelText('Organization (required)')).toHaveValue('');
    expect(preview().queryByText('These answers pass. An attendee could continue.')).toBeNull();
    callMock.mockResolvedValue({ revision: 4 });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask: Job title' }));
    save();
    await screen.findByText('Registration form saved.');
    expect(callMock).toHaveBeenCalledWith('updateRegistrationForm', expect.objectContaining({ expectedRevision: 3 }), { alreadyDone: 'unconfirmed' });
  });

  it('sends a lost save again first, so a later edit is saved and nobody is blamed', async () => {
    await renderPage();
    callMock.mockRejectedValueOnce(Object.assign(new Error('lost'), { status: 504 }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask: Job title' }));
    save();
    await screen.findByText(/could not tell if this was saved/i);
    const lost = callMock.mock.calls[0][1];
    await act(async () => { pushForm({ ...lost.form, revision: 3 }); });
    expect(screen.queryByText(/Someone saved the registration form after you opened it/)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Required: Job title' }));
    callMock.mockResolvedValueOnce({ revision: 3 }).mockResolvedValueOnce({ revision: 4 });
    save();
    await screen.findByText('Registration form saved.');
    expect(callMock.mock.calls[1][1]).toEqual(lost);
    expect(callMock.mock.calls[2][1]).toMatchObject({ expectedRevision: 3, form: { standard: { jobTitle: { enabled: true, required: true } } } });
    expect(callMock).toHaveBeenCalledTimes(3);
    expect(saveBar()).toBeNull();
  });

  it('keeps a saved change when the listener is failing, with no conflict to load over it', async () => {
    await renderPage();
    await act(async () => { failForm(new Error('unavailable')); });
    callMock.mockResolvedValue({ revision: 3 });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask: Job title' }));
    save();
    await screen.findByText('Registration form saved.');
    expect(screen.queryByText(/Someone saved the registration form after you opened it/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Load the current version' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Ask: Job title' })).toBeChecked();
    expect(saveBar()).toBeNull();
    // A cached snapshot older than the save does not bring the conflict back.
    await act(async () => { pushForm(SAVED); });
    expect(screen.queryByText(/Someone saved the registration form after you opened it/)).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Ask: Job title' })).toBeChecked();
    // A second change saves against the saved revision.
    callMock.mockResolvedValue({ revision: 4 });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask: Job title' }));
    save();
    await screen.findByText('Registration form saved.');
    expect(callMock).toHaveBeenLastCalledWith('updateRegistrationForm', expect.objectContaining({ expectedRevision: 3 }), { alreadyDone: 'unconfirmed' });
  });

  it('never saves the form when Enter is pressed in a preview answer', async () => {
    callMock.mockResolvedValue({ revision: 3 });
    await renderPage();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask: Job title' }));
    const answer = preview().getByLabelText('Organization (required)');
    expect(answer.closest('form')).toBeNull();
    fireEvent.submit(answer);
    expect(callMock).not.toHaveBeenCalled();
  });

  it('gives a saved question a new id when its answer type changes, so old answers keep their meaning', async () => {
    callMock.mockResolvedValue({ revision: 3 });
    await renderPage();
    fireEvent.change(screen.getByLabelText('Answer type'), { target: { value: 'short_text' } });
    save();
    await waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    const [question] = callMock.mock.calls[0][1].form.custom;
    expect(question.kind).toBe('short_text');
    expect(question.id).not.toBe('q_shirt');
    expect(question.id).toMatch(/^q_[a-z0-9]{8}$/);
  });

  it('runs the shared answer check in the preview', async () => {
    await renderPage();
    fireEvent.click(preview().getByRole('button', { name: 'Check answers' }));
    expect(preview().getByText('Answer this question.')).toBeInTheDocument();
    fireEvent.change(preview().getByLabelText('Organization (required)'), { target: { value: 'Example News' } });
    fireEvent.click(preview().getByRole('button', { name: 'Check answers' }));
    expect(preview().getByText('These answers pass. An attendee could continue.')).toBeInTheDocument();
  });

  it('counts each changed question and puts the saved form back on Discard', async () => {
    await renderPage();
    expect(saveBar()).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Ask: Job title' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add a question' }));
    expect(within(saveBar()).getByText('2 unsaved changes')).toBeInTheDocument();
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('checkbox', { name: 'Ask: Job title' })).not.toBeChecked();
    expect(saveBar()).toBeNull();
    expect(callMock).not.toHaveBeenCalled();
    expect(showToastMock).toHaveBeenCalledWith('Changes discarded.');
  });
});
