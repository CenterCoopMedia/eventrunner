// The speaker dashboard and the speaker profile steps in Spanish (#2216).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import ContentContext from '../contexts/ContentContext.jsx';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import { AdminApiError } from '../admin/adminApi.js';
import { speakerRefusalWords } from '../lib/speakerSpanish.js';

const auth = vi.hoisted(() => ({ value: null }));
const profile = vi.hoisted(() => ({ value: null }));
const toast = vi.hoisted(() => vi.fn());
const api = vi.hoisted(() => ({ load: vi.fn(), update: vi.fn(), logistics: vi.fn(), submit: vi.fn(), list: vi.fn(), addLink: vi.fn(), points: vi.fn(), savePoints: vi.fn() }));
const EVENT = { timezone: 'America/New_York', days: [{ id: 'day-1', date: '2099-11-13', label: 'Day one' }] };
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => auth.value }));
vi.mock('../contexts/ProfileContext.jsx', () => ({ useProfile: () => profile.value }));
vi.mock('../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('../contexts/EventConfigContext.jsx', async (original) => ({ ...(await original()), useEventConfig: () => ({ eventConfig: EVENT, features: {} }) }));
vi.mock('../components/SignInPanel.jsx', () => ({ default: () => null }));
vi.mock('../components/EventCountdown.jsx', () => ({ default: () => null }));
vi.mock('../lib/speakerProfileApi.js', async (original) => ({
  ...(await original()),
  loadOwnSpeakerProfile: api.load,
  getOwnSpeakerProfile: (args) => api.load(args).then(({ speaker }) => speaker),
  updateOwnSpeakerProfile: api.update,
  saveOwnSpeakerLogistics: api.logistics,
  submitOwnSpeakerProfile: api.submit,
}));
vi.mock('../lib/speakerMaterialsApi.js', async (original) => ({ ...(await original()), listSpeakerSessionMaterials: api.list, addSpeakerMaterialLink: api.addLink }));
vi.mock('../lib/speakerDiscussionApi.js', () => ({ getSpeakerDiscussionPoints: api.points, saveSpeakerDiscussionPoints: api.savePoints }));
const { default: SpeakerDashboard } = await import('./SpeakerDashboard.jsx');
const { default: SpeakerProfile } = await import('./SpeakerProfile.jsx');
const { uploadSpeakerMaterialFile } = await vi.importActual('../lib/speakerMaterialsApi.js');

const SPANISH = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, spanish) => spanish };
const SPEAKER = { speakerId: 'rae', firstName: 'Rae', lastName: 'Okonkwo', bio: '', headshotPath: null, socialHandles: {}, status: 'approved' };
const SESSIONS = [{ id: 'one', title: 'Written in English', visible: true, speakerIds: ['rae'], dayId: 'day-1', startTime: '14:00', endTime: '15:00' }];
// The real error class: it gives every message a field entry, named or not.
const refusal = (code, message = 'An English sentence.', status = 400) => new AdminApiError({ code, status, message });

function open(path) {
  return render(
    <LanguageContext.Provider value={SPANISH}>
      <ContentContext.Provider value={{ speakers: [], scheduleData: SESSIONS, getPublicPage: () => null }}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/speaker/dashboard" element={<SpeakerDashboard />} />
            <Route path="/speaker/profile/:stepSlug?" element={<SpeakerProfile />} />
          </Routes>
        </MemoryRouter>
      </ContentContext.Provider>
    </LanguageContext.Provider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  auth.value = { user: { uid: 'me', getIdToken: async () => 't' } };
  profile.value = { profile: { speakerId: 'rae' }, status: 'ready' };
  api.load.mockResolvedValue({ speaker: SPEAKER, logistics: null });
  api.update.mockResolvedValue({ staged: true });
  api.logistics.mockResolvedValue({});
  api.list.mockResolvedValue([]);
  api.points.mockResolvedValue(null);
});

describe('the speaker dashboard in Spanish', () => {
  it('asks a visitor to sign in', () => {
    auth.value = { user: null };
    open('/speaker/dashboard');
    expect(screen.getByRole('heading', { name: 'Inicia sesión para continuar' })).toBeInTheDocument();
    expect(screen.getByText(/^Tu panel de ponente es parte de tu cuenta\./)).toBeInTheDocument();
  });

  it('says why it did not load', async () => {
    api.load.mockRejectedValue(refusal('internal'));
    open('/speaker/dashboard');
    expect(await screen.findByText('No se pudo cargar tu panel de ponente. Inténtalo de nuevo en un momento.')).toBeInTheDocument();
  });

  it('labels the status, the checklist and the session', async () => {
    open('/speaker/dashboard');
    expect(await screen.findByRole('heading', { level: 1, name: 'Panel de ponente' })).toBeInTheDocument();
    expect(screen.getByText('Te damos la bienvenida de nuevo, Rae Okonkwo. Este es tu lugar en el evento.')).toBeInTheDocument();
    expect(screen.getByText('Aprobado')).toBeInTheDocument();
    const checklist = screen.getByRole('region', { name: 'Lista de tareas de ponente' });
    expect(await within(checklist).findByText('0 de 3 tareas completas')).toBeInTheDocument();
    expect(within(checklist).getByRole('link', { name: 'Abrir: Envía los materiales de Written in English' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Detalles' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getAllByText('14:00').length).toBeGreaterThan(0);
    expect(screen.getByText('No hay descripción.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Otros ponentes' }));
    expect(screen.getByText('Esta sesión no tiene otros ponentes en el programa.')).toBeInTheDocument();
  });

  it('says what happened to a link', async () => {
    open('/speaker/dashboard');
    fireEvent.click(await screen.findByRole('tab', { name: 'Materiales' }));
    expect(await screen.findByText('No se han enviado materiales para esta sesión.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Dirección del enlace' }), { target: { value: 'https://example.org/' } });
    const send = screen.getByRole('button', { name: 'Enviar el enlace' });
    api.addLink.mockRejectedValueOnce(refusal('unconfirmed'));
    fireEvent.click(send);
    // The typed text stays, so the words must not ask for a reload.
    expect(await screen.findByRole('alert')).toHaveTextContent('Es posible que se haya guardado. Abre esta página en otra pestaña');
    api.addLink.mockResolvedValueOnce({});
    api.list.mockResolvedValue([{ id: 'm', type: 'link', filename: 'Slides', url: 'https://example.org/', reviewStatus: 'pending', submittedBySpeakerId: 'rae' }]);
    fireEvent.click(send);
    expect(await screen.findByText('Enlace enviado. El equipo del evento lo revisará.')).toBeInTheDocument();
    expect(screen.getByText('En espera de revisión')).toBeInTheDocument();
    expect(screen.getByText('Enlace · Lo enviaste tú')).toBeInTheDocument();
  });

  it('checks the discussion points and never says that an unclear save failed', async () => {
    open('/speaker/dashboard');
    fireEvent.click(await screen.findByRole('tab', { name: 'Puntos de conversación' }));
    const field = screen.getByRole('textbox', { name: 'Puntos de conversación' });
    await waitFor(() => expect(field).toBeEnabled());
    const form = screen.getByRole('form', { name: 'Puntos de conversación' });
    fireEvent.submit(form);
    expect(await screen.findByText('Escribe entre 1 y 10000 caracteres.')).toBeInTheDocument();
    fireEvent.change(field, { target: { value: 'Mi pregunta' } });
    api.savePoints.mockRejectedValueOnce(refusal('unconfirmed', 'An English sentence.', 0));
    fireEvent.submit(form);
    expect(await screen.findByRole('alert')).toHaveTextContent('No sabemos si se guardó.');
    expect(screen.getByRole('button', { name: 'Reintentar el envío anterior' })).toBeInTheDocument();
  });
});

describe('the speaker profile steps in Spanish', () => {
  it('names an account with no speaker', () => {
    profile.value = { profile: {}, status: 'ready' };
    open('/speaker/profile');
    expect(screen.getByText('Esta cuenta no está vinculada a un ponente')).toBeInTheDocument();
  });

  it('labels the steps, checks the name and says what happened to a save', async () => {
    open('/speaker/profile');
    expect(await screen.findByRole('heading', { level: 1, name: 'Tu perfil de ponente' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Sobre ti' })).toBeInTheDocument();
    expect(screen.getByText('Paso 1 de 5')).toBeInTheDocument();
    const name = screen.getByRole('textbox', { name: 'Nombre' });
    const next = screen.getByRole('button', { name: 'Siguiente: Biografía y foto' });
    fireEvent.change(name, { target: { value: '' } });
    fireEvent.click(next);
    expect(screen.getByRole('alert')).toHaveTextContent('Escribe el nombre que quieres que aparezca en el programa.');
    expect(name).toHaveFocus();
    fireEvent.change(name, { target: { value: 'Ray' } });
    api.update.mockRejectedValueOnce(refusal('bad-request', 'firstName: must be at most 120 characters'));
    fireEvent.click(next);
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Nombre: usa 120 caracteres o menos.', { tone: 'error' }));
    fireEvent.click(next);
    expect(await screen.findByRole('heading', { level: 2, name: 'Biografía y foto' })).toBeInTheDocument();
    expect(screen.getByText(/^Guardado para revisión\./)).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Foto' })).toHaveTextContent('Subir una foto');
    expect(screen.getByText('Ninguna')).toBeInTheDocument();
  });

  it('labels the private answers and the review', async () => {
    open('/speaker/profile/logistics');
    expect(await screen.findByRole('textbox', { name: 'Viaje (opcional)' })).toBeInTheDocument();
    expect(screen.getByText(/^Solo el equipo del evento ve estas respuestas\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Siguiente: Revisión' }));
    expect(await screen.findByText('Accesibilidad (solo para el equipo)')).toBeInTheDocument();
    expect(screen.getAllByText('Sin respuesta').length).toBeGreaterThan(0);
    api.submit.mockResolvedValueOnce({ emailed: true });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar el perfil' }));
    expect(await screen.findByText('Perfil enviado. Te mandamos un correo para confirmar que lo tenemos.')).toBeInTheDocument();
    expect(api.submit).toHaveBeenCalledWith(expect.objectContaining({ lang: 'es' }));
  });
});

describe('the Spanish for a refusal', () => {
  const spanish = (error) => speakerRefusalWords(error, 'English.', 'Frase general.')[1];
  it.each([
    [refusal('internal'), 'Frase general.'],
    [refusal('bad-request', 'speakerId: required'), 'Frase general.'],
    [refusal('bad-request', 'logistics.travel: must be at most 1000 characters'), 'Viaje: usa 1000 caracteres o menos.'],
    [refusal('bad-request', 'socialHandles: must have at most 12 entries'), 'Enlaces: agrega 12 como máximo.'],
    [refusal('bad-request', 'headshotPath: must be a Storage path or null'), 'Revisa este dato: Foto.'],
    [refusal('bad-request', 'url: must be an http:// or https:// address.'), 'Escribe un enlace que empiece por http:// o https://.'],
    [refusal('bad-request', 'This session already has the maximum of 25 materials. Remove one to add another.'), 'Esta sesión ya tiene el máximo de 25 materiales.'],
    [refusal('bad-request', 'filename: must be 1-240 characters without control characters.'), 'El nombre debe tener entre 1 y 240 caracteres, sin caracteres de control. Cámbialo e inténtalo de nuevo.'],
    [refusal('forbidden', 'This material has already been reviewed; ask an admin to change it.'), 'El equipo del evento ya revisó este material. Pídele que lo cambie.'],
    [new TypeError('Failed'), 'Frase general.'],
  ])('%#', (error, words) => expect(spanish(error)).toBe(words));

  it('covers the file checks made before an upload', async () => {
    const problem = (file) => uploadSpeakerMaterialFile({ file }).catch(spanish);
    expect(await problem(null)).toBe('Elige un archivo para subir.');
    expect(await problem({ size: 0 })).toBe('Elige un archivo que no esté vacío.');
    expect(await problem({ size: 10 * 1024 * 1024 })).toBe('Ese archivo pesa 10.0 MB. El límite es de 9.0 MB.');
  });
});
