import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

let authUser;
const listMaterials = vi.fn();
const addLink = vi.fn();
const uploadFile = vi.fn();
const updateMaterial = vi.fn();

vi.mock('../../contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ user: authUser }),
}));

vi.mock('../../lib/speakerMaterialsApi.js', () => ({
  listSpeakerSessionMaterials: (...args) => listMaterials(...args),
  addSpeakerMaterialLink: (...args) => addLink(...args),
  uploadSpeakerMaterialFile: (...args) => uploadFile(...args),
  updateSpeakerMaterial: (...args) => updateMaterial(...args),
}));

const { default: SpeakerSessionMaterials } = await import('./SpeakerSessionMaterials.jsx');

function deferred() {
  let resolve;
  const promise = new Promise((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

beforeEach(() => {
  authUser = { uid: 'account-one', getIdToken: vi.fn(async () => 'token') };
  listMaterials.mockReset().mockResolvedValue([]);
  addLink.mockReset().mockResolvedValue({ id: 'new-link' });
  uploadFile.mockReset().mockResolvedValue({ id: 'new-file' });
  updateMaterial.mockReset().mockResolvedValue({});
});

describe('SpeakerSessionMaterials', () => {
  it('retries a slow materials read for the same session and keeps both drafts', async () => {
    const element = <SpeakerSessionMaterials sessionId="session-one" speakerId="speaker-one" />;
    const view = render(element);
    await screen.findByText(/No materials have been sent/);
    const url = screen.getByRole('textbox', { name: 'Link URL' });
    fireEvent.change(url, { target: { value: 'https://example.org/draft' } });
    const fileInput = screen.getByLabelText('File');
    const file = new File(['synthetic handout'], 'handout.txt', { type: 'text/plain' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    const slow = deferred();
    const retry = deferred();
    listMaterials.mockReturnValueOnce(slow.promise).mockReturnValueOnce(retry.promise);

    vi.useFakeTimers();
    try {
      authUser = { ...authUser };
      view.rerender(<SpeakerSessionMaterials sessionId="session-one" speakerId="speaker-one" />);
      const region = screen.getByRole('region', { name: 'Session materials' });
      const status = screen.getByRole('status');
      expect(screen.getByText('Loading materials…')).toBeVisible();
      expect(region).toHaveAttribute('aria-busy', 'true');
      expect(status.closest('[aria-busy="true"]')).toBeNull();
      expect(fileInput).not.toBeVisible();
      act(() => vi.advanceTimersByTime(59_999));
      expect(screen.queryByRole('button', { name: 'Try loading again' })).not.toBeInTheDocument();
      act(() => vi.advanceTimersByTime(1));
      fireEvent.click(screen.getByRole('button', { name: 'Try loading again' }));
      expect(listMaterials).toHaveBeenCalledTimes(3);
      expect(listMaterials).toHaveBeenLastCalledWith({ user: authUser, sessionId: 'session-one' });
      expect(screen.getByRole('status').parentElement).toHaveAttribute('data-loading-stage', 'initial');
      await act(async () => retry.resolve([]));
      await act(async () => slow.resolve([{ id: 'old', type: 'file', filename: 'Outdated handout' }]));
      expect(screen.queryByText('Outdated handout')).not.toBeInTheDocument();
      expect(status).not.toBeInTheDocument();
      expect(region).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('textbox', { name: 'Link URL' })).toHaveValue('https://example.org/draft');
      expect(screen.getByLabelText('File')).toBe(fileInput);
      expect(fileInput.files[0]).toBe(file);
      expect(addLink).not.toHaveBeenCalled();
      expect(uploadFile).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists review state and locks reviewed and co-speaker items', async () => {
    listMaterials.mockResolvedValueOnce([
      {
        id: 'pending-own', type: 'link', filename: 'Draft deck', url: 'https://example.org/draft',
        reviewStatus: 'pending', submittedBySpeakerId: 'speaker-one',
      },
      {
        id: 'approved-own', type: 'file', filename: 'Handout.pdf',
        reviewStatus: 'approved', submittedBySpeakerId: 'speaker-one',
      },
      {
        id: 'pending-other', type: 'link', filename: 'Session notes', url: 'https://example.org/notes',
        reviewStatus: 'pending', submittedBySpeakerId: null,
      },
    ]);

    render(<SpeakerSessionMaterials sessionId="session-one" speakerId="speaker-one" />);

    expect(await screen.findByText('Draft deck')).toBeInTheDocument();
    expect(screen.getByText('Handout.pdf')).toBeInTheDocument();
    expect(screen.getAllByText('Awaiting review')).toHaveLength(2);
    expect(screen.getByText('Approved')).toBeInTheDocument();
    expect(screen.getByText(/organizer has reviewed this item/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getAllByText(/Submitted for this session/i)).toHaveLength(1);
  });

  it('adds a link and uploads a synthetic file to the selected own session', async () => {
    const onMaterialsChanged = vi.fn();
    render(<SpeakerSessionMaterials sessionId="session-one" speakerId="speaker-one" onMaterialsChanged={onMaterialsChanged} />);
    await screen.findByText(/No materials have been sent/i);

    fireEvent.change(screen.getByRole('textbox', { name: 'Link URL' }), {
      target: { value: 'https://example.org/slides' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Display name' }), {
      target: { value: 'Slides' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send link' }));
    await waitFor(() => expect(addLink).toHaveBeenCalledWith({
      user: authUser,
      sessionId: 'session-one',
      url: 'https://example.org/slides',
      label: 'Slides',
      createId: expect.stringMatching(/^[a-f0-9]{32}$/),
    }));
    expect(await screen.findByText('Link sent for organizer review.')).toBeInTheDocument();

    const file = new File(['synthetic handout'], 'handout.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByLabelText('File'), { target: { files: [file] } });
    fireEvent.submit(screen.getByRole('button', { name: 'Upload file' }).closest('form'));
    await waitFor(() => expect(uploadFile).toHaveBeenCalledWith({
      user: authUser,
      sessionId: 'session-one',
      file,
      createId: expect.stringMatching(/^[a-f0-9]{32}$/),
    }));
    expect(await screen.findByText('File sent for organizer review.')).toBeInTheDocument();
    expect(onMaterialsChanged).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['link', addLink, 'Send link'],
    ['file', uploadFile, 'Upload file'],
  ])('sends the same id when a %s is sent again after a lost answer', async (kind, send, button) => {
    send.mockRejectedValueOnce(Object.assign(new Error('We did not hear back.'), { code: 'unconfirmed', status: 0 }));
    render(<SpeakerSessionMaterials sessionId="session-one" speakerId="speaker-one" />);
    await screen.findByText(/No materials have been sent/i);
    if (kind === 'link') {
      fireEvent.change(screen.getByRole('textbox', { name: 'Link URL' }), { target: { value: 'https://example.org/slides' } });
    } else {
      fireEvent.change(screen.getByLabelText('File'), { target: { files: [new File(['synthetic'], 'handout.txt')] } });
    }
    const form = screen.getByRole('button', { name: button }).closest('form');
    fireEvent.submit(form);
    expect(await screen.findByText('We did not hear back.')).toBeInTheDocument();
    fireEvent.submit(form);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1][0].createId).toBe(send.mock.calls[0][0].createId);
  });

  it('shows a server refusal for a foreign session', async () => {
    addLink.mockRejectedValueOnce(new Error('You do not have permission to change this material.'));
    const onMaterialsChanged = vi.fn();
    render(<SpeakerSessionMaterials sessionId="foreign-session" speakerId="speaker-one" onMaterialsChanged={onMaterialsChanged} />);
    await screen.findByText(/No materials have been sent/i);

    fireEvent.change(screen.getByRole('textbox', { name: 'Link URL' }), {
      target: { value: 'https://example.org/slides' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send link' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/do not have permission/i);
    expect(onMaterialsChanged).not.toHaveBeenCalled();
  });

  it('edits an own pending item and surfaces a reviewed-item race from the server', async () => {
    listMaterials.mockResolvedValueOnce([{
      id: 'pending-own', type: 'link', filename: 'Draft deck', url: 'https://example.org/draft',
      reviewStatus: 'pending', submittedBySpeakerId: 'speaker-one',
    }]);
    updateMaterial.mockRejectedValueOnce(
      new Error('This material has already been reviewed; ask an admin to change it.'),
    );
    render(<SpeakerSessionMaterials sessionId="session-one" speakerId="speaker-one" />);
    await screen.findByText('Draft deck');

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('button', { name: 'Save changes' }).closest('form');
    fireEvent.change(within(editor).getByRole('textbox', { name: 'Display name' }), {
      target: { value: 'Updated deck' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/already been reviewed/i);
  });

  it('sends the values it opened, keeps the typing after a refused save, and saves on purpose the second time', async () => {
    const mine = {
      id: 'pending-own', type: 'link', filename: 'Draft deck', url: 'https://example.org/draft',
      reviewStatus: 'pending', submittedBySpeakerId: 'speaker-one',
    };
    listMaterials.mockResolvedValueOnce([mine])
      .mockResolvedValue([{ ...mine, filename: 'Their deck', url: 'https://example.org/theirs' }]);
    updateMaterial
      .mockRejectedValueOnce(Object.assign(new Error('x'), { status: 409, code: 'edit-conflict', conflict: { fields: ['filename'] } }))
      .mockResolvedValueOnce({});
    render(<SpeakerSessionMaterials sessionId="session-one" speakerId="speaker-one" />);
    await screen.findByText('Draft deck');

    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const editor = screen.getByRole('button', { name: 'Save changes' }).closest('form');
    const name = within(editor).getByRole('textbox', { name: 'Display name' });
    fireEvent.change(name, { target: { value: 'Updated deck' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else changed this item');
    expect(updateMaterial.mock.calls[0][0].expected).toEqual({ filename: 'Draft deck', url: 'https://example.org/draft' });
    expect(name).toHaveValue('Updated deck');
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(updateMaterial).toHaveBeenCalledTimes(2));
    // Only the refused name takes their value; the link this speaker left alone keeps its opened value.
    expect(updateMaterial.mock.calls[1][0]).toMatchObject({
      filename: 'Updated deck',
      expected: { filename: 'Their deck', url: 'https://example.org/draft' },
    });
  });

  it('discards a stale material list when the account and session change', async () => {
    const first = deferred();
    const second = deferred();
    listMaterials.mockReset().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { rerender } = render(
      <SpeakerSessionMaterials sessionId="session-one" speakerId="speaker-one" />,
    );

    authUser = { uid: 'account-two', getIdToken: vi.fn(async () => 'other-token') };
    rerender(<SpeakerSessionMaterials sessionId="session-two" speakerId="speaker-two" />);
    second.resolve([{
      id: 'second', type: 'file', filename: 'Current handout', reviewStatus: 'pending',
      submittedBySpeakerId: 'speaker-two',
    }]);
    expect(await screen.findByText('Current handout')).toBeInTheDocument();

    first.resolve([{
      id: 'first', type: 'file', filename: 'Stale handout', reviewStatus: 'pending',
      submittedBySpeakerId: 'speaker-one',
    }]);
    await waitFor(() => expect(screen.queryByText('Stale handout')).toBeNull());
    expect(screen.getByText('Current handout')).toBeInTheDocument();
  });
});
