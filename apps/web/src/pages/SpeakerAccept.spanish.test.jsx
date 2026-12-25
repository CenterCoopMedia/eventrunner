// The speaker invitation page and the sign-in form on it, in Spanish (#2216).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import { SpeakerInviteError } from '../lib/speakerInvites.js';
import { OtpRequestError } from '../lib/signInRequests.js';

const auth = vi.hoisted(() => ({ value: null }));
const api = vi.hoisted(() => ({ validate: vi.fn(), accept: vi.fn() }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => auth.value }));
vi.mock('../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../contexts/EventConfigContext.jsx', async (original) => ({ ...(await original()), useEventConfig: () => ({ eventConfig: {}, features: {} }) }));
vi.mock('../lib/speakerInvites.js', async (original) => ({ ...(await original()), validateSpeakerInvite: api.validate, acceptSpeakerInvite: api.accept }));
const { default: SpeakerAccept } = await import('./SpeakerAccept.jsx');

const SPANISH = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_english, spanish) => spanish };
const INVITE = { valid: true, speakerName: 'Rae Okonkwo', inviteType: 'panelist', invitedEmailMasked: 'r**@example.org' };
const open = (search = '?token=abc') => render(
  <LanguageContext.Provider value={SPANISH}>
    <MemoryRouter initialEntries={[`/speaker/accept${search}`]}><SpeakerAccept /></MemoryRouter>
  </LanguageContext.Provider>,
);
const body = () => document.body.textContent.replace(/\s+/g, ' ');

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  auth.value = { user: { uid: 'me', email: 'rae@example.org', getIdToken: async () => 't' }, loading: false, signOut: vi.fn(), sendOtpCode: vi.fn() };
  api.validate.mockResolvedValue(INVITE);
});

describe('the invitation in Spanish', () => {
  it.each([
    ['panelist', 'participar como panelista'],
    ['moderator', 'moderar una sesión'],
    ['workshop leader', 'dirigir un taller'],
    [undefined, 'participar como ponente'],
    ['guest', 'participar en el evento'],
  ])('says what %s is invited to do', async (inviteType, words) => {
    api.validate.mockResolvedValue({ ...INVITE, inviteType });
    open();
    expect(await screen.findByRole('heading', { level: 1, name: 'Tu invitación' })).toBeInTheDocument();
    await screen.findByRole('button', { name: 'Aceptar la invitación' });
    expect(body()).toContain(`Rae Okonkwo, recibiste una invitación para ${words}. La enviamos a r**@example.org.`);
    expect(body()).toContain('Iniciaste sesión como rae@example.org.');
  });

  it.each([
    [{ valid: false, reason: 'expired' }, 'Esta invitación venció'],
    [{ valid: false, reason: 'invalid' }, 'Este enlace de invitación no es válido'],
  ])('names a link that does not work', async (answer, title) => {
    api.validate.mockResolvedValue(answer);
    open();
    expect(await screen.findByText(title)).toBeInTheDocument();
  });

  it('names a connection failure', async () => {
    api.validate.mockRejectedValue(new TypeError('Failed'));
    open();
    expect(await screen.findByText('No pudimos comprobar tu invitación')).toBeInTheDocument();
  });

  it('says what to do when the security check was stopped', async () => {
    api.validate.mockRejectedValue(new SpeakerInviteError({ code: 'security-check', message: 'x', status: 401 }));
    open();
    expect(await screen.findByText(/^Un bloqueador o la red impidió una comprobación de seguridad\./)).toBeInTheDocument();
    expect(body()).not.toContain('Parece un problema de conexión');
  });

  it('confirms the accepted invitation', async () => {
    api.accept.mockResolvedValue({ speakerName: 'Rae' });
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Aceptar la invitación' }));
    expect(await screen.findByRole('heading', { name: 'Tu participación está confirmada' })).toBeInTheDocument();
    // The page's language goes with the answer: the speaker's emails use it.
    expect(api.accept).toHaveBeenCalledWith(expect.objectContaining({ lang: 'es' }));
    expect(screen.getByRole('status')).toHaveTextContent('Gracias, Rae. Aceptaste la invitación, y quedó vinculada a esta cuenta.');
    expect(screen.getByRole('link', { name: 'Escribir tu perfil de ponente' })).toHaveAttribute('href', '/speaker/profile');
  });

  it.each([
    [new SpeakerInviteError({ code: 'unconfirmed', message: 'English.' }), /^!?El servidor no confirmó tu respuesta\. Es posible que se haya guardado\./],
    [new SpeakerInviteError({ code: 'link-occupied', message: 'English.' }), /ya está vinculada a otro registro de ponente/],
    [new SpeakerInviteError({ code: 'account-not-ready', message: 'English.' }), /Tu cuenta todavía se está preparando/],
    [new SpeakerInviteError({ code: 'internal', message: 'English.' }), /No pudimos confirmar tu respuesta/],
    [new TypeError('Failed'), /No pudimos confirmar tu respuesta/],
  ])('%#: says why the answer was refused', async (error, words) => {
    api.accept.mockRejectedValue(error);
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Aceptar la invitación' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(screen.getByRole('alert')).not.toHaveTextContent('English');
  });

  it('sends the wrong account to the invited address', async () => {
    api.accept.mockRejectedValue(new SpeakerInviteError({ code: 'email-mismatch', message: 'English.', invitedEmailMasked: 'r**@example.org' }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'Aceptar la invitación' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Iniciar sesión con la dirección de la invitación' }));
    expect(auth.value.signOut).toHaveBeenCalled();
    expect(body()).toContain('Inicia sesión con r**@example.org y solicita un código en esa dirección.');
  });
});

describe('the sign-in form in Spanish', () => {
  const askForCode = async () => {
    auth.value = { ...auth.value, user: null };
    open();
    fireEvent.change(await screen.findByLabelText('Correo electrónico'), { target: { value: 'rae@example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviarme un código por correo' }));
  };

  it('says where the code went and when it expires', async () => {
    auth.value.sendOtpCode.mockResolvedValue({ challengeId: 'c', expiresInMinutes: 10 });
    await askForCode();
    await screen.findByLabelText('Código de seis dígitos');
    expect(body()).toContain('Enviamos un código de seis dígitos a rae@example.org. Escríbelo aquí en un plazo de 10 minutos.');
    expect(body()).toMatch(/Tu código vence en (10:00|9:59) aproximadamente 10 minutos\./);
  });

  it.each([
    [60, /No podemos enviar un código en este momento\. Podrás solicitar uno en (1:00|0:59) aproximadamente 1 minuto\./],
    [null, /No podemos enviar un código en este momento\. Inténtalo de nuevo más tarde\./],
  ])('says to wait when no code can be sent (%s)', async (retryAfterSeconds, words) => {
    auth.value.sendOtpCode.mockRejectedValue(new OtpRequestError({ code: 'rate-limited', status: 429, message: 'English.', retryAfterSeconds }));
    await askForCode();
    await vi.waitFor(() => expect(body()).toMatch(words));
    expect(body()).not.toContain('English');
  });
});
