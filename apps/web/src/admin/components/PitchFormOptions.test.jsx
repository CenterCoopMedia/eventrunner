// The pitch form's option lists in the admin (ADR 0008 §2).
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PitchFormOptions from './PitchFormOptions.jsx';
import SaveBar from './SaveBar.jsx';
import { usePitchSettingsForms } from '../pitchSettingsForms.js';

/** The form on a page with the save bar that saves it, as on /admin/pitches/settings. */
function OnPage(props) {
  const forms = usePitchSettingsForms();
  return (
    <>
      <PitchFormOptions {...props} control={forms.control} />
      <SaveBar count={forms.count} onSave={forms.saveAll} onDiscard={forms.discardAll} busy={forms.busy} />
    </>
  );
}
import PitchDetails from './PitchDetails.jsx';

const SETTINGS = { enabled: true, closesAt: null, formOptions: { formats: ['Panel'], lengths: [60], tracks: [], maxCoPresenters: 4, wording: {} } };

function addItem(label, value) {
  const box = screen.getByLabelText(label);
  fireEvent.change(box, { target: { value } });
  fireEvent.keyDown(box, { key: 'Enter' });
}

describe('PitchFormOptions', () => {
  it('adds text left in the box when the box loses focus, and removes an item', () => {
    render(<OnPage settings={SETTINGS} call={vi.fn()} />);
    const box = screen.getByLabelText('Tracks');
    fireEvent.change(box, { target: { value: 'Audience' } });
    fireEvent.blur(box);
    expect(box).toHaveValue('');
    expect(screen.getByText('Audience')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Audience' }));
    expect(screen.queryByText('Audience')).toBeNull();
  });

  it('replaces selected text when lines are pasted, and leaves a composing Enter alone', () => {
    render(<OnPage settings={SETTINGS} call={vi.fn()} />);
    const box = screen.getByLabelText('Tracks');
    fireEvent.change(box, { target: { value: 'Wrong' } });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(box).toHaveValue('Wrong');
    box.setSelectionRange(0, 5);
    fireEvent.paste(box, { clipboardData: { getData: () => 'One\nTwo' } });
    expect(screen.queryByText('Wrong')).toBeNull();
    expect(within(screen.getByRole('list', { name: 'Tracks list' })).getAllByRole('listitem')).toHaveLength(2);
  });

  it('marks each field the server names in a refusal (issue 2622)', async () => {
    const { AdminApiError } = await import('../adminApi.js');
    // validatePitchFormOptions' own words, joined as pitches.cjs updatePitchFormOptions does.
    const call = vi.fn().mockRejectedValue(new AdminApiError({
      code: 'bad-request', status: 400, message: 'tracks: "Audience" is listed twice.; wording: notesHelp is longer than 300 characters.',
    }));
    render(<OnPage settings={SETTINGS} call={call} />);
    addItem('Tracks', 'Audience');
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Fix 2 things before saving.');
    expect(within(summary).getByRole('button', { name: 'Use 300 characters or fewer.' })).toBeInTheDocument();
    fireEvent.click(within(summary).getByRole('button', { name: '"Audience" is listed twice.' }));
    expect(screen.getByLabelText('Tracks')).toHaveFocus();
  });

  it('turns pasted lines into one item each', () => {
    render(<OnPage settings={SETTINGS} call={vi.fn()} />);
    fireEvent.paste(screen.getByLabelText('Tracks'), { clipboardData: { getData: () => 'One\r\n Two \n\nOne' } });
    expect(within(screen.getByRole('list', { name: 'Tracks list' })).getAllByRole('listitem')).toHaveLength(2);
  });

  it('shows the saved lists and saves the checked lists', async () => {
    let answer;
    const call = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    render(<OnPage settings={SETTINGS} call={call} />);
    expect(within(screen.getByRole('list', { name: 'Formats list' })).getByText('Panel')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Lengths in minutes list' })).getByText('60')).toBeInTheDocument();
    addItem('Formats', ' Workshop ');
    addItem('Lengths in minutes', '30');
    fireEvent.change(screen.getByLabelText('Co-presenters per pitch'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(screen.getByLabelText('Co-presenters per pitch')).toBeDisabled());
    answer({});
    await screen.findByText('Pitch form options saved.');
    expect(call).toHaveBeenCalledWith('updatePitchFormOptions', {
      formOptions: { formats: ['Panel', 'Workshop'], lengths: [30, 60], tracks: [], maxCoPresenters: 2, wording: {} },
      expected: { formats: ['Panel'], lengths: [60], tracks: [], maxCoPresenters: 4, wording: {} },
    });
  });

  it('shows the saved wording, sends a changed text, and drops a text emptied back to the default', async () => {
    const call = vi.fn(async () => ({}));
    const saved = { ...SETTINGS, formOptions: { ...SETTINGS.formOptions, wording: { notesHelp: 'Tell us your dates.' } } };
    render(<OnPage settings={saved} call={call} />);
    const step = screen.getByLabelText(/^Step title: Accessibility and notes/);
    expect(step).toHaveValue('');
    expect(step).toHaveAccessibleDescription(/Leave empty for the default: Accessibility and notes/);
    expect(screen.getByLabelText(/^Help text: Notes to the organizers/)).toHaveValue('Tell us your dates.');
    fireEvent.change(step, { target: { value: 'Access and notes' } });
    fireEvent.change(screen.getByLabelText(/^Help text: Notes to the organizers/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Pitch form options saved.');
    expect(call.mock.calls[0][1].formOptions.wording).toEqual({ accessStep: 'Access and notes' });
    expect(call.mock.calls[0][1].expected.wording).toEqual({ notesHelp: 'Tell us your dates.' });
  });

  it('sends text still in a list box with the save, then empties the box', async () => {
    const call = vi.fn(async () => ({}));
    render(<OnPage settings={SETTINGS} call={call} />);
    // Typed, not yet added: neither Enter nor leaving the box has run.
    fireEvent.input(screen.getByLabelText('Tracks'), { target: { value: ' Keynote ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Pitch form options saved.');
    expect(call).toHaveBeenCalledWith('updatePitchFormOptions', {
      formOptions: { formats: ['Panel'], lengths: [60], tracks: ['Keynote'], maxCoPresenters: 4, wording: {} },
      expected: { formats: ['Panel'], lengths: [60], tracks: [], maxCoPresenters: 4, wording: {} },
    });
    expect(screen.getByLabelText('Tracks')).toHaveValue('');
    expect(within(screen.getByRole('list', { name: 'Tracks list' })).getByText('Keynote')).toBeInTheDocument();
  });

  it('keeps options saved after this request when its reply arrives last', async () => {
    let reply;
    const call = vi.fn(() => new Promise((resolve) => { reply = resolve; }));
    const { rerender } = render(<OnPage settings={SETTINGS} call={call} />);
    fireEvent.input(screen.getByLabelText('Tracks'), { target: { value: 'Keynote' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const saved = {
      formOptions: { ...SETTINGS.formOptions, tracks: ['Keynote'] },
      formOptionsUpdatedAt: '2026-12-05T20:00:00.000Z',
    };
    rerender(<OnPage settings={{
      formOptions: { ...saved.formOptions, formats: ['Workshop'] },
      formOptionsUpdatedAt: new Date('2026-12-05T20:00:01.000Z'),
    }} call={call} />);
    await act(async () => reply(saved));

    expect(within(screen.getByRole('list', { name: 'Formats list' })).getByText('Workshop')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Tracks list' })).getByText('Keynote')).toBeInTheDocument();
    expect(screen.getByLabelText('Tracks')).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  });

  it('sends the lists as opened and keeps the typing when someone else saved first', async () => {
    const call = vi.fn().mockRejectedValueOnce(Object.assign(new Error('Someone else changed this.'), {
      status: 409, code: 'edit-conflict', conflict: { fields: ['tracks'], updatedBy: null, updatedAt: '2026-12-02T19:14:00.000Z' },
    }));
    const opened = { ...SETTINGS, formOptionsUpdatedAt: new Date('2026-12-02T19:00:00Z') };
    const { rerender } = render(<OnPage settings={opened} call={call} />);
    addItem('Tracks', 'Mine');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(call.mock.calls[0][1].expected).toEqual({ formats: ['Panel'], lengths: [60], tracks: [], maxCoPresenters: 4, wording: {} });
    expect(within(screen.getByRole('list', { name: 'Tracks list' })).getByText('Mine')).toBeInTheDocument();
    // The listener still has the lists from before the refusing save.
    expect(screen.getByRole('button', { name: 'Discard mine and load theirs' })).toBeDisabled();
    const theirs = { ...SETTINGS, formOptions: { ...SETTINGS.formOptions, tracks: ['Theirs'] }, formOptionsUpdatedAt: new Date('2026-12-02T19:14:00Z') };
    rerender(<OnPage settings={theirs} call={call} />);
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(within(screen.getByRole('list', { name: 'Tracks list' })).getByText('Theirs')).toBeInTheDocument();
  });

  it.each(['before', 'after'])('uses the merged options after a retry when the snapshot arrives %s the response', async (snapshotOrder) => {
    let answer;
    const call = vi.fn().mockRejectedValueOnce(Object.assign(new Error('Someone else changed this.'), {
      status: 409, code: 'edit-conflict', conflict: { fields: ['tracks'], updatedBy: null, updatedAt: '2026-12-02T19:14:00.000Z' },
    })).mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }))
      .mockImplementation(async (_name, body) => ({ formOptions: body.formOptions }));
    const opened = { ...SETTINGS, formOptionsUpdatedAt: new Date('2026-12-02T19:00:00Z') };
    const { rerender } = render(<OnPage settings={opened} call={call} />);
    addItem('Tracks', 'Mine');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await screen.findByText('Someone else changed this while you were editing');

    const theirs = {
      ...SETTINGS, formOptions: { ...SETTINGS.formOptions, formats: ['Panel', 'Workshop'], tracks: ['Theirs'] },
      formOptionsUpdatedAt: new Date('2026-12-02T19:14:00Z'),
    };
    rerender(<OnPage settings={theirs} call={call} />);
    const details = screen.getByRole('alert').querySelector('details');
    details.open = true;
    fireEvent(details, new Event('toggle'));
    fireEvent.click(screen.getByRole('button', { name: 'Save mine anyway' }));
    expect(call.mock.calls[1][1]).toEqual({
      formOptions: { ...SETTINGS.formOptions, tracks: ['Mine'] },
      expected: { ...SETTINGS.formOptions, tracks: ['Theirs'] },
    });

    const merged = { ...theirs.formOptions, tracks: ['Mine'] };
    const snapshot = { ...theirs, formOptions: merged, formOptionsUpdatedAt: new Date('2026-12-02T19:15:00Z') };
    if (snapshotOrder === 'before') rerender(<OnPage settings={snapshot} call={call} />);
    await act(async () => { answer({ formOptions: merged, formOptionsUpdatedAt: snapshot.formOptionsUpdatedAt.toISOString() }); });
    if (snapshotOrder === 'after') rerender(<OnPage settings={snapshot} call={call} />);
    expect(within(screen.getByRole('list', { name: 'Formats list' })).getByText('Workshop')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Tracks list' })).getByText('Mine')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull();

    addItem('Lengths in minutes', '30');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(3));
    expect(call.mock.calls[2][1].expected).toEqual(merged);
    expect(call.mock.calls[2][1].formOptions).toEqual({ ...merged, lengths: [30, 60] });
  });

  it('keeps a change queued after submission and still checks its unseen concurrent value on the next save', async () => {
    let answer;
    const call = vi.fn().mockImplementationOnce(() => {
      // The request has started, before its disabled controls have rendered.
      fireEvent.change(screen.getByLabelText('Co-presenters per pitch'), { target: { value: '3' } });
      return new Promise((resolve) => { answer = resolve; });
    }).mockImplementation(async (_name, body) => ({ formOptions: body.formOptions }));
    render(<OnPage settings={SETTINGS} call={call} />);
    addItem('Formats', 'Workshop');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(call.mock.calls[0][1].formOptions.maxCoPresenters).toBe(4);
    const stored = { ...SETTINGS.formOptions, formats: ['Panel', 'Workshop'], maxCoPresenters: 2 };
    await act(async () => { answer({ formOptions: stored }); });
    expect(screen.getByLabelText('Co-presenters per pitch')).toHaveValue('3');
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toHaveTextContent('1 unsaved change');

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
    expect(call.mock.calls[1][1].formOptions.maxCoPresenters).toBe(3);
    expect(call.mock.calls[1][1].expected).toEqual({ ...stored, maxCoPresenters: 4, wording: {} });
  });

  it('names a wrong list before the save and sends nothing', async () => {
    const call = vi.fn();
    render(<OnPage settings={SETTINGS} call={call} />);
    addItem('Lengths in minutes', 'an hour');
    addItem('Formats', 'panel');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    // One alert at the top of the form marks and links both lists (#2616).
    // The bar may be far from the form, so the alert takes the focus.
    const summary = await screen.findByRole('alert');
    await waitFor(() => expect(summary).toHaveFocus());
    expect(summary).toHaveTextContent('Fix 2 things before saving.');
    expect(screen.getByRole('form', { name: 'Pitch form options' })).toContainElement(summary);
    const lengths = screen.getByLabelText('Lengths in minutes');
    expect(lengths).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Formats')).toHaveAccessibleDescription(expect.stringContaining('"panel" is listed twice.'));
    fireEvent.click(within(summary).getByRole('button', { name: /^Each length is a whole number of minutes/ }));
    expect(lengths).toHaveFocus();
    expect(call).not.toHaveBeenCalled();
  });

  it('keeps the marks when the summary takes the focus from a box with refused text (issue 2616)', async () => {
    const call = vi.fn();
    render(<OnPage settings={SETTINGS} call={call} />);
    const box = screen.getByLabelText('Lengths in minutes');
    box.focus();
    fireEvent.input(box, { target: { value: 'an hour' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const summary = await screen.findByRole('alert');
    await waitFor(() => expect(summary).toHaveFocus());
    await act(async () => {});
    expect(screen.getByRole('alert')).toHaveTextContent(/Each length is a whole number of minutes/);
    expect(screen.getByLabelText('Lengths in minutes')).toHaveAttribute('aria-invalid', 'true');
    expect(within(screen.getByRole('list', { name: 'Lengths in minutes list' })).getByText('an hour')).toBeInTheDocument();
    expect(call).not.toHaveBeenCalled();
  });

  it('marks a wording box that is too long', async () => {
    const call = vi.fn();
    render(<OnPage settings={SETTINGS} call={call} />);
    const step = screen.getByLabelText(/^Step title: Accessibility and notes/);
    fireEvent.change(step, { target: { value: 'x'.repeat(Number(step.getAttribute('maxLength')) + 1) } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const summary = await screen.findByRole('alert');
    expect(summary).toHaveTextContent('Fix 1 thing before saving.');
    fireEvent.click(within(summary).getByRole('button', { name: `Use ${step.getAttribute('maxLength')} characters or fewer.` }));
    expect(step).toHaveFocus();
    expect(call).not.toHaveBeenCalled();
  });
});

describe('PitchDetails', () => {
  it('shows every step of a stepper pitch with the lead presenter first', () => {
    render(<PitchDetails pitch={{
      title: 'T', summary: 'One line.', description: 'D', format: 'Panel', lengthMinutes: 60, track: 'Audience',
      audienceLevel: 'beginner', organization: 'Org', accessNeeds: 'Captions.', notes: null,
      presenters: [
        { name: 'Ada', email: 'ada@example.org', role: 'Editor', organization: 'Org', lead: true },
        { name: 'Bo', email: 'bo@example.org', role: null, organization: null, lead: false },
      ],
    }} />);
    expect(screen.getByText('One line.')).toBeInTheDocument();
    expect(screen.getByText('60 minutes')).toBeInTheDocument();
    expect(screen.getByText('New to the topic')).toBeInTheDocument();
    expect(screen.getByText('Presenters (2)')).toBeInTheDocument();
    expect(screen.getByText('Ada · ada@example.org · Editor · Org (lead)')).toBeInTheDocument();
    expect(screen.getByText('Bo · bo@example.org')).toBeInTheDocument();
    expect(screen.getByText('Captions.')).toBeInTheDocument();
  });

  it('reads a pitch from before the stepper as one lead presenter', () => {
    render(<PitchDetails pitch={{ title: 'T', description: 'D', email: 'old@example.org', organization: 'Org' }} />);
    expect(screen.getByText('Presenter')).toBeInTheDocument();
    expect(screen.getByText('The person who pitched · old@example.org · Org (lead)')).toBeInTheDocument();
    expect(screen.getAllByText('Not given').length).toBeGreaterThan(3);
  });
});
