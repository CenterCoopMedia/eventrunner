// The speaker headshot field (issue #22) — the wizard's counterpart to
// ProfilePhotoField, uploading through speakerPhotoUpload (server-authorized;
// speaker-photos/ is `write: if false` in storage.rules) instead of a direct
// Storage SDK PUT.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { chooseAndApplyCrop, installPhotoCropStubs, uninstallPhotoCropStubs } from '../../test/photoCropStubs.js';
import { BRAND_UTILITY_PREFIX } from '../../test/retiredUtilityNames.js';

const uploadSpeakerPhotoMock = vi.fn(async ({ speakerId }) => ({
  path: `speaker-photos/${speakerId}/photo.png`,
}));
vi.mock('../../lib/speakerProfileApi.js', async () => {
  const actual = await vi.importActual('../../lib/speakerProfileApi.js');
  return {
    ...actual,
    uploadSpeakerPhoto: (...args) => uploadSpeakerPhotoMock(...args),
  };
});

const { default: SpeakerPhotoField } = await import('./SpeakerPhotoField.jsx');

const user = { getIdToken: async () => 't' };

beforeEach(() => {
  uploadSpeakerPhotoMock.mockClear();
  installPhotoCropStubs();
});

afterEach(() => {
  uninstallPhotoCropStubs();
});

function pick(file) {
  fireEvent.change(screen.getByLabelText(/Upload a photo|Replace photo/), {
    target: { files: [file] },
  });
}

describe('SpeakerPhotoField', () => {
  it('renders the placeholder as a square portrait on the brand radius, never a circle', () => {
    render(<SpeakerPhotoField user={user} speakerId="rae" value="" onChange={vi.fn()} />);
    const stub = screen
      .getAllByText('None')
      .find((node) => node.className.includes('rounded-brand'));
    expect(stub).toBeTruthy();
    expect(stub).toHaveClass('rounded-brand');
    expect(stub).not.toHaveClass('rounded-full');
  });

  it('renders an uploaded photo as a square portrait on the brand radius', () => {
    render(
      <SpeakerPhotoField
        user={user}
        speakerId="rae"
        value="speaker-photos/rae/photo.png"
        onChange={vi.fn()}
      />,
    );
    const image = screen.getByAltText('Your current speaker photo');
    expect(image).toHaveClass('rounded-brand');
    expect(image).not.toHaveClass('rounded-full');
  });

  it('reads the tier 2 role tokens, not the old compatibility names (issue 247)', () => {
    render(
      <SpeakerPhotoField
        user={user}
        speakerId="rae"
        value="speaker-photos/rae/photo.png"
        onChange={vi.fn()}
      />,
    );
    const image = screen.getByAltText('Your current speaker photo');
    expect(image).toHaveClass('bg-surface-alt');
    expect(image.className).not.toMatch(BRAND_UTILITY_PREFIX);
    const upload = screen.getByText('Replace photo').closest('label');
    expect(upload).toHaveClass('bg-surface');
    expect(upload).toHaveClass('text-text-primary');
    expect(upload).toHaveClass('border-text-primary/20');
    expect(upload.className).not.toMatch(BRAND_UTILITY_PREFIX);
  });

  it('draws a visible ring on the label when the hidden file input has keyboard focus', () => {
    // The real <input type="file"> stays keyboard-operable but is visually
    // hidden (sr-only); the label immediately after it in the markup is
    // what carries the ring — index.css's
    // `.file-input-label:has(+ input:focus-visible)` rule reads this class.
    render(<SpeakerPhotoField user={user} speakerId="rae" value="" onChange={vi.fn()} />);
    const label = screen.getByText('Upload a photo').closest('label');
    expect(label.tagName).toBe('LABEL');
    expect(label).toHaveClass('file-input-label');
  });

  it('uploads to the speaker’s own folder through speakerPhotoUpload, after the crop, and reports the path', async () => {
    const onChange = vi.fn();
    render(<SpeakerPhotoField user={user} speakerId="rae" value="" onChange={onChange} />);
    await chooseAndApplyCrop(new File(['x'], 'me.png', { type: 'image/png' }), /your speaker photo/);

    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(uploadSpeakerPhotoMock.mock.calls[0][0]).toMatchObject({ user, speakerId: 'rae' });
    expect(onChange).toHaveBeenCalledWith('speaker-photos/rae/photo.png');
  });

  it('refuses a type the endpoint refuses, without calling the upload', async () => {
    const onChange = vi.fn();
    render(<SpeakerPhotoField user={user} speakerId="rae" value="" onChange={onChange} />);
    pick(new File(['x'], 'me.svg', { type: 'image/svg+xml' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/PNG, JPEG, WEBP/);
    expect(uploadSpeakerPhotoMock).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('clears the path on remove without calling the upload endpoint', () => {
    const onChange = vi.fn();
    render(
      <SpeakerPhotoField user={user} speakerId="rae" value="speaker-photos/rae/photo.png" onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove photo' }));
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('reports a failed upload rather than pretending it worked', async () => {
    uploadSpeakerPhotoMock.mockRejectedValueOnce(new Error('You may only upload a photo for your own speaker profile.'));
    const onChange = vi.fn();
    render(<SpeakerPhotoField user={user} speakerId="rae" value="" onChange={onChange} />);
    await chooseAndApplyCrop(new File(['x'], 'me.png', { type: 'image/png' }), /your speaker photo/);

    expect(await screen.findByRole('alert')).toHaveTextContent(/own speaker profile/);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('stays busy from the crop until the upload finishes', async () => {
    let release;
    uploadSpeakerPhotoMock.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ path: 'speaker-photos/rae/photo.png' });
    }));
    const onBusyChange = vi.fn();
    const onChange = vi.fn();
    render(
      <SpeakerPhotoField
        user={user}
        speakerId="rae"
        value=""
        onChange={onChange}
        onBusyChange={onBusyChange}
      />,
    );
    pick(new File(['x'], 'me.png', { type: 'image/png' }));
    expect(await screen.findByRole('application', { name: /position the crop/i })).toBeInTheDocument();
    expect(onBusyChange).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByRole('button', { name: 'Use this crop' }));
    await waitFor(() => expect(uploadSpeakerPhotoMock).toHaveBeenCalled());
    expect(onChange).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('speaker-photos/rae/photo.png'));
    expect(onBusyChange).toHaveBeenLastCalledWith(false);
  });

  it('opens the crop step between the picker and the upload, and Cancel uploads nothing', async () => {
    const onChange = vi.fn();
    render(<SpeakerPhotoField user={user} speakerId="rae" value="" onChange={onChange} />);
    pick(new File(['x'], 'me.png', { type: 'image/png' }));

    expect(
      await screen.findByRole('application', { name: /position the crop/i }),
    ).toBeInTheDocument();
    expect(uploadSpeakerPhotoMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByLabelText(/Upload a photo/)).toBeInTheDocument();
    expect(uploadSpeakerPhotoMock).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();
  });
});
