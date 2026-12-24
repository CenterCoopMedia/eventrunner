// The Email design screen. The server renders every preview and test
// (functions/src/admin/emailDesign.test.cjs), so adminApi is mocked here.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { validateEmailDesign } from 'shared/emailDesign';
import { AdminApiError } from '../adminApi.js';

const call = vi.fn();
const showToast = vi.fn();
let site;
let pushDoc;
vi.mock('../adminApi.js', async (original) => ({ ...(await original()), useAdminApi: () => call }));
vi.mock('../adminSource.js', async (original) => ({
  ...(await original()),
  subscribeAdminDoc: (path, onNext) => { pushDoc = onNext; return () => {}; },
}));
vi.mock('../editHold.jsx', () => ({ EditHold: ({ children }) => children }));
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast }) }));
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => site }));

vi.mock('../components/media/ImagePicker.jsx', () => ({ default: ({ label, value, onChange, onSelectionChange }) => (
  <>
    <button type="button" onClick={() => onSelectionChange('cms-images/abc/room.jpg', '')}>{`${label}: ${value || 'none'}`}</button>
    <button type="button" onClick={() => onChange('')}>{`Erase ${label}`}</button>
  </>
) }));

import AdminEmailDesign from './AdminEmailDesign.jsx';

const previews = () => call.mock.calls.filter(([name, body]) => name === 'emailDesignSample' && body.action === 'preview').map(([, body]) => body);
const tests = () => call.mock.calls.filter(([, body]) => body.action === 'test').map(([, body]) => body);
const saves = () => call.mock.calls.filter(([name]) => name === 'updateEmailDesign').map(([, body]) => body);

async function open(stored) {
  const router = createMemoryRouter([{ path: '*', element: <AdminEmailDesign /> }], { initialEntries: ['/admin/email-design'] });
  render(<RouterProvider router={router} />);
  await act(async () => pushDoc(stored));
}

beforeEach(() => {
  site = { eventConfig: { contentLanguages: { available: ['en', 'es'], default: 'en' } }, features: { events: true } };
  showToast.mockReset();
  call.mockReset();
  call.mockImplementation(async (name, body) => (name === 'updateEmailDesign' ? { saved: body.email, updatedAt: '2026-10-09T12:00:00.000Z' } : body.action === 'list' ? { people: [{ email: 'dana@example.org', name: 'Dana Lee' }] } : body.action === 'test' ? { sentTo: body.to ?? 'me@example.org' } : { subject: `${body.sample} ${body.email?.design}`, html: '<p>Hi</p>',
    words: ['signup', 'order'].includes(body.sample) ? { en: { subject: 'Shipped subject', opening: 'Shipped opening', closing: '' }, es: { subject: 'Asunto', opening: 'Apertura', closing: '' }, earlier: false } : null }));
});

describe('Email design', () => {
  it('shows the fields under the designs only when the saved design is read', async () => {
    const router = createMemoryRouter([{ path: '*', element: <AdminEmailDesign /> }], { initialEntries: ['/admin/email-design'] });
    render(<RouterProvider router={router} />);
    const room = screen.getByText('Adjust for email only').closest('.invisible');
    expect(room).toContainElement(screen.getByText('Save changes'));
    expect(screen.getByRole('radio', { name: 'Detail card' }).closest('.invisible')).toBeNull();
    await act(async () => pushDoc({ design: 'picture' }));
    expect(room).not.toHaveClass('invisible');
  });

  it('shows the present look until a design is saved, and saves the picked one', async () => {
    await open(null);
    expect(screen.getByText('Your emails keep their present look until you save a design.')).toBeInTheDocument();
    expect(previews()).toEqual([{ action: 'preview', email: {}, sample: 'signup', language: 'en' }]);
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: 'Detail card' }));
    expect(await screen.findByText('signup ticket')).toBeInTheDocument();
    expect(saves()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Your emails use this design: Detail card.')).toBeInTheDocument();
    // Empty: the server refuses this save when somebody saved a design meanwhile.
    expect(saves()).toEqual([{ email: { design: 'ticket' }, expected: {} }]);
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('previews the chosen email in the chosen language, and ignores a late answer', async () => {
    let answerFirst;
    // The list of people is asked for first, then the first preview.
    call.mockImplementationOnce(async () => ({ people: [] }));
    call.mockImplementationOnce(() => new Promise((resolve) => { answerFirst = resolve; }));
    await open({ design: 'color' });
    fireEvent.click(screen.getByRole('button', { name: 'Español' }));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'announcement' } });
    expect(await screen.findByText('announcement color')).toBeInTheDocument();
    expect(previews().at(-1)).toEqual({ action: 'preview', email: { design: 'color' }, sample: 'announcement', language: 'es' });
    expect(call.mock.calls.slice(0, 2).map(([, body]) => body.action)).toEqual(['list', 'preview']);
    await act(async () => answerFirst({ subject: 'late answer', html: '<p>Late</p>' }));
    expect(screen.queryByText('late answer')).toBeNull();
  });

  it('offers a ticket order in place of a sign-up on a conference site', async () => {
    site.features = {};
    await open(null);
    expect([...screen.getByLabelText('Email').options].map((option) => option.value)).toEqual(['order', 'announcement', 'code']);
  });

  it('sends one test for repeated clicks, and keeps its key only when the reply was lost', async () => {
    await open({ design: 'color' });
    const button = screen.getByRole('button', { name: 'Send a test' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText('Test sent to me@example.org.')).toBeInTheDocument();
    expect(tests()).toHaveLength(1);
    // A repeat asks again with the same key; a reload would drop the picked design.
    expect(call.mock.calls.find(([, body]) => body.action === 'test')[2]).toEqual({ alreadyDone: 'resend' });

    call.mockRejectedValueOnce(new AdminApiError({ code: 'unconfirmed', status: 504, message: 'No answer.' }));
    fireEvent.click(button);
    await screen.findByText('No answer.');
    call.mockRejectedValueOnce(new AdminApiError({ code: 'send-failed', status: 502, message: 'Not sent.' }));
    fireEvent.click(button);
    await screen.findByText('Not sent.');
    fireEvent.click(button);
    await waitFor(() => expect(tests()).toHaveLength(4));
    const keys = tests().map((body) => body.submissionKey);
    expect(keys[1]).not.toBe(keys[0]);
    expect(keys[2]).toBe(keys[1]);
    expect(keys[3]).not.toBe(keys[2]);
  });

  it('sends a test to the chosen person, with a key of its own', async () => {
    await open({ design: 'color' });
    const button = screen.getByRole('button', { name: 'Send a test' });
    const select = screen.getByRole('combobox', { name: 'Send the test to' });
    expect(within(select).getAllByRole('option').map((option) => option.textContent)).toEqual(['You', 'Dana Lee (dana@example.org)']);
    call.mockRejectedValueOnce(new AdminApiError({ code: 'unconfirmed', status: 0, message: 'No answer.' }));
    fireEvent.click(button);
    await screen.findByText('No answer.');
    fireEvent.change(select, { target: { value: 'dana@example.org' } });
    fireEvent.click(button);
    expect(await screen.findByText('Test sent to dana@example.org.')).toBeInTheDocument();
    expect(tests().map((body) => body.to)).toEqual([undefined, 'dana@example.org']);
    expect(tests()[1].submissionKey).not.toBe(tests()[0].submissionKey);
  });

  it('gives another email its own key after a lost reply', async () => {
    await open({ design: 'color' });
    const button = screen.getByRole('button', { name: 'Send a test' });
    call.mockRejectedValueOnce(new AdminApiError({ code: 'unconfirmed', status: 0, message: 'No answer.' }));
    fireEvent.click(button);
    await screen.findByText('No answer.');
    fireEvent.click(screen.getByRole('radio', { name: 'Detail card' }));
    await screen.findByText('signup ticket');
    fireEvent.click(button);
    await waitFor(() => expect(tests()).toHaveLength(2));
    expect(tests()[1].submissionKey).not.toBe(tests()[0].submissionKey);
  });

  it('shows the other design when somebody saved one meanwhile', async () => {
    await open(null);
    fireEvent.click(screen.getByRole('radio', { name: 'Color header' }));
    call.mockImplementation(async (name) => {
      if (name === 'updateEmailDesign') throw new AdminApiError({ code: 'edit-conflict', status: 409, message: 'Someone else changed this.', conflict: { fields: ['design'] } });
      return { subject: 's', html: '<p>Hi</p>' };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText(/Someone else changed this/)).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Color header' })).toBeChecked();
  });

  it('changes the look for email only, and goes back to the look of the site with one button', async () => {
    await open({ design: 'picture', updatedAt: 'x', updatedBy: 'y' });
    const reset = screen.getByRole('button', { name: 'Use the look of your site' });
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(reset).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Header picture: none' }));
    // The preview shows the picture before it has a description; a save waits for one.
    await waitFor(() => expect(previews().at(-1).email.headerImage).toBe('cms-images/abc/room.jpg'));
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Picture description'), { target: { value: 'A full room' } });
    fireEvent.change(screen.getByLabelText('Title font'), { target: { value: 'cabin' } });
    fireEvent.change(screen.getByLabelText('Button color'), { target: { value: 'blue' } });
    expect(screen.getByText(/six letters or digits/)).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Button color'), { target: { value: '' } });
    fireEvent.click(save);
    await waitFor(() => expect(saves()).toHaveLength(1));
    const own = { design: 'picture', headerImage: 'cms-images/abc/room.jpg', alt: 'A full room', headingFont: 'cabin' };
    expect(saves()[0].email).toEqual(own);
    await waitFor(() => expect(reset).toBeEnabled());

    fireEvent.click(reset);
    expect(reset).toBeDisabled();
    fireEvent.click(save);
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1].email).toEqual({ design: 'picture' });
    expect(saves()[1].expected).toEqual(own);
  });

  it('marks and links the field a refused save names, in one alert, until it changes (issue 2616)', async () => {
    // functions/src/admin/config.cjs joins the shared check's lines; this
    // server's check refuses a font the page offered.
    const words = validateEmailDesign({ design: 'picture', headingFont: 'no-such-font', bodyFont: 'no-such-font' }).errors;
    expect(words).toEqual([expect.stringMatching(/^headingFont: /), expect.stringMatching(/^bodyFont: /)]);
    const answer = call.getMockImplementation();
    call.mockImplementation(async (name, body) => {
      if (name === 'updateEmailDesign') throw new AdminApiError({ code: 'bad-request', status: 400, message: words.join('; ') });
      return answer(name, body);
    });
    await open({ design: 'picture', updatedAt: 'x', updatedBy: 'y' });
    const font = screen.getByLabelText('Title font');
    fireEvent.change(font, { target: { value: 'cabin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    const alert = await screen.findByRole('alert');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    await waitFor(() => expect(alert).toHaveFocus());
    const reason = `${words[0].slice('headingFont: '.length).replace(/^./, (letter) => letter.toUpperCase())}.`;
    expect(font).toHaveAttribute('aria-invalid', 'true');
    expect(font).toHaveAccessibleDescription(reason);
    // Both fonts are refused in the same words: one link each, in page order.
    const links = within(alert).getAllByRole('button', { name: reason });
    expect(links).toHaveLength(2);
    fireEvent.click(links[0]);
    expect(font).toHaveFocus();
    // Correcting one refused field, or typing in another, keeps the focus there.
    const body = screen.getByLabelText('Text font');
    body.focus();
    fireEvent.change(body, { target: { value: 'cabin' } });
    await act(async () => {});
    expect(body).toHaveFocus();
    expect(body).not.toHaveAttribute('aria-invalid');
    expect(screen.getByRole('alert')).toBe(alert);
    const [opening] = screen.getAllByLabelText('Opening words');
    opening.focus();
    fireEvent.change(opening, { target: { value: 'Welcome to the summit.' } });
    await act(async () => {});
    expect(opening).toHaveFocus();
    expect(screen.getByRole('alert')).toBe(alert);
    font.focus();
    fireEvent.change(font, { target: { value: 'merriweather' } });
    expect(font).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps a picture without a description on screen when another design is picked', async () => {
    await open({ design: 'picture' });
    fireEvent.click(screen.getByRole('button', { name: 'Header picture: none' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Detail card' }));
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(save).toBeDisabled();
    expect(screen.getByText('Describe the picture.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Picture description'), { target: { value: 'A full room' } });
    expect(save).toBeEnabled();
  });

  it('shows the stored choice when somebody replaced the picture during a save', async () => {
    const opened = { design: 'picture', headerImage: 'cms-images/abc/room.jpg', alt: 'A full room' };
    const stored = { ...opened, headerImage: 'cms-images/def/hall.jpg', alt: 'A hall', headingFont: 'cabin' };
    const at = '2026-10-09T12:00:00.000Z';
    await open({ ...opened, updatedAt: '2026-10-09T11:00:00.000Z' });
    fireEvent.change(screen.getByLabelText('Title font'), { target: { value: 'cabin' } });
    await waitFor(() => expect(previews()).toHaveLength(2));
    let reply;
    call.mockImplementationOnce(() => new Promise((resolve) => { reply = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await act(async () => pushDoc({ ...stored, updatedAt: at }));
    await act(async () => reply({ saved: stored, updatedAt: at }));
    expect(showToast).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Header picture: cms-images/def/hall.jpg' })).toBeInTheDocument();
    expect(screen.getByLabelText('Picture description')).toHaveValue('A hall');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('drops the description when the path of the picture is erased', async () => {
    await open({ design: 'picture', headerImage: 'cms-images/abc/room.jpg', alt: 'A full room' });
    fireEvent.click(screen.getByRole('button', { name: 'Erase Header picture' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0].email).toEqual({ design: 'picture' });
  });

  it('writes words in both languages, shows them in that email and language, and saves them with no design chosen', async () => {
    await open(null);
    await waitFor(() => expect(screen.getAllByLabelText('Subject')[0]).toHaveAttribute('placeholder', 'Shipped subject'));
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'code' } });
    await screen.findByText('code undefined');
    // Another sample in the preview leaves the fields as they are.
    expect(screen.getAllByLabelText('Subject')[1]).toHaveAttribute('placeholder', 'Asunto');
    fireEvent.change(screen.getAllByLabelText('Opening words')[1], { target: { value: 'Hola a {{event_title}}' } });
    await waitFor(() => expect(previews().at(-1)).toEqual({ action: 'preview', email: { signup_es_opening: 'Hola a {{event_title}}' }, sample: 'signup', language: 'es' }));
    fireEvent.change(screen.getAllByLabelText('Subject')[0], { target: { value: 'Hi {{name}}' } });
    const save = screen.getByRole('button', { name: 'Save changes' });
    expect(screen.getByText('Use only {{event_title}} between double braces.')).toBeInTheDocument();
    expect(save).toBeDisabled();
    fireEvent.change(screen.getAllByLabelText('Subject')[0], { target: { value: '' } });
    fireEvent.click(save);
    await waitFor(() => expect(saves()).toEqual([{ email: { signup_es_opening: 'Hola a {{event_title}}' }, expected: {} }]));
    expect(screen.getByText('Your emails keep their present look until you save a design.')).toBeInTheDocument();
    // Back to the shipped words, which leaves nothing chosen.
    fireEvent.change(screen.getAllByLabelText('Opening words')[1], { target: { value: '' } });
    await waitFor(() => expect(save).toBeEnabled());
    fireEvent.click(save);
    await waitFor(() => expect(saves()).toHaveLength(2));
    expect(saves()[1].email).toEqual({});
  });

  it('keeps the words when the look goes back to the look of the site', async () => {
    site.features = {};
    await open({ design: 'color', headingFont: 'cabin', order_en_closing: 'See you soon.' });
    expect(screen.getAllByLabelText('Closing words')[0]).toHaveValue('See you soon.');
    fireEvent.click(screen.getByRole('button', { name: 'Use the look of your site' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(saves()).toHaveLength(1));
    expect(saves()[0].email).toEqual({ design: 'color', order_en_closing: 'See you soon.' });
  });

  it('says why an email shows no picture', async () => {
    call.mockImplementation(async () => ({ subject: 's', html: '<p>Hi</p>', found: { logo: true, picture: false }, people: [] }));
    await open({ design: 'picture' });
    expect(await screen.findByText(/Your home page has no picture that an email can show/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Look again' }));
    await waitFor(() => expect(previews()).toHaveLength(2));
  });
});
