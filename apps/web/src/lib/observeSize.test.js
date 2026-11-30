import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observeSize } from './observeSize.js';

let observers;
let frames;
const original = globalThis.ResizeObserver;

class ResizeObserverDouble {
  constructor(callback) {
    this.callback = callback;
    this.observe = vi.fn();
    this.disconnect = vi.fn();
    observers.push(this);
  }
}

beforeEach(() => {
  observers = [];
  frames = [];
  globalThis.ResizeObserver = ResizeObserverDouble;
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => frames.push(callback));
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => { frames[id - 1] = null; });
});

afterEach(() => {
  globalThis.ResizeObserver = original;
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('observeSize', () => {
  it('measures once at the next frame, never inside the notification', () => {
    const onResize = vi.fn();
    const node = document.body.appendChild(document.createElement('div'));
    observeSize(node, onResize);
    expect(observers[0].observe).toHaveBeenCalledWith(node);
    observers[0].callback([]);
    observers[0].callback([]);
    expect(onResize).not.toHaveBeenCalled();
    frames.forEach((frame) => frame?.());
    expect(onResize).toHaveBeenCalledOnce();
  });

  it('follows a node in another document by its own window, not by observing it', () => {
    const onResize = vi.fn();
    const frame = document.body.appendChild(document.createElement('iframe'));
    const node = frame.contentDocument.body.appendChild(frame.contentDocument.createElement('div'));
    const observer = observeSize(node, onResize);
    expect(observers[0].observe).not.toHaveBeenCalled();
    frame.contentWindow.dispatchEvent(new Event('resize'));
    frames.forEach((callback) => callback?.());
    expect(onResize).toHaveBeenCalledOnce();
    observer.disconnect();
    frame.contentWindow.dispatchEvent(new Event('resize'));
    expect(frames).toHaveLength(1);
  });

  it('drops a pending measure on disconnect', () => {
    const onResize = vi.fn();
    const observer = observeSize(document.body.appendChild(document.createElement('div')), onResize);
    observers[0].callback([]);
    observer.disconnect();
    frames.forEach((frame) => frame?.());
    expect(onResize).not.toHaveBeenCalled();
    expect(observers[0].disconnect).toHaveBeenCalledOnce();
  });
});
