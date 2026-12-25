// The profile form in Spanish. Profile.test.jsx covers the flow.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { CUSTOM_BADGE_PROBLEMS } from 'shared/customBadgeSave';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';
import { badgeProblemWords, badgeSaveWords } from '../lib/profileSpanish.js';
import { installPhotoCropStubs, uninstallPhotoCropStubs } from '../test/photoCropStubs.js';

const state = vi.hoisted(() => ({ user: null, features: {}, badges: null, profile: null, setup: false }));
const saveProfile = vi.fn();
const showToast = vi.fn();
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ user: state.user }) }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ features: state.features, badges: state.badges }) }));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => ({ profile: state.profile, status: 'ready', needsProfileSetup: state.setup, saveProfile }) }));
vi.mock('../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast }) }));
const { default: Profile } = await import('./Profile.jsx');

const spanish = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, words) => words };
const page = (language) => <LanguageContext.Provider value={language}><MemoryRouter><Profile /></MemoryRouter></LanguageContext.Provider>;
const ENGLISH = /\b(your|profile|photo|name|badges?|who|choose|save|sign|attendees?|none|file|picture)\b/i;
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Guardar perfil' }));

describe('the profile form in Spanish', () => {
  beforeEach(() => {
    state.user = { uid: 'u1' };
    state.features = { publicAttendeeProfiles: true, badges: true, customBadges: true };
    state.badges = { categories: [{ id: 'temas', label: 'Temas', maxPicks: 1, badges: [{ id: 'a', label: 'Datos' }, { id: 'b', label: 'Audio' }] }], customBadgeBlockList: ['prohibida'] };
    state.profile = { displayName: 'Ana', profileVisibility: 'attendees_only', badges: ['a'], customBadges: [] };
    state.setup = false;
    saveProfile.mockReset().mockResolvedValue(undefined);
    showToast.mockReset();
    installPhotoCropStubs();
  });
  afterEach(uninstallPhotoCropStubs);

  it('has no English left on the form, with either set of visibility words', () => {
    const { container, rerender } = render(page(spanish));
    expect(screen.getByRole('heading', { level: 1, name: 'Tu perfil' })).toBeInTheDocument();
    expect(screen.getByText('Ya elegiste el máximo (1). Quita una para elegir otra.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /^Avatar 01/ })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(ENGLISH);
    state.features = { ...state.features, events: true };
    state.setup = true;
    rerender(page({ ...spanish }));
    expect(screen.getByRole('heading', { level: 1, name: 'Completa tu perfil' })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(ENGLISH);
  });

  it('says who sees a public profile while public profiles are off', () => {
    state.features = { publicAttendeeProfiles: false };
    state.profile = { ...state.profile, profileVisibility: 'public' };
    const { container, rerender } = render(page(spanish));
    expect(screen.getByText(/^Los perfiles públicos están desactivados para este evento, así que solo asistentes y ponentes/)).toBeInTheDocument();
    state.features = { ...state.features, events: true };
    rerender(page({ ...spanish }));
    expect(screen.getByText(/^Los perfiles públicos están desactivados en este sitio, así que solo las personas con una cuenta aprobada/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(ENGLISH);
  });

  it('asks a signed-out visitor to sign in', () => {
    state.user = null;
    const { container } = render(page(spanish));
    expect(screen.getByRole('heading', { name: 'Inicia sesión para completar tu perfil' })).toBeInTheDocument();
    expect(container.textContent).not.toMatch(ENGLISH);
  });

  it('gives each refusal and the result in Spanish, and a refusal follows a language switch', async () => {
    const { rerender } = render(page(spanish));
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: ' ' } });
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Escribe el nombre que quieres que vean otros asistentes.');
    fireEvent.change(screen.getByLabelText('Nombre'), { target: { value: 'Ana' } });

    const badge = screen.getByLabelText('Insignia personalizada 2');
    fireEvent.change(badge, { target: { value: 'prohibida' } });
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('Insignia personalizada 2 usa una palabra que este evento no permite en las insignias.');
    expect(badge).toHaveFocus();
    rerender(page(englishLanguage));
    expect(screen.getByRole('alert')).toHaveTextContent('Custom badge 2 uses a word this event does not allow on badges.');
    rerender(page(spanish));

    fireEvent.change(badge, { target: { value: 'Radio' } });
    saveProfile.mockRejectedValueOnce(Object.assign(new Error('Try later.'), { code: 'policy-unavailable' }));
    save();
    expect(await screen.findByText(/^No pudimos comprobar tus insignias personalizadas/)).toBeInTheDocument();
    expect(showToast).toHaveBeenLastCalledWith('Tu perfil no se guardó. Tus cambios siguen en este formulario.', { tone: 'error' });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar perfil' })).toBeEnabled());
    save();
    await waitFor(() => expect(showToast).toHaveBeenLastCalledWith('Perfil guardado.'));
  });

  it('says in Spanish why a photo file is refused, and names the crop controls', () => {
    render(page(spanish));
    const pick = (file) => fireEvent.change(screen.getByLabelText(/Subir una foto/), { target: { files: [file] } });
    pick(new File(['x'], 'a.pdf', { type: 'application/pdf' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/^Ese archivo es de tipo application\/pdf\. Usa /);
    pick(new File([new Uint8Array(2 * 1024 * 1024)], 'a.png', { type: 'image/png' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Ese archivo pesa 2.0 MB. Debe pesar menos de 2.0 MB.');
    pick(new File(['x'], 'a.png', { type: 'image/png' }));
    expect(screen.getByRole('application', { name: 'Ajusta el recorte de tu foto de perfil' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Usar este recorte' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeInTheDocument();
  });

  it('has words for each custom badge problem', () => {
    const words = CUSTOM_BADGE_PROBLEMS.map((reason) => badgeProblemWords(reason, 0)[1]);
    // Not text and empty share one sentence, as in English.
    expect(new Set(words).size).toBe(CUSTOM_BADGE_PROBLEMS.length - 1);
    for (const each of words) expect(each).not.toMatch(ENGLISH);
    expect(badgeSaveWords({ code: 'custom-badge-duplicate', message: 'Repeated.', index: 1 })).toEqual(['Repeated.', 'Insignia personalizada 2 repite otra de tus insignias. Cámbiala o bórrala y guarda de nuevo.']);
    expect(badgeSaveWords({ code: 'constructor' })).toEqual(['Your custom badges could not be saved. Try again.', 'No se pudieron guardar tus insignias personalizadas. Inténtalo de nuevo.']);
  });
});
