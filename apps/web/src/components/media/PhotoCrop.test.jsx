// The crop step (issue #175): what the keyboard can do, and what Apply and
// Cancel hand back. jsdom lays out nothing, loads no images, and draws no
// canvas, so the test stands in for each of those and asserts what the
// component does with them.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { LanguageContext, englishLanguage } from '../../contexts/PublicLanguageContext.jsx';
import PhotoCrop from './PhotoCrop.jsx';

function aFile(name = 'photo.jpg') {
  return new File(['bytes'], name, { type: 'image/jpeg' });
}

// A stand-in for the picture: loads immediately, and knows a wide shape so
// the pan maths has somewhere to travel.
class FakeImage {
  constructor() {
    this.naturalWidth = 400;
    this.naturalHeight = 200;
    this.onload = null;
    this.srcValue = '';
  }
  set src(value) {
    this.srcValue = value;
    queueMicrotask(() => this.onload?.());
  }
  get src() {
    return this.srcValue;
  }
}

function renderCrop(props = {}) {
  const onApply = vi.fn();
  const onCancel = vi.fn();
  render(
    <PhotoCrop
      file={aFile()}
      label="your profile photo"
      onApply={onApply}
      onCancel={onCancel}
      {...props}
    />,
  );
  return { onApply, onCancel };
}

beforeEach(() => {
  vi.stubGlobal('Image', FakeImage);
  // jsdom ships neither object URLs nor canvas; the component needs both
  // to exist, and the assertions only need them to record.
  URL.createObjectURL = vi.fn(() => 'blob:fixture');
  URL.revokeObjectURL = vi.fn();
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({ drawImage: vi.fn() }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete HTMLCanvasElement.prototype.toBlob;
});

describe('PhotoCrop', () => {
  it.each([false, true])('keeps the loading feedback outside the crop frame until decode finishes (failure: %s)', (fail) => {
    let finish;
    vi.stubGlobal('Image', class extends FakeImage {
      set src(value) {
        this.srcValue = value;
        finish = () => (fail ? this.onerror() : this.onload());
      }
      get src() { return this.srcValue; }
    });
    vi.useFakeTimers();
    try {
      const { onApply, onCancel } = renderCrop();
      const frame = screen.getByRole('application', { name: 'Position the crop for your profile photo' });
      const status = screen.getByRole('status');
      expect(frame).toHaveStyle({ width: '224px', height: '224px' });
      expect(frame).toHaveAttribute('aria-busy', 'true');
      expect(status.closest('[aria-busy="true"]')).toBeNull();
      expect(status).toBeEmptyDOMElement();
      expect(screen.getByText('Loading the image…')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Cancel' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Use this crop' })).toBeDisabled();
      act(() => vi.advanceTimersByTime(1000));
      expect(status.textContent).toBe('Loading the image…');
      act(() => vi.advanceTimersByTime(9000));
      expect(status.textContent).toBe('This is taking longer than usual. We’re still waiting for a response.');
      act(() => vi.advanceTimersByTime(50_000));
      expect(status).toHaveTextContent('We haven’t received a result after a minute.');
      expect(screen.queryByRole('button', { name: 'Try loading again' })).not.toBeInTheDocument();
      expect(URL.createObjectURL).toHaveBeenCalledOnce();
      expect(onApply).not.toHaveBeenCalled();

      act(() => finish());
      if (fail) {
        expect(status).not.toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent('That picture could not be opened.');
        fireEvent.click(screen.getByRole('button', { name: 'Back' }));
        expect(onCancel).toHaveBeenCalledOnce();
      } else {
        expect(status).toHaveTextContent('The image is ready to crop.');
        expect(status.closest('.loading-state')).toBeNull();
        expect(frame).toHaveAttribute('aria-busy', 'false');
        expect(screen.getByRole('button', { name: 'Use this crop' })).toBeEnabled();
      }
      expect(onApply).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('a second photo', () => {
    const pictures = [];
    const props = { label: 'your profile photo', onApply: vi.fn(), onCancel: vi.fn() };
    beforeEach(() => {
      pictures.length = 0;
      vi.stubGlobal('Image', class extends FakeImage {
        set src(value) { this.srcValue = value; pictures.push(this); }
        get src() { return this.srcValue; }
      });
    });
    const saveButton = () => screen.getByRole('button', { name: 'Use this crop' });

    it('picked while the first still loads is not stopped by the first', () => {
      const { rerender } = render(<PhotoCrop file={aFile('first.jpg')} {...props} />);
      rerender(<PhotoCrop file={aFile('second.jpg')} {...props} />);
      act(() => pictures[0].onerror?.());
      expect(screen.queryByRole('alert')).toBeNull();
      act(() => pictures[1].onload());
      expect(saveButton()).toBeEnabled();
    });

    it('picked after a photo that could not be opened gets its own try', () => {
      const { rerender } = render(<PhotoCrop file={aFile('first.jpg')} {...props} />);
      act(() => pictures[0].onerror());
      expect(screen.getByRole('alert')).toBeInTheDocument();
      rerender(<PhotoCrop file={aFile('second.jpg')} {...props} />);
      expect(screen.queryByRole('alert')).toBeNull();
      act(() => pictures[1].onload());
      expect(saveButton()).toBeEnabled();
    });

    it('starts centered, and the first cannot be saved in its place', () => {
      const { rerender } = render(<PhotoCrop file={aFile('first.jpg')} {...props} />);
      act(() => pictures[0].onload());
      const box = screen.getByRole('application');
      fireEvent.keyDown(box, { key: 'ArrowRight' });
      fireEvent.change(screen.getByLabelText('Zoom'), { target: { value: '2.05' } });
      rerender(<PhotoCrop file={aFile('second.jpg')} {...props} />);
      expect(saveButton()).toBeDisabled();
      expect(box.querySelector('img')).toBeNull();
      act(() => pictures[1].onload());
      expect(box.querySelector('img')).toHaveAttribute('data-offset-x', '0');
      expect(screen.getByLabelText('Zoom')).toHaveValue('1');
    });
  });

  it('the arrow keys move the crop, and Shift moves it faster', async () => {
    renderCrop();
    const box = await screen.findByRole('application');
    box.focus();

    const x = () => Number(box.querySelector('img')?.getAttribute('data-offset-x'));
    const before = x();
    fireEvent.keyDown(box, { key: 'ArrowLeft' });
    const oneStep = x();
    expect(oneStep).toBe(before - 12);

    fireEvent.keyDown(box, { key: 'ArrowLeft', shiftKey: true });
    expect(x()).toBe(oneStep - 60);
  });

  it('the arrow keys stay inside the picture at the smallest zoom', async () => {
    renderCrop();
    const box = await screen.findByRole('application');

    for (let index = 0; index < 20; index += 1) {
      fireEvent.keyDown(box, { key: 'ArrowRight' });
    }
    // The picture is 400×200 in a 224px square: the HEIGHT governs the
    // cover, so the drawn width is 448 and the travel is (448 − 224) / 2.
    const x = () => Number(box.querySelector('img')?.getAttribute('data-offset-x'));
    expect(x()).toBeCloseTo(112, 6);
  });

  it('the zoom slider is a native range input the keyboard already drives', () => {
    renderCrop();
    const zoom = screen.getByLabelText('Zoom');
    expect(zoom).toHaveAttribute('type', 'range');
    expect(zoom).toHaveAttribute('min', '1');
  });

  it('Apply hands the field a square File with its own name', async () => {
    const toBlob = vi.fn((callback) => callback(new Blob(['x'], { type: 'image/jpeg' })));
    HTMLCanvasElement.prototype.toBlob = toBlob;
    const { onApply } = renderCrop();

    // The button is disabled until the picture has loaded.
    const box = await screen.findByRole('application');
    await vi.waitFor(() => expect(box.querySelector('img')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Use this crop' }));
    await vi.waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
    const file = onApply.mock.calls[0][0];
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe('cropped.jpg');
  });

  it.each([['ArrowRight', 0], ['ArrowLeft', 200]])('after %s to the edge, Apply cuts the side that the frame shows', async (key, side) => {
    const drawImage = vi.fn();
    HTMLCanvasElement.prototype.getContext = () => ({ drawImage });
    HTMLCanvasElement.prototype.toBlob = vi.fn();
    renderCrop();
    const box = await screen.findByRole('application');
    await vi.waitFor(() => expect(box.querySelector('img')).not.toBeNull());
    for (let index = 0; index < 20; index += 1) fireEvent.keyDown(box, { key });
    // The frame's left edge on the 400px picture, from where the picture is drawn.
    const picture = box.querySelector('img');
    const drawn = parseFloat(picture.style.width);
    const shown = ((drawn - 224) / 2 - Number(picture.dataset.offsetX)) / (drawn / 400);
    expect(shown).toBeCloseTo(side, 6);
    fireEvent.click(screen.getByRole('button', { name: 'Use this crop' }));
    expect(drawImage.mock.calls[0][1]).toBeCloseTo(shown, 6);
  });

  it('Cancel hands nothing back', () => {
    const { onApply, onCancel } = renderCrop();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  it('says how to move the picture, in the language of the page', () => {
    const { unmount } = render(<PhotoCrop file={aFile('one.jpg')} label="your profile photo" onApply={() => {}} onCancel={() => {}} />);
    expect(screen.getByRole('application')).toHaveAccessibleDescription(
      'Drag the picture, or use the arrow keys, to move it. Hold Shift to move faster. The slider zooms. The frame shows what is saved.',
    );
    unmount();
    render(
      <LanguageContext.Provider value={{ ...englishLanguage, language: 'es', text: (_en, es) => es }}>
        <PhotoCrop file={aFile('one.jpg')} label="your profile photo" onApply={() => {}} onCancel={() => {}} />
      </LanguageContext.Provider>,
    );
    expect(screen.getByRole('application')).toHaveAccessibleDescription(/^Arrastra la imagen/);
  });

  it('keeps the same part of the picture in a wide frame that changes size', async () => {
    let width = 300;
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => width);
    const drawImage = vi.fn();
    HTMLCanvasElement.prototype.getContext = () => ({ drawImage });
    HTMLCanvasElement.prototype.toBlob = vi.fn();
    let resized;
    vi.stubGlobal('ResizeObserver', class { constructor(callback) { resized = callback; } observe() {} disconnect() {} });
    vi.stubGlobal('requestAnimationFrame', (callback) => { callback(); return 0; });
    render(<PhotoCrop file={aFile('one.jpg')} label="the event picture" ratio={4} outputWidth={1600} onApply={() => {}} onCancel={() => {}} />);
    const box = screen.getByRole('application');
    await vi.waitFor(() => expect(box.querySelector('img')).not.toBeNull());
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    const save = () => { fireEvent.click(screen.getByRole('button', { name: 'Use this crop' })); return drawImage.mock.lastCall.slice(1, 5); };
    const before = save();
    width = 600;
    act(() => resized());
    expect(box.querySelector('img')).toHaveAttribute('data-offset-y', '24');
    save().forEach((side, index) => expect(side).toBeCloseTo(before[index], 6));
  });
});
