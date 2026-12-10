// The coming-soon editor's save path: it sends only the changed
// comingSoonPage fields through updateEventConfig, with the stored values
// the server compares, and blank fields save as null (the built-in text).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const callMock = vi.fn();
vi.mock('../adminApi.js', async (importOriginal) => ({
  ...(await importOriginal()),
  useAdminApi: () => callMock,
}));
vi.mock('../../contexts/ToastContext.jsx', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
let eventConfig;
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig, sources: { event: 'live' } }),
}));
vi.mock('../editHold.jsx', () => ({ EditHold: ({ children }) => children }));
const previewed = vi.hoisted(() => ({ page: null }));
vi.mock('../components/ComingSoonPreview.jsx', () => ({
  default: ({ page }) => { previewed.page = page; return null; },
}));

import AdminComingSoon, { toForm, toPage } from './AdminComingSoon.jsx';

const page = () => render(<MemoryRouter><AdminComingSoon /></MemoryRouter>);
const saveBar = () => screen.queryByRole('region', { name: 'Unsaved changes' });
const sent = () => callMock.mock.calls.find(([name]) => name === 'updateEventConfig')?.[1].event;

beforeEach(() => {
  eventConfig = { name: 'Example Summit' };
  callMock.mockReset();
  callMock.mockResolvedValue({ ok: true });
  previewed.page = null;
});

describe('AdminComingSoon', () => {
  it('opens an unedited site with blank fields, both buttons on and nothing to save', () => {
    page();
    expect(screen.getByLabelText(/^Label/)).toHaveValue('');
    expect(screen.getByLabelText(/^Headline/)).toHaveAttribute('placeholder', 'Example Summit');
    expect(screen.getByRole('switch', { name: 'Show the registration button' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Show the pitch button' })).toBeChecked();
    expect(saveBar()).toBeNull();
    expect(previewed.page).toEqual({
      label: null, headline: null, message: null, image: null, imageAlt: null,
      imageLayout: null, imageFade: null, imageFocusX: null, imageFocusY: null,
      showRegistration: true, showPitch: true,
    });
    expect(screen.queryByRole('combobox', { name: /Layout/ })).toBeNull();
  });

  it('sends only the edited fields, with the stored values the server compares', async () => {
    page();
    fireEvent.change(screen.getByLabelText(/^Label/), { target: { value: 'Opening in spring' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Show the pitch button' }));
    expect(previewed.page).toMatchObject({ label: 'Opening in spring', showPitch: false });
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()).toEqual({
      changes: { comingSoonPage: { label: 'Opening in spring', showPitch: false } },
      expected: { comingSoonPage: { label: null, showPitch: null } },
    });
    expect(await screen.findByText('Saved. The coming-soon page shows it now.')).toBeTruthy();
  });

  it('saves a cleared field as null, so the page shows its built-in text again', async () => {
    eventConfig = { name: 'Example Summit', comingSoonPage: { headline: 'See you in May', showRegistration: false } };
    page();
    expect(screen.getByLabelText(/^Headline/)).toHaveValue('See you in May');
    fireEvent.change(screen.getByLabelText(/^Headline/), { target: { value: '   ' } });
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()).toEqual({
      changes: { comingSoonPage: { headline: null } },
      expected: { comingSoonPage: { headline: 'See you in May', $present: true } },
    });
  });

  it('round-trips stored values through the form unchanged', () => {
    const stored = {
      label: 'Soon', headline: 'May', message: '<p>Hi</p>', image: 'cms-images/a1/x.jpg', imageAlt: 'Hall',
      imageLayout: 'background', imageFade: 20, imageFocusX: 30, imageFocusY: 70,
      showRegistration: false, showPitch: true,
    };
    expect(toPage(toForm(stored))).toEqual(stored);
    // Beside the text there is no fade; with no picture its settings clear.
    expect(toPage(toForm({ ...stored, imageLayout: 'left' })).imageFade).toBeNull();
    expect(toPage({ ...toForm(stored), image: '' })).toMatchObject({
      image: null, imageAlt: null, imageLayout: null, imageFade: null, imageFocusX: null, imageFocusY: null,
    });
  });

  it('offers the layout, fade and focal point once there is a picture, and sends them', async () => {
    eventConfig = { name: 'Example Summit', comingSoonPage: { image: 'cms-images/a1/x.jpg', imageAlt: 'Hall' } };
    page();
    const layout = screen.getByRole('combobox', { name: /Layout/ });
    expect(layout).toHaveValue('right');
    expect(screen.queryByRole('slider', { name: /Fade/ })).toBeNull();
    fireEvent.change(layout, { target: { value: 'background' } });
    fireEvent.change(screen.getByRole('slider', { name: /Fade/ }), { target: { value: '10' } });
    fireEvent.change(screen.getByRole('slider', { name: /Focal point down/ }), { target: { value: '80' } });
    expect(previewed.page).toMatchObject({ imageLayout: 'background', imageFade: 10, imageFocusY: 80 });
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent().changes).toEqual({
      comingSoonPage: { imageLayout: 'background', imageFade: 10, imageFocusY: 80 },
    });
  });
});
