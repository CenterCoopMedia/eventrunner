import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ImagePicker from './ImagePicker.jsx';

vi.mock('./MediaLibrary.jsx', () => ({
  default: ({ onSelect }) => (
    <div>
      <button type="button" onClick={() => onSelect({ path: 'cms-images/a/stage.jpg', alt: ' A speaker on stage ' })}>Pick stage</button>
      <button type="button" onClick={() => onSelect({ path: 'cms-images/b/plain.jpg' })}>Pick plain</button>
      <button type="button" onClick={() => onSelect({ path: 'cms-images/c/lines.jpg', alt: 'Two speakers\non stage,\r\n smiling' })}>Pick lines</button>
    </div>
  ),
}));
vi.mock('../../../lib/mediaSource.js', () => ({ assetUrl: (path) => `https://storage.test/${path}`, brandingSrc: (path) => path }));

function pick(value, name) {
  const onSelectionChange = vi.fn();
  render(<ImagePicker label="Image" value={value} onChange={() => {}} onSelectionChange={onSelectionChange} />);
  fireEvent.click(screen.getByRole('button', { name: 'Choose or upload…' }));
  fireEvent.click(screen.getByRole('button', { name }));
  return onSelectionChange;
}

describe('ImagePicker library alt text', () => {
  it('passes the chosen asset’s alt text with its path', () => {
    expect(pick('', 'Pick stage')).toHaveBeenCalledWith('cms-images/a/stage.jpg', 'A speaker on stage');
  });

  it('passes no alt text for an asset without one', () => {
    expect(pick('', 'Pick plain')).toHaveBeenCalledWith('cms-images/b/plain.jpg', '');
  });

  it('puts a multiline library description on one line', () => {
    expect(pick('', 'Pick lines')).toHaveBeenCalledWith('cms-images/c/lines.jpg', 'Two speakers on stage, smiling');
  });

  it('passes no alt text when the same image is chosen again', () => {
    expect(pick('cms-images/a/stage.jpg', 'Pick stage')).toHaveBeenCalledWith('cms-images/a/stage.jpg', '');
  });
});
