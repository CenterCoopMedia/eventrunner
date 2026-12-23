// SessionMaterialsList (issue #23). No Firebase, no network
// — materialsSource.js is mocked.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AuthContext from '../contexts/AuthContext.jsx';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import SessionMaterialsList from './SessionMaterialsList.jsx';

const subscribeSessionMaterialsMock = vi.fn();
const fetchSessionMaterialUrlMock = vi.fn();
const downloadSessionMaterialFileMock = vi.fn();
vi.mock('../lib/materialsSource.js', () => ({
  subscribeSessionMaterials: (...args) => subscribeSessionMaterialsMock(...args),
  fetchSessionMaterialUrl: (...args) => fetchSessionMaterialUrlMock(...args),
  downloadSessionMaterialFile: (...args) => downloadSessionMaterialFileMock(...args),
}));

const session = { id: 'fx-1' };

function renderList(rows, features = { sessionMaterials: true }, auth = { user: null }, language = englishLanguage) {
  subscribeSessionMaterialsMock.mockImplementation((sessionId, onNext) => {
    onNext(rows);
    return () => {};
  });
  return render(
    <AuthContext.Provider value={auth}>
      <LanguageContext.Provider value={language}><SessionMaterialsList session={session} features={features} /></LanguageContext.Provider>
    </AuthContext.Provider>,
  );
}

describe('SessionMaterialsList', () => {
  it('renders nothing when the feature flag is off', () => {
    renderList([{ id: 'm1', type: 'link', filename: 'Slides', reviewStatus: 'approved' }], {
      sessionMaterials: false,
    });
    expect(screen.queryByRole('heading', { name: 'Materials' })).toBeNull();
  });

  it('renders nothing when there are no approved materials', () => {
    renderList([]);
    expect(screen.queryByRole('heading', { name: 'Materials' })).toBeNull();
  });

  it('lists each material by its scrubbed/display filename and type', () => {
    renderList([
      { id: 'm1', type: 'link', filename: 'External link', reviewStatus: 'approved' },
      { id: 'm2', type: 'file', filename: 'handout.pdf', reviewStatus: 'approved' },
    ]);
    expect(screen.getByText('Link')).toBeInTheDocument();
    expect(screen.getByText('File')).toBeInTheDocument();
  });

  it('says in a link control’s own name that it opens a new tab', () => {
    // The control is a <button>, so the warning cannot ride on a link name
    // the way it does on every target="_blank" anchor (#236): it rides in
    // the accessible name itself, in the same words NewTabNote uses.
    renderList([
      { id: 'm1', type: 'link', filename: 'External link', reviewStatus: 'approved' },
    ]);
    expect(
      screen.getByRole('button', { name: 'External link (opens in a new tab)' }),
    ).toBeInTheDocument();
  });

  it('does not claim a new tab for a file material, which downloads in place', () => {
    renderList([
      { id: 'm2', type: 'file', filename: 'handout.pdf', reviewStatus: 'approved' },
    ]);
    expect(screen.getByRole('button', { name: 'handout.pdf' })).toBeInTheDocument();
  });

  it('opens the resolved URL in a new tab with no opener and no referrer', async () => {
    fetchSessionMaterialUrlMock.mockResolvedValueOnce({ url: 'https://example.org/deck', type: 'link', filename: 'Slides' });
    const tab = { opener: window, document: document.implementation.createHTMLDocument() };
    const followed = vi.fn((event) => event.preventDefault());
    tab.document.addEventListener('click', followed);
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(tab);
    renderList([{ id: 'm1', type: 'link', filename: 'Slides', reviewStatus: 'approved' }]);

    fireEvent.click(screen.getByRole('button', { name: 'Slides (opens in a new tab)' }));

    await waitFor(() => expect(followed).toHaveBeenCalledTimes(1));
    expect(followed.mock.calls[0][0].target).toMatchObject({ href: 'https://example.org/deck', rel: 'noreferrer' });
    expect(tab.opener).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    openSpy.mockRestore();
  });

  it('says when the browser blocked the tab, and opens it in the next tap', async () => {
    fetchSessionMaterialUrlMock.mockClear();
    fetchSessionMaterialUrlMock.mockResolvedValueOnce({ url: 'https://example.org/deck', type: 'link', filename: 'Slides' });
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    renderList([{ id: 'm1', type: 'link', filename: 'Slides', reviewStatus: 'approved' }]);
    const control = screen.getByRole('button', { name: 'Slides (opens in a new tab)' });

    fireEvent.click(control);
    expect(await screen.findByRole('status')).toHaveTextContent('Your browser did not open the link.');

    fireEvent.click(control);
    expect(openSpy).toHaveBeenLastCalledWith('https://example.org/deck', '_blank', 'noopener,noreferrer');
    expect(fetchSessionMaterialUrlMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('status')).toBeNull();
    openSpy.mockRestore();
  });

  it('shows the embargo refusal inline instead of a broken link', async () => {
    fetchSessionMaterialUrlMock.mockRejectedValueOnce(new Error('This material is not available yet.'));
    renderList([{ id: 'm1', type: 'link', filename: 'Slides', reviewStatus: 'approved' }]);

    fireEvent.click(screen.getByRole('button', { name: 'Slides (opens in a new tab)' }));

    expect(await screen.findByRole('status')).toHaveTextContent('This material is not available yet.');
  });
});

const SPANISH = { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish };

describe('SessionMaterialsList in Spanish', () => {
  it.each([
    ['forbidden', 'Este material todavía no está disponible.'],
    ['not-found', 'Este material ya no está disponible.'],
    ['too-large', 'Este archivo es demasiado grande para descargarlo aquí.'],
    ['network', 'No pudimos conectar con el servidor.'],
    ['a-new-code', 'No se pudo abrir el material. Inténtalo de nuevo.'],
  ])('answers a %s refusal in Spanish', async (code, words) => {
    downloadSessionMaterialFileMock.mockRejectedValueOnce(Object.assign(new Error('English from the server.'), { code }));
    renderList([{ id: 'm2', type: 'file', filename: 'handout.pdf', reviewStatus: 'approved' }], undefined, undefined, SPANISH);
    expect(screen.getByRole('heading', { name: 'Materiales' })).toBeInTheDocument();
    expect(screen.getByText('Archivo')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'handout.pdf' }));
    expect(await screen.findByRole('status')).toHaveTextContent(words);
    expect(screen.getByRole('status')).not.toHaveTextContent('English');
  });
});
