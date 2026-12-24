import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import DoorCamera from './DoorCamera.jsx';

const library = vi.hoisted(() => ({ detect: vi.fn(async () => []), opened: vi.fn() }));
const failing = () => class { static getSupportedFormats = async () => ['qr_code']; detect = async () => { throw new Error('no service'); }; };
vi.mock('qr/decode.js', () => ({ BarcodeDetector: class { constructor() { library.opened(); } detect(video) { return library.detect(video); } } }));

describe('the door camera', () => {
  const track = { stop: vi.fn() };
  const getUserMedia = vi.fn();
  const props = () => ({ paused: false, onCode: vi.fn(), onClose: vi.fn(), onRefused: vi.fn() });
  const seen = (text) => async () => [{ rawValue: text }];
  beforeEach(() => {
    vi.clearAllMocks();
    getUserMedia.mockResolvedValue({ getTracks: () => [track] });
    library.detect.mockImplementation(async () => []);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { mediaDevices: { getUserMedia } }));
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('uses the reader of the browser and does not load the library', async () => {
    const detect = vi.fn(seen(' code-1 '));
    vi.stubGlobal('BarcodeDetector', class { static getSupportedFormats = async () => ['qr_code']; detect = detect; });
    const given = props();
    render(<DoorCamera {...given} />);
    await waitFor(() => expect(given.onCode).toHaveBeenCalledWith('code-1'));
    await waitFor(() => expect(detect.mock.calls.length).toBeGreaterThan(2));
    expect(given.onCode).toHaveBeenCalledTimes(1);
    expect(library.opened).not.toHaveBeenCalled();
    expect(getUserMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
  });

  it.each([
    ['one at a time', (frame) => [{ rawValue: frame % 2 ? 'code-a' : 'code-b' }]],
    ['both in each frame', () => [{ rawValue: 'code-a' }, { rawValue: 'code-b' }]],
  ])('sends each of two tickets in the picture once, read %s', async (_name, codes) => {
    let frame = 0;
    library.detect.mockImplementation(async () => codes(frame += 1));
    const given = props();
    render(<DoorCamera {...given} />);
    await waitFor(() => expect(library.detect.mock.calls.length).toBeGreaterThan(5), { timeout: 3_000 });
    expect(given.onCode.mock.calls.flat().sort()).toEqual(['code-a', 'code-b']);
  });

  it('changes to the library when the reader of the browser fails at a frame', async () => {
    vi.stubGlobal('BarcodeDetector', failing());
    library.detect.mockImplementation(seen('code-2'));
    const given = props();
    render(<DoorCamera {...given} />);
    await waitFor(() => expect(given.onCode).toHaveBeenCalledWith('code-2'));
    expect(library.opened).toHaveBeenCalledTimes(1);
  });

  it('closes and says so when neither reader works', async () => {
    vi.stubGlobal('BarcodeDetector', failing());
    library.opened.mockImplementationOnce(() => { throw new Error('did not load'); });
    const given = props();
    render(<DoorCamera {...given} />);
    await waitFor(() => expect(given.onRefused).toHaveBeenCalledWith(expect.stringMatching(/did not start/)));
    expect(track.stop).toHaveBeenCalled();
  });

  it('reads nothing while an answer is on its way, and then reads the code in view', async () => {
    library.detect.mockImplementation(seen('code-3'));
    const given = props();
    const { rerender } = render(<DoorCamera {...given} paused />);
    await waitFor(() => expect(library.detect.mock.calls.length).toBeGreaterThan(1));
    expect(given.onCode).not.toHaveBeenCalled();
    rerender(<DoorCamera {...given} />);
    await waitFor(() => expect(given.onCode).toHaveBeenCalledWith('code-3'));
  });

  it.each([['NotAllowedError', /blocked for this site/], ['NotFoundError', /has no camera/], ['AbortError', /did not start/]])('says one sentence for %s', async (name, words) => {
    getUserMedia.mockRejectedValue(Object.assign(new Error('no'), { name }));
    const given = props();
    render(<DoorCamera {...given} />);
    await waitFor(() => expect(given.onRefused).toHaveBeenCalledWith(expect.stringMatching(words)));
  });

  it('turns the camera off when the page is hidden, and when it closes before the permission is given', async () => {
    const given = props();
    render(<DoorCamera {...given} />);
    await screen.findByText('Hold the QR code in front of the camera.');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(track.stop).toHaveBeenCalledTimes(1);
    expect(given.onClose).toHaveBeenCalledTimes(1);

    let allow;
    getUserMedia.mockReturnValue(new Promise((resolve) => { allow = resolve; }));
    const { unmount } = render(<DoorCamera {...props()} />);
    unmount();
    track.stop.mockClear();
    await act(async () => allow({ getTracks: () => [track] }));
    expect(track.stop).toHaveBeenCalledTimes(1);
  });
});
