// The wide crop of an event's picture: what is uploaded, what the event keeps
// when a step fails, and where the focus goes.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { installPhotoCropStubs, uninstallPhotoCropStubs } from '../../../test/photoCropStubs.js';

const call = vi.hoisted(() => vi.fn());
vi.mock('../../adminApi.js', () => ({ useAdminApi: () => call }));
vi.mock('../../../lib/mediaSource.js', async (importOriginal) => ({ ...await importOriginal(), assetUrl: (path) => `https://media.example.org/${path}` }));
import WideCrop from './WideCrop.jsx';

const onCropped = vi.fn();
const answer = (type) => ({ ok: true, blob: async () => new Blob(['x'], { type }) });
const crop = () => screen.getByRole('button', { name: 'Crop to a wide picture' });
async function openCrop() {
  render(<WideCrop path="cms-images/hall.png" alt="A full hall" onCropped={onCropped} />);
  fireEvent.click(crop());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Use this crop' })).toBeEnabled());
}

beforeEach(() => {
  installPhotoCropStubs();
  call.mockReset();
  onCropped.mockReset();
  vi.stubGlobal('fetch', vi.fn(async () => answer('image/png')));
});
afterEach(uninstallPhotoCropStubs);

it('saves the cut as a new library image with the same alt text, and gives the event its path', async () => {
  call.mockResolvedValue({ asset: { path: 'cms-images/hall-wide.png' } });
  const sizes = [];
  HTMLCanvasElement.prototype.toBlob = function toBlob(callback) {
    sizes.push([this.width, this.height]);
    callback(new Blob(['cut'], { type: 'image/png' }));
  };
  await openCrop();
  fireEvent.click(screen.getByRole('button', { name: 'Use this crop' }));
  await waitFor(() => expect(onCropped).toHaveBeenCalledWith('cms-images/hall-wide.png'));
  expect(call).toHaveBeenCalledWith('mediaUpload', expect.objectContaining({
    folder: 'cms-images', filename: 'hall-wide.png', contentType: 'image/png', alt: 'A full hall',
  }));
  // The stub picture is 400x200, already 2 to 1, and is not enlarged.
  expect(sizes).toEqual([[400, 200]]);
});

it('keeps the event picture when the upload fails, and offers another try', async () => {
  call.mockRejectedValue(new Error('offline'));
  await openCrop();
  fireEvent.click(screen.getByRole('button', { name: 'Use this crop' }));
  expect(await screen.findByText(/The event keeps the picture it had/)).toBeInTheDocument();
  expect(crop()).toBeInTheDocument();
  expect(onCropped).not.toHaveBeenCalled();
});

it('returns the focus to its button after Cancel', async () => {
  await openCrop();
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(crop()).toHaveFocus());
  expect(call).not.toHaveBeenCalled();
});

it.each([['a vector file', () => answer('image/svg+xml'), /Only a PNG, JPEG or WebP/], ['a missing file', () => ({ ok: false, status: 404 }), /could not be opened/]])(
  'says why %s cannot be cropped', async (_name, response, message) => {
    fetch.mockImplementation(async () => response());
    render(<WideCrop path="cms-images/hall.png" alt="" onCropped={onCropped} />);
    fireEvent.click(crop());
    expect(await screen.findByText(message)).toBeInTheDocument();
  },
);
