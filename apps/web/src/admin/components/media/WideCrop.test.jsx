// The wide crop of an event's picture: what is uploaded, what the event keeps
// when a step fails, and where the focus goes.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
  call.mockResolvedValue({ asset: { path: 'cms-images/hall-wide-crop.png' } });
  const sizes = [];
  HTMLCanvasElement.prototype.toBlob = function toBlob(callback) {
    sizes.push([this.width, this.height]);
    callback(new Blob(['cut'], { type: 'image/png' }));
  };
  await openCrop();
  fireEvent.click(screen.getByRole('button', { name: 'Use this crop' }));
  await waitFor(() => expect(onCropped).toHaveBeenCalledWith('cms-images/hall-wide-crop.png'));
  expect(call).toHaveBeenCalledWith('mediaUpload', expect.objectContaining({
    folder: 'cms-images', filename: 'hall-wide-crop.png', contentType: 'image/png', alt: 'A full hall',
  }), { alreadyDone: 'unconfirmed' });
  // The stub picture is 400x200, already 2 to 1, and is not enlarged.
  expect(sizes).toEqual([[400, 200]]);
});

it('keeps the event picture when the upload fails, and offers another try', async () => {
  call.mockRejectedValue(new Error('offline'));
  await openCrop();
  fireEvent.click(screen.getByRole('button', { name: 'Use this crop' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The cropped picture was not saved. The event keeps the picture it had. Try again.');
  expect(crop()).toHaveFocus();
  expect(crop()).toHaveAccessibleDescription(/was not saved/);
  expect(onCropped).not.toHaveBeenCalled();
});

it('uploads nothing when Cancel comes before the cut is ready', async () => {
  let ready;
  HTMLCanvasElement.prototype.toBlob = (callback) => { ready = callback; };
  await openCrop();
  fireEvent.click(screen.getByRole('button', { name: 'Use this crop' }));
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  await act(async () => ready(new Blob(['cut'], { type: 'image/png' })));
  expect(call).not.toHaveBeenCalled();
  expect(onCropped).not.toHaveBeenCalled();
});

it('sends staff to the library when the reply to the upload is lost', async () => {
  call.mockRejectedValue(Object.assign(new Error('timeout'), { status: 504 }));
  await openCrop();
  fireEvent.click(screen.getByRole('button', { name: 'Use this crop' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Look for the crop in the media library before you try again.');
  expect(onCropped).not.toHaveBeenCalled();
});

it('keeps the focus on its button when the crop becomes the picture', async () => {
  call.mockResolvedValue({ asset: { path: 'cms-images/hall-wide-crop.png' } });
  function Editor() {
    const [path, setPath] = useState('cms-images/hall.png');
    return <WideCrop path={path} alt="" onCropped={setPath} />;
  }
  render(<Editor />);
  fireEvent.click(crop());
  await waitFor(() => expect(screen.getByRole('button', { name: 'Use this crop' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Use this crop' }));
  await waitFor(() => expect(crop()).toHaveFocus());
  expect(call).toHaveBeenCalledTimes(1);
});

it('drops the answer for a picture that is no longer the one shown', async () => {
  let reply;
  fetch.mockImplementation(() => new Promise((resolve) => { reply = resolve; }));
  const { rerender } = render(<WideCrop path="cms-images/hall.png" alt="" onCropped={onCropped} />);
  fireEvent.click(crop());
  rerender(<WideCrop path="cms-images/room.png" alt="" onCropped={onCropped} />);
  expect(crop()).toBeInTheDocument();
  await act(async () => reply(answer('image/png')));
  expect(crop()).toBeInTheDocument();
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
