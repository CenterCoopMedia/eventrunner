// ChangeRequestModal — the public change request dialog (issue #188). No
// Firebase, no network: lib/changeRequestApi.js is mocked and its answer
// driven here, the same convention as FeedbackModal.test.jsx.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const submitMock = vi.fn();
vi.mock('../lib/changeRequestApi.js', () => ({
  submitChangeRequest: (...args) => submitMock(...args),
}));

import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import ChangeRequestModal from './ChangeRequestModal.jsx';

const USER = { uid: 'uid-ada', getIdToken: async () => 'id-token' };

function renderModal({ language = englishLanguage, ...props } = {}) {
  return render(
    <MemoryRouter>
      <LanguageContext.Provider value={language}><ChangeRequestModal onClose={() => {}} user={USER} initialPage="/travel" {...props} /></LanguageContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  submitMock.mockReset();
});

describe('ChangeRequestModal', () => {
  it('sends the message, the page, and a key with the signed-in user, and states the receipt', async () => {
    submitMock.mockResolvedValueOnce({ ok: true, id: 'k1' });
    renderModal();

    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: '  The hotel is wrong.  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('We got your request. The event team will read it.');
    expect(submitMock).toHaveBeenCalledTimes(1);
    const [payload, deps] = submitMock.mock.calls[0];
    expect(payload.message).toBe('The hotel is wrong.');
    expect(payload.page).toBe('/travel');
    expect(payload.submissionKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(deps).toEqual({ user: USER });
    // The one control left takes focus, so the keyboard is not dropped.
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  });

  // Issue #330: after a send, the reader can follow the request.
  it('links to the reader’s own change requests after a send, and closes the dialog on the way', async () => {
    submitMock.mockResolvedValueOnce({ ok: true, id: 'k1' });
    const onClose = vi.fn();
    renderModal({ onClose });
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Fix it.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    const link = await screen.findByRole('link', { name: 'See your change requests' });
    expect(link).toHaveAttribute('href', '/profile/change-requests');
    fireEvent.click(link);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('marks this browser as one the account sent a request from, so the footer keeps the history link', async () => {
    window.localStorage.removeItem('changeRequests.sent.uid-ada');
    submitMock.mockResolvedValueOnce({ ok: false, error: 'No.' });
    renderModal();
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Fix it.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await screen.findByRole('alert');
    expect(window.localStorage.getItem('changeRequests.sent.uid-ada')).toBeNull();
    submitMock.mockResolvedValueOnce({ ok: true, id: 'k1' });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await screen.findByRole('link', { name: 'See your change requests' });
    expect(window.localStorage.getItem('changeRequests.sent.uid-ada')).toBe('1');
    window.localStorage.removeItem('changeRequests.sent.uid-ada');
  });

  it('prefills the page with the path the reader was on, and sends a blank page as null', async () => {
    submitMock.mockResolvedValueOnce({ ok: true, id: 'k1' });
    renderModal();
    const page = screen.getByLabelText('Page (optional)');
    expect(page).toHaveValue('/travel');
    fireEvent.change(page, { target: { value: '   ' } });
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Add a room.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await screen.findByRole('status');
    expect(submitMock.mock.calls[0][0].page).toBeNull();
  });

  it('caps the fields at the server’s limits', () => {
    renderModal();
    expect(screen.getByLabelText('What should change?')).toHaveAttribute('maxLength', '2000');
    expect(screen.getByLabelText('Page (optional)')).toHaveAttribute('maxLength', '200');
  });

  it('accepts a 5 MiB screenshot and keeps the selection when an addition exceeds the total', () => {
    renderModal();
    const input = screen.getByLabelText('Screenshots (optional)');
    const image = (name, mib) => new File([new Uint8Array(mib * 1024 * 1024)], name, { type: 'image/png' });
    const select = (...files) => fireEvent.change(input, { target: { files } });

    expect(input).toHaveAccessibleDescription(/5 MiB each.*6 MiB total/);
    select(image('page.png', 5), image('detail.png', 1));
    expect(screen.getByText('2 of 3 screenshots selected.')).toBeInTheDocument();

    select(image('extra.png', 1));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose screenshots up to 6 MiB in total.');
    expect(screen.queryByText('extra.png')).toBeNull();
    expect(screen.getByText('2 of 3 screenshots selected.')).toBeInTheDocument();
  });

  it('marks an empty message on the field, moves focus there, and sends nothing', () => {
    vi.useFakeTimers();
    try {
      renderModal();
      const submit = screen.getByRole('button', { name: 'Send request' });
      fireEvent.click(submit);
      act(() => {
        vi.runOnlyPendingTimers();
      });

      const field = screen.getByLabelText('What should change?');
      expect(field).toHaveAttribute('aria-invalid', 'true');
      const ids = field.getAttribute('aria-describedby').split(' ');
      expect(ids.map((id) => document.getElementById(id)?.textContent).join(' ')).toContain('Say what should change.');
      expect(field).toHaveFocus();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(submitMock).not.toHaveBeenCalled();
      // The submit control stays enabled: a dead control announces nothing.
      expect(submit).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('states a refusal from the server as one alert at the head of the form', async () => {
    submitMock.mockResolvedValueOnce({ ok: false, error: 'Too many change requests. Try again in 12 minutes.' });
    renderModal();
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many change requests. Try again in 12 minutes.');
    expect(screen.getByLabelText('What should change?')).not.toHaveAttribute('aria-invalid');
  });

  it('names the work with aria-busy while the request is in flight, keeps focus, and refuses a second press', async () => {
    let settle;
    submitMock.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; }));
    renderModal();
    const submit = screen.getByRole('button', { name: 'Send request' });
    expect(submit).toBeEnabled();
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Hello' } });
    fireEvent.click(submit);

    const busy = screen.getByRole('button', { name: 'Sending your request…' });
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(busy).toHaveAttribute('aria-disabled', 'true');
    busy.focus();
    fireEvent.click(busy);
    expect(submitMock).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(busy);
    await act(async () => {
      settle({ ok: true, id: 'k1' });
    });
    expect(screen.getByRole('status')).toHaveTextContent('We got your request.');
  });

  it('reuses the same key on a retry after a failure', async () => {
    submitMock.mockResolvedValueOnce({ ok: false, error: 'We could not reach the server.' });
    submitMock.mockResolvedValueOnce({ ok: true, id: 'k1' });
    renderModal();
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await screen.findByRole('status');

    expect(submitMock).toHaveBeenCalledTimes(2);
    expect(submitMock.mock.calls[1][0].submissionKey).toBe(submitMock.mock.calls[0][0].submissionKey);
  });

  // Codex review on #275: the server answers changed text under a used key
  // with 409, so text edited after a failure goes under a new key.
  it('takes a new key when the message or the page changed after a failure', async () => {
    submitMock.mockResolvedValue({ ok: false, error: 'We could not reach the server.' });
    renderModal();
    const message = screen.getByLabelText('What should change?');
    const send = () => fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    fireEvent.change(message, { target: { value: 'Hello' } });
    send();
    await screen.findByRole('alert');
    fireEvent.change(message, { target: { value: 'Hello there' } });
    send();
    await act(async () => {});
    fireEvent.change(screen.getByLabelText('Page (optional)'), { target: { value: '/venue' } });
    send();
    await act(async () => {});
    // The same text again keeps the last key.
    send();
    await act(async () => {});

    const keys = submitMock.mock.calls.map(([payload]) => payload.submissionKey);
    expect(keys).toHaveLength(4);
    expect(new Set(keys.slice(0, 3)).size).toBe(3);
    expect(keys[3]).toBe(keys[2]);
  });

  it('a new dialog makes a new key', async () => {
    submitMock.mockResolvedValue({ ok: true, id: 'k' });
    const first = renderModal();
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'One' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await screen.findByRole('status');
    first.unmount();
    renderModal();
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Two' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await screen.findByRole('status');
    expect(submitMock.mock.calls[1][0].submissionKey).not.toBe(submitMock.mock.calls[0][0].submissionKey);
  });

  it('closes on Cancel, on Close after a send, and on Escape', async () => {
    const onClose = vi.fn();
    const { container, unmount } = renderModal({ onClose });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent(container.querySelector('dialog'), new Event('cancel', { bubbles: false, cancelable: true }));
    expect(onClose).toHaveBeenCalledTimes(2);
    unmount();

    submitMock.mockResolvedValueOnce({ ok: true, id: 'k1' });
    renderModal({ onClose });
    fireEvent.change(screen.getByLabelText('What should change?'), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await screen.findByRole('heading', { name: 'Request sent' });
    fireEvent.click(await screen.findByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('opens as a modal dialog labelled by its heading, with focus in the message', () => {
    const opened = [];
    const proto = Object.getPrototypeOf(document.createElement('dialog'));
    const real = proto.showModal;
    proto.showModal = function record() {
      opened.push(this);
      return real.call(this);
    };
    try {
      renderModal();
      expect(opened).toHaveLength(1);
      expect(opened[0].tagName).toBe('DIALOG');
      expect(screen.getByRole('dialog', { name: 'Request a change' })).toBe(opened[0]);
      expect(screen.getByLabelText('What should change?')).toHaveFocus();
    } finally {
      proto.showModal = real;
    }
  });

  it('returns focus to the control that opened it', () => {
    const opener = document.createElement('button');
    opener.textContent = 'Request a change';
    document.body.append(opener);
    opener.focus();
    const view = renderModal();
    expect(opener).not.toHaveFocus();
    view.unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it('is set in the public tier, never in the admin identity', () => {
    const { container } = renderModal();
    expect(container.innerHTML).not.toMatch(/admin-/);
    expect(screen.getByLabelText('What should change?')).toHaveClass('border-control');
  });
});

const SPANISH = { ...englishLanguage, language: 'es', text: (_english, spanish) => spanish };

describe('ChangeRequestModal in Spanish', () => {
  it('asks, refuses and confirms in Spanish', async () => {
    submitMock.mockResolvedValueOnce({ ok: false, error: 'Too many change requests. Try again in 3 minutes.' })
      .mockResolvedValueOnce({ ok: true, id: 'k1' });
    renderModal({ language: SPANISH });
    expect(screen.getByRole('dialog', { name: 'Pide un cambio' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Enviar solicitud/ }));
    expect(screen.getByText('Escribe qué hay que cambiar.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('¿Qué hay que cambiar?'), { target: { value: 'El hotel.' } });
    fireEvent.click(screen.getByRole('button', { name: /Enviar solicitud/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Inténtalo de nuevo en 3 minutos.');
    fireEvent.click(screen.getByRole('button', { name: /Enviar solicitud/ }));
    expect(await screen.findByRole('status')).toHaveTextContent('Recibimos tu solicitud. El equipo del evento la leerá.');
    expect(screen.getByRole('link', { name: 'Ver tus solicitudes de cambio' })).toBeInTheDocument();
  });
});
