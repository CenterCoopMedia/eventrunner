// ContactForm (issue #2099). No network: mocks lib/feedbackApi.js's
// postPublicForm and drives its answers.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LanguageContext, englishLanguage } from '../contexts/PublicLanguageContext.jsx';

const postMock = vi.fn();
let features;
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ features }) }));
vi.mock('../lib/feedbackApi.js', () => ({ postPublicForm: (...args) => postMock(...args) }));

import ContactForm from './ContactForm.jsx';

const INBOX = 'organizers@example.org';
const spanish = { ...englishLanguage, language: 'es', available: ['en', 'es'], text: (_en, es) => es };

function fill({ email = 'visitor@example.org', message = 'Where is parking?' } = {}) {
  fireEvent.change(screen.getByLabelText('Your email'), { target: { value: email } });
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: message } });
}

beforeEach(() => {
  features = {};
  postMock.mockReset();
});

describe('ContactForm', () => {
  it('offers no conference topics on an organization site', () => {
    features = { events: true };
    render(<ContactForm inbox={INBOX} />);
    expect([...screen.getByLabelText('Topic').options].map((option) => option.value)).toEqual(['general', 'press', 'other']);
  });

  it('shows the inbox as selectable text and sends email, topic and message to the contact endpoint', async () => {
    postMock.mockResolvedValueOnce({ ok: true });
    render(<ContactForm inbox={INBOX} />);
    expect(screen.getAllByText(INBOX)[0]).toHaveAttribute('href', `mailto:${INBOX}`);

    fill({ email: ' Visitor@Example.org ' });
    fireEvent.change(screen.getByLabelText('Topic'), { target: { value: 'press' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(await screen.findByRole('status')).toHaveTextContent('They will reply to visitor@example.org.');
    expect(postMock).toHaveBeenCalledTimes(1);
    const [endpoint, payload] = postMock.mock.calls[0];
    expect(endpoint).toBe('submitContactMessage');
    expect(payload).toMatchObject({ email: 'visitor@example.org', topic: 'press', message: 'Where is parking?', honeypot: '' });
    expect(payload).not.toHaveProperty('to');
    expect(payload.submissionKey).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
  });

  it('marks missing fields with accessible errors and sends nothing', async () => {
    render(<ContactForm inbox={INBOX} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    const email = screen.getByLabelText('Your email');
    await waitFor(() => expect(email).toHaveAttribute('aria-invalid', 'true'));
    expect(email).toHaveAccessibleDescription(/reply to/);
    expect(screen.getByLabelText('Message')).toHaveAttribute('aria-invalid', 'true');
    expect(postMock).not.toHaveBeenCalled();
  });

  it('keeps the message after a failed send, names the inbox, and retries under a new key', async () => {
    postMock.mockResolvedValueOnce({ ok: false, code: 'send-failed', error: 'Your message could not be sent.' });
    render(<ContactForm inbox={INBOX} />);
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('could not be sent');
    expect(alert).toHaveTextContent(INBOX);
    expect(screen.getByLabelText('Message')).toHaveValue('Where is parking?');

    postMock.mockResolvedValueOnce({ ok: true });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByRole('status');
    expect(postMock.mock.calls[1][1].submissionKey).not.toBe(postMock.mock.calls[0][1].submissionKey);
  });

  it('resends the same key after an unconfirmed send, and sends once on a double click', async () => {
    let answer;
    postMock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    render(<ContactForm inbox={INBOX} />);
    fill();
    const send = screen.getByRole('button', { name: 'Send message' });
    fireEvent.click(send);
    fireEvent.click(screen.getByRole('button', { name: 'Sending your message…' }));
    expect(postMock).toHaveBeenCalledTimes(1);
    answer({ ok: false, code: 'unconfirmed', error: 'We could not confirm that your message was sent.' });
    await screen.findByRole('alert');

    postMock.mockResolvedValueOnce({ ok: true });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await screen.findByRole('status');
    expect(postMock.mock.calls[1][1].submissionKey).toBe(postMock.mock.calls[0][1].submissionKey);
  });

  it('speaks Spanish on a Spanish page', async () => {
    postMock.mockResolvedValueOnce({ ok: false, code: 'send-failed' });
    render(
      <LanguageContext.Provider value={spanish}>
        <ContactForm inbox={INBOX} />
      </LanguageContext.Provider>,
    );
    fireEvent.change(screen.getByLabelText('Su correo electrónico'), { target: { value: 'a@example.org' } });
    fireEvent.change(screen.getByLabelText('Mensaje'), { target: { value: 'Hola' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No se pudo enviar su mensaje');
  });
});
