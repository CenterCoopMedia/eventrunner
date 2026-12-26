// ShareSchedule — the owner's consent panel (issue #172). The source module
// is mocked; the panel's own behaviour is what is under test: the choice,
// the double press before widening, and the honest copy link.
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AuthContext from '../../contexts/AuthContext.jsx';
import { englishLanguage, LanguageContext } from '../../contexts/PublicLanguageContext.jsx';
import ShareSchedule from './ShareSchedule.jsx';

const subscribeMock = vi.fn(() => () => {});
const setVisibilityMock = vi.fn(async () => ({ scheduleVisibility: 'private', sessionIds: [] }));

vi.mock('../../lib/scheduleShareSource.js', () => ({
  SCHEDULE_VISIBILITIES: ['private', 'attendees_only', 'public'],
  subscribeOwnScheduleShare: (...args) => subscribeMock(...args),
  setScheduleVisibility: (...args) => setVisibilityMock(...args),
}));

vi.mock('../../lib/clipboard.js', () => ({
  copyTextToClipboard: vi.fn(async (text) => {
    copyMock.lastText = text;
    return true;
  }),
}));
const copyMock = { lastText: '' };

function renderPanel({ user = { uid: 'u1' }, share = null, access = true, language = englishLanguage } = {}) {
  subscribeMock.mockImplementation((_uid, onNext) => {
    onNext(share);
    return () => {};
  });
  return render(
    <AuthContext.Provider value={{ user }}>
      <LanguageContext.Provider value={language}><ShareSchedule uid={user.uid} access={access} /></LanguageContext.Provider>
    </AuthContext.Provider>,
  );
}

beforeEach(() => {
  copyMock.lastText = '';
  subscribeMock.mockReset();
  subscribeMock.mockImplementation(() => () => {});
  setVisibilityMock.mockReset();
  setVisibilityMock.mockImplementation(async ({ visibility }) => ({
    scheduleVisibility: visibility,
    sessionIds: [],
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('ShareSchedule', () => {
  it('opens on private for an owner who has never saved anything', () => {
    renderPanel({ share: null });
    expect(screen.getByRole('radio', { name: /Nobody/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /Anyone/ })).not.toBeChecked();
  });

  it('is not there for an account without access, whose sessions stay on the device', () => {
    const { container } = renderPanel({ share: { scheduleVisibility: 'private', sessionIds: [] }, access: false });
    expect(container).toBeEmptyDOMElement();
  });

  it('lets an account that lost its access end the sharing', async () => {
    renderPanel({ share: { scheduleVisibility: 'public', sessionIds: ['s1'] }, access: false });
    expect(screen.getByRole('radio', { name: /Anyone/ })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /Attendees/ })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Copy your schedule link' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: /Nobody/ }));
    await waitFor(() => expect(screen.getByRole('radio', { name: /Nobody/ })).toBeChecked());
    expect(setVisibilityMock.mock.calls[0][0].visibility).toBe('private');
  });

  it('applies a narrowing choice at once', async () => {
    renderPanel({ share: { scheduleVisibility: 'public', sessionIds: ['s1'] } });
    fireEvent.click(screen.getByRole('radio', { name: /Nobody/ }));
    await waitFor(() => expect(setVisibilityMock).toHaveBeenCalled());
    expect(setVisibilityMock.mock.calls[0][0].visibility).toBe('private');
  });

  it('widening asks twice before it applies', async () => {
    renderPanel({ share: { scheduleVisibility: 'private', sessionIds: ['s1'] } });

    fireEvent.click(screen.getByRole('radio', { name: /Anyone/ }));
    expect(setVisibilityMock).not.toHaveBeenCalled();
    // The confirm names what the wider world would see.
    expect(
      screen.getByText('Anyone with your link will be able to see your saved sessions.'),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Keep it as it is' }));
    expect(setVisibilityMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('radio', { name: /Anyone/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Share with anyone' }));
    await waitFor(() => expect(setVisibilityMock).toHaveBeenCalled());
    expect(setVisibilityMock.mock.calls[0][0].visibility).toBe('public');
  });

  it('one level of widening confirms too', async () => {
    renderPanel({ share: { scheduleVisibility: 'private', sessionIds: [] } });
    fireEvent.click(screen.getByRole('radio', { name: /Attendees/ }));
    expect(
      screen.getByText('Signed-in attendees will be able to see your saved sessions.'),
    ).toBeInTheDocument();
  });

  it.each(['private', 'attendees_only', 'public'])('keeps the public link at %s visibility without changing consent', async (scheduleVisibility) => {
    renderPanel({ share: { scheduleVisibility, sessionIds: ['s1'] } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy your schedule link' }));
    await waitFor(() => expect(copyMock.lastText).toBe('http://localhost:3000/schedule/user/u1'));
    expect(await screen.findByText('Link copied.')).toBeInTheDocument();
    expect(setVisibilityMock).not.toHaveBeenCalled();
  });

  it('sharing a private schedule invokes the sheet without widening its visibility', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { share });
    renderPanel({ share: { scheduleVisibility: 'private', sessionIds: ['s1'] } });
    fireEvent.click(screen.getByRole('button', { name: 'Share your schedule link' }));
    expect(share).toHaveBeenCalledWith({ title: 'My schedule', url: 'http://localhost:3000/schedule/user/u1' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Share your schedule link' })).not.toHaveAttribute('aria-busy', 'true'));
    expect(setVisibilityMock).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { name: /Nobody/ })).toBeChecked();
    expect(copyMock.lastText).toBe('');
  });

  it('says a visibility change with no answer may be saved', async () => {
    setVisibilityMock.mockRejectedValueOnce(Object.assign(
      new Error('The server did not confirm the schedule visibility. It may be saved. The setting shows what is stored.'),
      { code: 'unconfirmed' },
    ));
    renderPanel({ share: { scheduleVisibility: 'public', sessionIds: ['s1'] } });
    fireEvent.click(screen.getByRole('radio', { name: /Nobody/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('It may be saved. The setting shows what is stored.');
  });

  it('a refusal from the server is stated, not swallowed', async () => {
    setVisibilityMock.mockRejectedValueOnce(new Error('The schedule visibility could not be saved.'));
    renderPanel({ share: { scheduleVisibility: 'public', sessionIds: ['s1'] } });
    fireEvent.click(screen.getByRole('radio', { name: /Nobody/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The schedule visibility could not be saved.',
    );
  });
});

const SPANISH = { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish };

describe('ShareSchedule in Spanish', () => {
  it('asks in Spanish before more people can see the sessions', async () => {
    renderPanel({ share: { scheduleVisibility: 'private', sessionIds: ['s1'] }, language: SPANISH });
    expect(screen.getByRole('heading', { name: 'Comparte tu programa' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copiar el enlace de tu programa' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: /Asistentes/ }));
    expect(screen.getByText('Quienes asisten al evento podrán ver tus sesiones guardadas después de iniciar sesión.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Dejarlo como está' }));
    fireEvent.click(screen.getByRole('radio', { name: /Cualquier persona/ }));
    expect(screen.getByRole('group', { name: 'Confirma que más personas podrán ver tu programa' })).toHaveTextContent('Cualquier persona con tu enlace podrá ver tus sesiones guardadas.');
    expect(setVisibilityMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Compartir con cualquier persona' }));
    await waitFor(() => expect(setVisibilityMock.mock.calls[0][0].visibility).toBe('public'));
  });

  it.each([
    ['unconfirmed', 'Es posible que el cambio esté guardado.'],
    ['forbidden', 'No se pudo guardar quién puede ver tu programa.'],
  ])('never shows the English of a %s answer', async (code, words) => {
    setVisibilityMock.mockRejectedValueOnce(Object.assign(new Error('English from the server.'), { code }));
    renderPanel({ share: { scheduleVisibility: 'public', sessionIds: ['s1'] }, language: SPANISH });
    fireEvent.click(screen.getByRole('radio', { name: /Nadie/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.getByRole('alert')).not.toHaveTextContent('English');
  });
});
