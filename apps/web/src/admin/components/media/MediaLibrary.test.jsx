// The media library and its picker (issue #24).
//
// What is pinned here: the library lists what media_assets holds; upload
// goes through the mediaUpload ENDPOINT (never a client Storage write, which
// storage.rules deny for cms-images/ and branding/); the delete flow shows
// the usage list before it destroys anything and only force-deletes after a
// second, explicit press; and ImagePicker hands its caller the object PATH.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const call = vi.fn();
let assets;
let pushAssets;
// The caller's tier (issue 186): the Branding drawer reads it to decide
// whether it offers the write controls at all.
let adminTier = 'operator';

vi.mock('../../../contexts/AuthContext.jsx', () => ({
  useAuth: () => ({ adminTier, adminStatus: 'admin', isOperator: adminTier === 'operator' }),
}));
vi.mock('../../adminApi.js', async () => {
  const actual = await vi.importActual('../../adminApi.js');
  return { ...actual, useAdminApi: () => call };
});
vi.mock('../../adminSource.js', () => ({
  subscribeAdminCollection: (_name, onNext) => {
    pushAssets = onNext;
    onNext(assets);
    return () => {};
  },
}));
vi.mock('../../../lib/mediaUpload.js', async () => {
  const actual = await vi.importActual('../../../lib/mediaUpload.js');
  return {
    ...actual,
    // Only the file read is faked; the size and type checks run for real
    // (lib/mediaSource.test.js covers them).
    fileToBase64: vi.fn(async () => 'ZmFrZQ=='),
  };
});

const { default: MediaLibrary } = await import('./MediaLibrary.jsx');
const { default: ImagePicker } = await import('./ImagePicker.jsx');
const { AdminApiError } = await import('../../adminApi.js');

const HERO = {
  id: 'asset-1',
  path: 'cms-images/asset-1/hero.png',
  folder: 'cms-images',
  filename: 'hero.png',
  title: 'Hero',
  alt: 'The venue',
  contentType: 'image/png',
  size: 2048,
  uploadedBy: 'admin@example.org',
  createdAt: new Date('2026-08-01T00:00:00Z'),
};

const LOGO = {
  ...HERO,
  id: 'asset-2',
  path: 'branding/asset-2/logo.png',
  folder: 'branding',
  filename: 'logo.png',
  title: 'Logo',
  alt: '',
  createdAt: new Date('2026-08-02T00:00:00Z'),
};

beforeEach(() => {
  assets = [HERO, LOGO];
  adminTier = 'operator';
  call.mockReset();
  call.mockImplementation(async (name) => {
    if (name === 'scanMediaUsage') return { usage: { [HERO.path]: [] } };
    return {};
  });
});

describe('MediaLibrary', () => {
  it('lists only the assets in the requested folder', async () => {
    render(<MediaLibrary folder="cms-images" />);
    expect(await screen.findByText('Hero')).toBeInTheDocument();
    expect(screen.queryByText('Logo')).not.toBeInTheDocument();
  });

  it('flags an asset with no alt text', async () => {
    render(<MediaLibrary folder="branding" />);
    expect(await screen.findByText('No image description')).toBeInTheDocument();
  });

  it('names each card by its label and filename first, and keeps the description after (issue 2011)', async () => {
    const ALTERNATE = { ...HERO, id: 'asset-3', path: 'cms-images/asset-3/hero-wide.png', filename: 'hero-wide.png', title: 'Hero wide' };
    const UNLABELLED = { ...HERO, id: 'asset-4', path: 'cms-images/asset-4/hero-square.png', filename: 'hero-square.png', title: '' };
    const SAME = { ...HERO, id: 'asset-5', path: 'cms-images/asset-5/hero-tall.png', filename: 'hero-tall.png', title: 'hero-tall.png' };
    assets = [HERO, ALTERNATE, UNLABELLED, SAME];
    render(<MediaLibrary folder="cms-images" />);
    // Two exports with one image description differ from the first word.
    const hero = await screen.findByRole('button', { name: 'Hero hero.png' });
    expect(hero).toHaveAccessibleDescription('The venue 2 KB');
    expect(screen.getByRole('button', { name: 'Hero wide hero-wide.png' })).toHaveAccessibleDescription('The venue 2 KB');
    // No label: the filename alone, said once.
    expect(screen.getByRole('button', { name: 'hero-square.png' })).toBeInTheDocument();
    expect(screen.getAllByText('hero-square.png')).toHaveLength(1);
    // A label that is the filename is not repeated either.
    expect(screen.getByRole('button', { name: 'hero-tall.png' })).toBeInTheDocument();
    expect(screen.getAllByText('hero-tall.png')).toHaveLength(1);
    // The thumbnail keeps its description.
    expect(within(hero).getByRole('img', { hidden: true })).toHaveAttribute('alt', 'The venue');
  });

  it('describes a card with no image description as missing one', async () => {
    render(<MediaLibrary folder="branding" />);
    expect(await screen.findByRole('button', { name: 'Logo logo.png' })).toHaveAccessibleDescription(/No image description/);
  });

  it('filters on search', async () => {
    render(<MediaLibrary folder="cms-images" />);
    await screen.findByText('Hero');
    fireEvent.change(screen.getByLabelText('Search the library'), {
      target: { value: 'nothing-matches' },
    });
    expect(screen.getByText('Nothing matches that search')).toBeInTheDocument();
  });

  it('uploads through the mediaUpload endpoint, never a client storage write', async () => {
    call.mockImplementation(async (name) => {
      if (name === 'mediaUpload') return { asset: { ...HERO, filename: 'new.png' } };
      return { usage: {} };
    });
    render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(screen.getByRole('button', { name: 'Upload a file' }));

    const file = new File(['x'], 'new.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('File'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Image description'), {
      target: { value: 'A new picture' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    await waitFor(() => expect(call).toHaveBeenCalledWith('mediaUpload', expect.any(Object), { alreadyDone: 'unconfirmed' }));
    const [, body] = call.mock.calls.find(([name]) => name === 'mediaUpload');
    expect(body).toMatchObject({
      folder: 'cms-images',
      filename: 'new.png',
      contentType: 'image/png',
      alt: 'A new picture',
      data: 'ZmFrZQ==',
    });
  });

  it('says how to check when the answer to an upload is lost, and does not upload it again', async () => {
    call.mockImplementation(async (name) => {
      if (name === 'mediaUpload') throw Object.assign(new Error('lost'), { code: 'unconfirmed', status: 409 });
      return { usage: {} };
    });
    render(<MediaLibrary folder="cms-images" />, { wrapper: MemoryRouter });
    fireEvent.click(screen.getByRole('button', { name: 'Upload a file' }));
    fireEvent.change(screen.getByLabelText('File'), { target: { files: [new File(['x'], 'new.png', { type: 'image/png' })] } });
    fireEvent.change(screen.getByLabelText('Image description'), { target: { value: 'A new picture' } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    expect(await screen.findByText(/copy your text, then close this window and start again/)).toBeInTheDocument();
    expect(screen.getByLabelText('Image description')).toHaveValue('A new picture');
    fireEvent.submit(screen.getByLabelText('File').closest('form'));
    expect(call.mock.calls.filter(([name]) => name === 'mediaUpload')).toHaveLength(1);
  });

  it('refuses a file the rules would refuse, before uploading it', async () => {
    render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(screen.getByRole('button', { name: 'Upload a file' }));
    const file = new File(['x'], 'notes.pdf', { type: 'application/pdf' });
    fireEvent.change(screen.getByLabelText('File'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Choose PNG, JPEG, WEBP, GIF.');
    expect(call).not.toHaveBeenCalledWith('mediaUpload', expect.anything(), expect.anything());
  });
});

describe('the delete-with-usage-warning flow', () => {
  it('shows where an asset is used and needs a second press to delete it', async () => {
    call.mockImplementation(async (name) => {
      if (name === 'scanMediaUsage') {
        return { usage: { [HERO.path]: [{ docPath: 'cmsPages/home', field: 'sections.0.image' }] } };
      }
      if (name === 'mediaDelete') return { assetId: HERO.id };
      return {};
    });
    render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(await screen.findByRole('button', { name: /Hero/ }));

    expect(await screen.findByRole('link', { name: 'Open page 1' })).toBeInTheDocument();
    expect(screen.queryByText('cmsPages/home')).not.toBeInTheDocument();
    expect(screen.queryByText('sections.0.image')).not.toBeInTheDocument();
    expect(screen.queryByText(HERO.path)).not.toBeInTheDocument();
    expect(screen.getByText(/Used in 1 place/)).toBeInTheDocument();

    // The plain "Delete this file" button is not offered for an asset in use.
    expect(screen.queryByRole('button', { name: 'Delete this file' })).not.toBeInTheDocument();
    // Moment 3: the first press states the cost — how many live documents
    // lose their file — and sends nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Delete this file anyway' }));
    expect(screen.getByText(/will show a missing image/)).toBeInTheDocument();
    expect(call).not.toHaveBeenCalledWith('mediaDelete', expect.anything(), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Delete this file anyway' }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith('mediaDelete', {
        assetId: HERO.id,
        force: true,
        // The list the modal showed, so a use added since is refused (#1790).
        reviewedUsage: [{ docPath: 'cmsPages/home', field: 'sections.0.image' }],
      }, { alreadyDone: 'unconfirmed' }),
    );
  });

  it('deletes an unused asset without force', async () => {
    call.mockImplementation(async (name) => {
      if (name === 'scanMediaUsage') return { usage: { [HERO.path]: [] } };
      return {};
    });
    render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(await screen.findByRole('button', { name: /Hero/ }));
    expect(await screen.findByText('This file is not used in your event.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Delete this file' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this file' }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith('mediaDelete', { assetId: HERO.id, force: false }, { alreadyDone: 'unconfirmed' }),
    );
  });

  it("surfaces the server's own 409 reference list when the scan missed a use", async () => {
    call.mockImplementation(async (name) => {
      if (name === 'scanMediaUsage') return { usage: { [HERO.path]: [] } };
      throw new AdminApiError({
        code: 'asset-in-use',
        status: 409,
        message: 'That asset is used by 1 document.',
        usage: [{ docPath: 'cmsContent/home-hero', field: 'image' }],
      });
    });
    render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(await screen.findByRole('button', { name: /Hero/ }));
    await screen.findByText('This file is not used in your event.');
    fireEvent.click(screen.getByRole('button', { name: 'Delete this file' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this file' }));

    expect(await screen.findByRole('link', { name: 'Open content block 1' })).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Delete this file anyway' }),
    ).toBeInTheDocument();
  });

  it('saves alt text through mediaUpdateMetadata', async () => {
    render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(await screen.findByRole('button', { name: /Hero/ }));
    fireEvent.change(await screen.findByLabelText('Image description'), {
      target: { value: 'A wide shot' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith('mediaUpdateMetadata', {
        assetId: HERO.id,
        alt: 'A wide shot',
        expected: { alt: 'The venue' },
      }, { alreadyDone: 'unconfirmed' }),
    );
  });

  it('saves caption and credit edits and leaves other saved details alone', async () => {
    render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(await screen.findByRole('button', { name: /Hero/ }));
    const caption = await screen.findByLabelText('Caption (optional)');
    fireEvent.change(caption, { target: { value: 'At the venue' } });
    fireEvent.change(screen.getByLabelText('Credit (optional)'), { target: { value: 'Dana Lee' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Description saved.')).toBeVisible();
    expect(call).toHaveBeenLastCalledWith('mediaUpdateMetadata', {
      assetId: HERO.id, caption: 'At the venue', credit: 'Dana Lee', expected: { caption: undefined, credit: undefined },
    }, { alreadyDone: 'unconfirmed' });
    fireEvent.change(caption, { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Description saved.')).toBeVisible();
    expect(call).toHaveBeenLastCalledWith('mediaUpdateMetadata', { assetId: HERO.id, caption: '', expected: { caption: 'At the venue' } }, { alreadyDone: 'unconfirmed' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('No changes to save.')).toBeVisible();
    expect(call.mock.calls.filter(([name]) => name === 'mediaUpdateMetadata')).toHaveLength(2);
  });
});

describe('MediaLibrary edit conflicts', () => {
  it('sends the words as opened and keeps the typing when someone else changed them', async () => {
    call.mockImplementation(async (name) => {
      if (name === 'scanMediaUsage') return { usage: { [HERO.path]: [] } };
      throw Object.assign(new Error('Someone else changed this.'), {
        status: 409, code: 'edit-conflict', conflict: { fields: ['alt'], updatedBy: null, updatedAt: null },
      });
    });
    render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(await screen.findByRole('button', { name: /Hero/ }));
    act(() => pushAssets([{ ...HERO, alt: 'Their words' }, LOGO]));
    fireEvent.change(await screen.findByLabelText('Image description'), { target: { value: 'My words' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Someone else changed this while you were editing')).toBeInTheDocument();
    expect(call).toHaveBeenLastCalledWith('mediaUpdateMetadata', { assetId: HERO.id, alt: 'My words', expected: { alt: 'The venue' } }, { alreadyDone: 'unconfirmed' });
    expect(screen.getByLabelText('Image description')).toHaveValue('My words');
    fireEvent.click(screen.getByRole('button', { name: 'Discard mine and load theirs' }));
    expect(screen.getByLabelText('Image description')).toHaveValue('Their words');
  });
});

describe('nested dialogs', () => {
  it('closes only the topmost dialog on Escape', async () => {
    // ImagePicker opens the library, and a tile inside it opens the asset
    // detail dialog. One Escape must step back one level, not discard the
    // picker the person was only stepping out of.
    render(<ImagePicker label="Primary logo" folder="branding" value="" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose or upload…' }));
    const edit = await screen.findByRole('button', { name: 'File details for Logo' });
    edit.focus();
    fireEvent.click(edit);

    expect(screen.getAllByRole('dialog')).toHaveLength(2);
    fireEvent(screen.getAllByRole('dialog').at(-1), new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'File details for Logo' })).toHaveFocus();
    // The one still open is the picker's library, not the detail modal.
    expect(screen.getByRole('dialog')).toHaveAccessibleName(/Choose an image/);

    fireEvent(screen.getAllByRole('dialog').at(-1), new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('restores page scrolling only when the last dialog closes', async () => {
    render(<ImagePicker label="Primary logo" folder="branding" value="" onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose or upload…' }));
    fireEvent.click(await screen.findByRole('button', { name: 'File details for Logo' }));
    fireEvent(screen.getAllByRole('dialog').at(-1), new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
    expect(document.body.style.overflow).toBe('hidden');

    fireEvent(screen.getAllByRole('dialog').at(-1), new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.body.style.overflow).not.toBe('hidden');
  });
});

describe('ImagePicker', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hands its caller the object path, not a download URL', async () => {
    const onChange = vi.fn();
    render(<ImagePicker label="Primary logo" folder="branding" value="" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: 'Choose or upload…' }));
    fireEvent.click(await screen.findByRole('button', { name: /^Logo/ }));
    expect(onChange).toHaveBeenCalledWith(LOGO.path);
  });

  it('keeps the path editable by hand for assets with no library row', () => {
    const onChange = vi.fn();
    render(<ImagePicker label="Favicon" folder="branding" value="" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Favicon'), {
      target: { value: 'branding/favicon.svg' },
    });
    expect(onChange).toHaveBeenCalledWith('branding/favicon.svg');
  });

  it('clears the slot', () => {
    const onChange = vi.fn();
    render(
      <ImagePicker label="Mark" folder="branding" value="branding/mark.svg" onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove mark' }));
    expect(onChange).toHaveBeenCalledWith('');
  });

  it('resolves a seeded branding file the same way the page preview does', () => {
    render(
      <ImagePicker label="Primary logo" folder="branding" value="branding/logo.svg" onChange={vi.fn()} />,
    );
    const img = document.querySelector('img');
    expect(img).toHaveAttribute('src', '/branding/logo.svg');
    expect(img.getAttribute('src')).not.toContain('firebasestorage.googleapis.com');
    fireEvent.load(img);
    expect(screen.queryByText(/missing from storage/)).toBeNull();
  });

  it('keeps a cached thumbnail visible after it has already loaded', () => {
    const complete = vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
    const width = vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(8);
    try {
      const { rerender } = render(
        <ImagePicker label="Primary logo" folder="branding" value="branding/logo.svg" onChange={vi.fn()} />,
      );
      expect(screen.queryByText('Loading this file.')).toBeNull();
      expect(document.querySelector('img').className).not.toContain('invisible');
      rerender(
        <ImagePicker label="Primary logo" folder="branding" value="branding/logo.svg" onChange={vi.fn()} />,
      );
      expect(screen.queryByText('Loading this file.')).toBeNull();
    } finally {
      complete.mockRestore();
      width.mockRestore();
    }
  });

  it('keeps a page image on the storage url', () => {
    render(
      <ImagePicker label="Hero" folder="cms-images" value="cms-images/asset-1/hero.png" onChange={vi.fn()} />,
    );
    expect(document.querySelector('img').getAttribute('src')).toContain('firebasestorage.googleapis.com');
  });

  it('resolves an uploaded branding file from storage', () => {
    render(
      <ImagePicker
        label="Primary logo"
        folder="branding"
        value="branding/abc123/logo.png"
        onChange={vi.fn()}
      />,
    );
    const src = document.querySelector('img').getAttribute('src');
    expect(src).toContain('firebasestorage.googleapis.com');
    expect(src).toContain(encodeURIComponent('branding/abc123/logo.png'));
  });

  it('keeps a missing-file sentence outside the thumbnail and offers retry', async () => {
    const fetchMock = vi.fn(async () => ({ status: 404, ok: false }));
    vi.stubGlobal('fetch', fetchMock);
    render(
      <ImagePicker
        label="Primary logo"
        folder="branding"
        value="branding/abc123/logo.png"
        onChange={vi.fn()}
      />,
    );
    const img = document.querySelector('img');
    // The first load takes no room under the field; its mark is in the frame.
    expect(await screen.findByText('Loading this file.')).toHaveClass('sr-only');
    expect(img.closest('.asset-slot-frame').querySelector('.admin-busy-mark')).not.toBeNull();
    fireEvent.error(img);
    const status = await screen.findByText(
      'This file is missing. Choose or upload a replacement, or try again.',
    );
    const frame = img.closest('.asset-slot-frame');
    expect(frame).not.toContain(status);
    expect(frame.className).toContain('h-24');
    expect(frame.className).toContain('w-24');
    expect(status.className).not.toMatch(/overflow-hidden|truncate|line-clamp|h-24|w-24/);
    expect(status.className).toContain('w-full');
    expect(status).toHaveAttribute('aria-live', 'polite');
    expect(screen.getByLabelText('Primary logo')).toHaveAttribute(
      'aria-describedby',
      expect.stringContaining(status.id),
    );
    expect(screen.getByRole('button', { name: 'Choose or upload…' })).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET' });
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    fireEvent.click(retry);
    const busy = screen.getByRole('button', { name: 'Trying again' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveFocus();
    fireEvent.error(document.querySelector('img'));
    await screen.findByText(
      'This file is missing. Choose or upload a replacement, or try again.',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it('says when the file is refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ status: 403, ok: false })));
    render(
      <ImagePicker label="Footer logo" folder="branding" value="branding/abc/footer.png" onChange={vi.fn()} />,
    );
    fireEvent.error(document.querySelector('img'));
    const status = await screen.findByText(
      'You do not have permission to view this file. Try again, or choose another file.',
    );
    expect(status.closest('.asset-slot-frame')).toBeNull();
    vi.unstubAllGlobals();
  });

  it('says when the load fails without a readable status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));
    render(
      <ImagePicker label="Favicon" folder="branding" value="branding/abc/favicon.png" onChange={vi.fn()} />,
    );
    fireEvent.error(document.querySelector('img'));
    expect(
      await screen.findByText('This file could not be loaded. Try again, or choose another file.'),
    ).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('says when the path cannot be shown', async () => {
    render(
      <ImagePicker label="Primary logo" folder="branding" value="https://evil.example/x.png" onChange={vi.fn()} />,
    );
    expect(await screen.findByText('This image cannot be shown. Choose another file.')).toBeInTheDocument();
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose or upload…' })).toBeInTheDocument();
  });
});

// Round three of the tier review (issue 186): the Branding drawer for staff.
// The server refuses a staff write to a branding asset (functions/src/media);
// the drawer says so up front instead of offering controls that will fail,
// and the refusal, when it does come back, reads as a sentence.
describe('the Branding drawer for staff', () => {
  const brandingRefusal = () => new AdminApiError({
    code: 'forbidden',
    status: 403,
    message: 'branding: operator access required',
  });

  it('offers no upload, says an operator manages branding files, and opens a read-only asset', async () => {
    adminTier = 'staff';
    render(<MediaLibrary folder="branding" />);
    expect(await screen.findByText('Logo')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Upload a file' })).toBeNull();
    expect(screen.getByText('Ask your site manager to change branding files.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Logo/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete this file' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete this file anyway' })).toBeNull();
    expect(screen.queryByLabelText('Image description')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close' })).toBeInTheDocument();
    // The note is in the dialog too, where the missing controls would have been.
    expect(screen.getAllByText('Ask your site manager to change branding files.').length).toBeGreaterThan(1);
  });

  it('keeps the Page images drawer fully editable for staff', async () => {
    adminTier = 'staff';
    render(<MediaLibrary folder="cms-images" />);
    expect(await screen.findByText('Hero')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload a file' })).toBeInTheDocument();
    expect(screen.queryByText('Ask your site manager to change branding files.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Hero/ }));
    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(await screen.findByText('This file is not used in your event.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete this file' })).toBeInTheDocument();
  });

  it('keeps the Branding drawer fully editable for an operator', async () => {
    adminTier = 'operator';
    render(<MediaLibrary folder="branding" />);
    expect(await screen.findByText('Logo')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload a file' })).toBeInTheDocument();
    expect(screen.queryByText('Ask your site manager to change branding files.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Logo/ }));
    expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.getByLabelText('Image description')).not.toHaveAttribute('readonly');
  });

  it('a page image a theme slot or the social card uses is read-only for staff once the scan says so', async () => {
    adminTier = 'staff';
    call.mockImplementation(async (name) => {
      if (name === 'scanMediaUsage') {
        return { usage: { [HERO.path]: [{ docPath: 'config/theme', field: 'logos.primary' }] } };
      }
      return {};
    });
    render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(await screen.findByRole('button', { name: /Hero/ }));
    expect(await screen.findByRole('link', { name: 'Open branding 1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete this file anyway' })).toBeNull();
    expect(screen.getByText('Ask your site manager to change branding files.')).toBeInTheDocument();
  });

  it("maps the server's branding refusal to a plain sentence on save, delete and upload", async () => {
    adminTier = 'staff';
    call.mockImplementation(async (name) => {
      if (name === 'scanMediaUsage') return { usage: { [HERO.path]: [] } };
      throw brandingRefusal();
    });
    const { unmount } = render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(await screen.findByRole('button', { name: /Hero/ }));
    await screen.findByText('This file is not used in your event.');
    fireEvent.change(screen.getByLabelText('Image description'), { target: { value: 'An edited description' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Only your site manager can change branding files.')).toBeInTheDocument();
    expect(screen.queryByText('branding: operator access required')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Delete this file' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete this file' }));
    await waitFor(() => expect(call).toHaveBeenCalledWith('mediaDelete', expect.anything(), { alreadyDone: 'unconfirmed' }));
    expect(await screen.findByText('Only your site manager can change branding files.')).toBeInTheDocument();
    unmount();

    render(<MediaLibrary folder="cms-images" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Upload a file' }));
    const file = new File(['x'], 'new.png', { type: 'image/png' });
    fireEvent.change(screen.getByLabelText('File'), { target: { files: [file] } });
    fireEvent.click(screen.getByRole('button', { name: 'Upload' }));
    expect(await screen.findByText('Only your site manager can change branding files.')).toBeInTheDocument();
  });
});
