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

  it('follows a node in another document by its window and its loads, not by observing it', () => {
    const onResize = vi.fn();
    const frame = document.body.appendChild(document.createElement('iframe'));
    const doc = frame.contentDocument;
    const node = doc.body.appendChild(doc.createElement('div'));
    const sheet = doc.head.appendChild(doc.createElement('link'));
    const observer = observeSize(node, onResize);
    expect(observers[0].observe).not.toHaveBeenCalled();
    frame.contentWindow.dispatchEvent(new Event('resize'));
    frames.forEach((callback) => callback?.());
    expect(onResize).toHaveBeenCalledOnce();
    // A stylesheet that loads late lays the page out again at the same window size.
    sheet.dispatchEvent(new Event('load'));
    frames.forEach((callback, index) => { if (index > 0) callback?.(); });
    expect(onResize).toHaveBeenCalledTimes(2);
    observer.disconnect();
    frame.contentWindow.dispatchEvent(new Event('resize'));
    sheet.dispatchEvent(new Event('load'));
    expect(frames).toHaveLength(2);
  });

  it('stops following a window after its document is replaced', () => {
    // A srcdoc frame swaps its first document for a new one in the same
    // window; the old document then has no defaultView.
    const onResize = vi.fn();
    const frame = document.body.appendChild(document.createElement('iframe'));
    const doc = frame.contentDocument;
    const observer = observeSize(doc.body.appendChild(doc.createElement('div')), onResize);
    Object.defineProperty(doc, 'defaultView', { configurable: true, get: () => null });
    observer.disconnect();
    frame.contentWindow.dispatchEvent(new Event('resize'));
    expect(frames).toHaveLength(0);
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
