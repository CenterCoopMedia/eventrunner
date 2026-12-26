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
let liveEventConfig;
let sources;
vi.mock('../../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig, features: {}, liveEventConfig, sources }),
}));
// The real editor rewrites some stored markup on load; this one turns
// &nbsp; into a space and reports it, as RichTextEditor does.
vi.mock('../components/RichTextEditor.jsx', async () => {
  const { useEffect } = await import('react');
  return {
    default: function RichTextEditorStub({ value, onNormalize }) {
      useEffect(() => {
        if (value?.includes('&nbsp;')) onNormalize(value, value.replaceAll('&nbsp;', ' '));
      }, [value, onNormalize]);
      return null;
    },
  };
});
vi.mock('../editHold.jsx', () => ({ EditHold: ({ children }) => children }));
const previewed = vi.hoisted(() => ({ page: null }));
vi.mock('../components/ComingSoonPreview.jsx', () => ({
  default: ({ page, children }) => { previewed.page = page; return children ?? null; },
}));

import AdminComingSoon, { toForm, toPage } from './AdminComingSoon.jsx';

const page = () => render(<MemoryRouter><AdminComingSoon /></MemoryRouter>);
const saveBar = () => screen.queryByRole('region', { name: 'Unsaved changes' });
const sent = () => callMock.mock.calls.find(([name]) => name === 'updateEventConfig')?.[1].event;

beforeEach(() => {
  eventConfig = { name: 'Example Summit' };
  liveEventConfig = undefined;
  sources = { event: 'live' };
  callMock.mockReset();
  callMock.mockResolvedValue({ ok: true });
  previewed.page = null;
});

describe('AdminComingSoon', () => {
  it('opens an unedited site with blank fields, both buttons on and nothing to save', () => {
    page();
    expect(screen.getByRole('textbox', { name: /^Label/ })).toHaveValue('');
    expect(screen.getByLabelText(/^Headline/)).toHaveAttribute('placeholder', 'Example Summit');
    expect(screen.getByRole('switch', { name: 'Show the registration button' })).toBeChecked();
    expect(screen.getByRole('switch', { name: 'Show the pitch button' })).toBeChecked();
    expect(saveBar()).toBeNull();
    expect(previewed.page).toEqual({
      label: null, labelStyle: 'text', labelSize: 'medium', labelTilt: 'none', dateSize: 'medium',
      headline: null, message: null, image: null, imageDark: null, alt: null,
      imageLayout: null, imageFade: null, imageFocusX: null, imageFocusY: null,
      showRegistration: true, showPitch: true, actionsFirst: false,
    });
    expect(screen.queryByRole('combobox', { name: /Layout/ })).toBeNull();
  });

  it('sends only the edited fields, with the stored values the server compares', async () => {
    page();
    fireEvent.change(screen.getByRole('textbox', { name: /^Label/ }), { target: { value: 'Opening in spring' } });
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

  // #2002: this editor writes the live settings, not a draft.
  it('says beside Save changes that saving updates the live site', () => {
    page();
    fireEvent.change(screen.getByRole('textbox', { name: /^Label/ }), { target: { value: 'Opening in spring' } });
    const save = within(saveBar()).getByRole('button', { name: 'Save changes' });
    expect(save).toHaveAccessibleDescription('Saving updates the live site.');
    expect(within(saveBar()).getByText('Saving updates the live site.')).toBeVisible();
  });

  it('links a field the server refused to the field (issue 2551)', async () => {
    callMock.mockRejectedValue(Object.assign(new Error('refused'), {
      status: 400, code: 'invalid-argument', fieldErrors: [{ field: 'comingSoonPage.headline', message: 'Headline: must be at most 120 characters' }],
    }));
    page();
    fireEvent.change(screen.getByLabelText(/^Headline/), { target: { value: 'See you in May' } });
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));
    const link = await screen.findByRole('button', { name: 'Headline: must be at most 120 characters' });
    fireEvent.click(link);
    expect(screen.getByLabelText(/^Headline/)).toHaveFocus();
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

  it('saves the button place, off by default (issue 2006)', async () => {
    page();
    const place = screen.getByRole('switch', { name: 'Put the buttons before the message' });
    expect(place).not.toBeChecked();
    fireEvent.click(place);
    expect(previewed.page).toMatchObject({ actionsFirst: true });
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent()).toEqual({
      changes: { comingSoonPage: { actionsFirst: true } },
      expected: { comingSoonPage: { actionsFirst: null } },
    });
  });

  it('round-trips stored values through the form unchanged', () => {
    const stored = {
      label: 'Soon', labelStyle: 'tag', labelSize: 'large', labelTilt: 'right', dateSize: 'xlarge', headline: 'May', message: '<p>Hi</p>', image: 'cms-images/a1/x.jpg', imageDark: 'cms-images/a1/x-night.jpg', alt: 'Hall',
      imageLayout: 'background', imageFade: 20, imageFocusX: 30, imageFocusY: 70,
      showRegistration: false, showPitch: true, actionsFirst: true,
    };
    expect(toPage(toForm(stored))).toEqual(stored);
    // Beside the text there is no fade; with no picture its settings clear.
    expect(toPage(toForm({ ...stored, imageLayout: 'left' })).imageFade).toBeNull();
    expect(toPage({ ...toForm(stored), image: '' })).toMatchObject({
      image: null, imageDark: null, alt: null, imageLayout: null, imageFade: null, imageFocusX: null, imageFocusY: null,
    });
  });

  it('styles the label as a leaning tag or hides it, keeping its size and lean (issue 2090)', async () => {
    page();
    expect(screen.queryByRole('combobox', { name: /Tag lean/ })).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: /Label style/ }), { target: { value: 'tag' } });
    fireEvent.change(screen.getByRole('combobox', { name: /Tag lean/ }), { target: { value: 'left' } });
    fireEvent.change(screen.getByRole('combobox', { name: /Label size/ }), { target: { value: 'large' } });
    expect(previewed.page).toMatchObject({ labelStyle: 'tag', labelSize: 'large', labelTilt: 'left' });
    fireEvent.change(screen.getByRole('combobox', { name: /Label style/ }), { target: { value: 'hidden' } });
    expect(screen.queryByRole('combobox', { name: /Label size/ })).toBeNull();
    expect(screen.queryByRole('combobox', { name: /Tag lean/ })).toBeNull();
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent()).toBeTruthy());
    // The size and lean stay saved, so showing the label again restores them.
    expect(sent().changes).toEqual({ comingSoonPage: { labelStyle: 'hidden', labelSize: 'large', labelTilt: 'left' } });
  });

  it('removes the old dark picture with a replaced image, says so, and puts both back on request (issue 2055)', async () => {
    eventConfig = { name: 'Example Summit', comingSoonPage: { image: 'cms-images/a1/x.jpg', imageDark: 'cms-images/a1/x-night.jpg', alt: 'Hall' } };
    page();
    expect(screen.queryByText(/removed with the old picture/)).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Image$/), { target: { value: 'cms-images/a1/y.jpg' } });
    expect(screen.getByText(/The picture for dark mode was removed with the old picture/)).toBeTruthy();
    expect(previewed.page).toMatchObject({ image: 'cms-images/a1/y.jpg', imageDark: null });
    fireEvent.click(screen.getByRole('button', { name: 'Put the old picture back' }));
    expect(screen.queryByText(/removed with the old picture/)).toBeNull();
    expect(previewed.page).toMatchObject({ image: 'cms-images/a1/x.jpg', imageDark: 'cms-images/a1/x-night.jpg', alt: 'Hall' });
    expect(saveBar()).toBeNull();
    fireEvent.change(screen.getByLabelText(/^Image$/), { target: { value: 'cms-images/a1/y.jpg' } });
    fireEvent.change(screen.getByLabelText(/^Image description/), { target: { value: 'Lobby' } });
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent()).toBeTruthy());
    expect(sent().changes).toEqual({ comingSoonPage: { image: 'cms-images/a1/y.jpg', imageDark: null, alt: 'Lobby' } });
  });

  it('offers the layout, fade and focal point once there is a picture, and sends them', async () => {
    eventConfig = { name: 'Example Summit', comingSoonPage: { image: 'cms-images/a1/x.jpg', alt: 'Hall' } };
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

  it('shows what the site has on Discard after a lost answer', async () => {
    eventConfig = { name: 'Example Summit', comingSoonPage: { label: 'Old label' } };
    const view = page();
    fireEvent.change(screen.getByRole('textbox', { name: /^Label/ }), { target: { value: 'New label' } });
    callMock.mockRejectedValueOnce(Object.assign(new Error('lost'), { status: 504 }));
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Save changes' }));
    await screen.findByText(/could not tell if this was saved/i);
    eventConfig = { name: 'Example Summit', comingSoonPage: { label: 'New label' } };
    view.rerender(<MemoryRouter><AdminComingSoon /></MemoryRouter>);
    fireEvent.click(within(saveBar()).getByRole('button', { name: 'Discard' }));
    expect(screen.getByRole('textbox', { name: /^Label/ })).toHaveValue('New label');
    expect(saveBar()).toBeNull();
  });

  it('takes the live copy over the build snapshot when the editor only cleaned up the message', () => {
    sources = { event: 'snapshot' };
    eventConfig = { name: 'Example Summit', comingSoonPage: { headline: 'From the build', message: '<p>a&nbsp;b</p>' } };
    const { rerender } = page();
    expect(screen.getByLabelText(/^Headline/)).toHaveValue('From the build');
    sources = { event: 'live' };
    liveEventConfig = { name: 'Example Summit', comingSoonPage: { headline: 'Saved since', message: '<p>a&nbsp;b</p>' } };
    rerender(<MemoryRouter><AdminComingSoon /></MemoryRouter>);
    expect(screen.getByLabelText(/^Headline/)).toHaveValue('Saved since');
    expect(saveBar()).toBeNull();
  });

  it('clears the description when a different image path is typed', () => {
    eventConfig = { name: 'Example Summit', comingSoonPage: { image: 'cms-images/a1/x.jpg', alt: 'Hall' } };
    page();
    expect(screen.getByLabelText(/^Image description/)).toHaveValue('Hall');
    fireEvent.change(screen.getByDisplayValue('cms-images/a1/x.jpg'), { target: { value: 'cms-images/b2/y.jpg' } });
    expect(screen.getByLabelText(/^Image description/)).toHaveValue('');
  });

  it('keeps the description when only spaces around the same path change', () => {
    eventConfig = { name: 'Example Summit', comingSoonPage: { image: 'cms-images/a1/x.jpg', alt: 'Hall' } };
    page();
    const path = screen.getByDisplayValue('cms-images/a1/x.jpg');
    fireEvent.change(path, { target: { value: ' cms-images/a1/x.jpg ' } });
    expect(screen.getByLabelText(/^Image description/)).toHaveValue('Hall');
    fireEvent.change(path, { target: { value: 'cms-images/a1/x.jpg' } });
    expect(screen.getByLabelText(/^Image description/)).toHaveValue('Hall');
    expect(saveBar()).toBeNull();
  });
});
