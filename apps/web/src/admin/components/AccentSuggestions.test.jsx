// The accent choice from the home page image (#1736).
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { rgbToHex } from 'shared/theme';

const { readImagePixels } = vi.hoisted(() => ({ readImagePixels: vi.fn() }));
vi.mock('../accentSuggestions.js', async (original) => ({ ...(await original()), readImagePixels }));

import AccentSuggestions from './AccentSuggestions.jsx';

const OLD = rgbToHex([200, 75, 49]);
const image = { current: { section: 'hero', field: 'image', blockType: 'image', url: '/hero/hall.webp', alt: 'The hall', order: 0 } };
const area = (rgb) => Array.from({ length: 50 }, () => [...rgb, 255]).flat();
const picked = vi.fn();

function Bench({ rows = [image], ready = true, start = { light: OLD, dark: '' } }) {
  const [accents, setAccents] = useState(start);
  return (
    <AccentSuggestions theme={{ preset: 'broadsheet', tokens: {} }} rows={rows} ready={ready} accents={accents}
      onPick={(next) => { picked(next); setAccents(next); }} />
  );
}
const button = () => screen.getByRole('button', { name: 'Suggest accents from the home page image' });

beforeEach(() => {
  picked.mockReset();
  readImagePixels.mockReset().mockResolvedValue([...area([20, 60, 200]), ...area([30, 160, 60]), ...area([200, 30, 120])]);
});

describe('AccentSuggestions', () => {
  it('reads the image only on request and changes nothing by itself', async () => {
    render(<Bench />);
    expect(readImagePixels).not.toHaveBeenCalled();
    fireEvent.click(button());
    expect(await screen.findAllByRole('radio')).toHaveLength(4);
    expect(readImagePixels).toHaveBeenCalledWith('/hero/hall.webp');
    expect(screen.getByRole('radio', { name: 'The accent you had' })).toBeChecked();
    expect(picked).not.toHaveBeenCalled();
  });

  it('puts one pick in both modes, and puts the old accent back', async () => {
    render(<Bench />);
    fireEvent.click(button());
    fireEvent.click(await screen.findByRole('radio', { name: 'Blue' }));
    expect(picked).toHaveBeenLastCalledWith({ light: rgbToHex([20, 60, 200]), dark: expect.stringMatching(/^#[0-9a-f]{6}$/) });
    expect(screen.getByRole('radio', { name: 'Blue' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'The accent you had' }));
    expect(picked).toHaveBeenLastCalledWith({ light: OLD, dark: '' });
  });

  it('names and describes a choice whose name has a space', async () => {
    readImagePixels.mockResolvedValueOnce(area([20, 110, 210]));
    render(<Bench />);
    fireEvent.click(button());
    const radio = await screen.findByRole('radio', { name: 'Sky blue' });
    expect(radio).toHaveAccessibleDescription(/^Light mode #/);
  });

  it('drops the suggestions when the home page image changes', async () => {
    const { rerender } = render(<Bench />);
    fireEvent.click(button());
    await screen.findAllByRole('radio');
    rerender(<Bench rows={[{ current: { ...image.current, url: '/hero/other.webp' } }]} />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(button()).toBeEnabled();
  });

  it('says why there is nothing to offer', async () => {
    const { rerender } = render(<Bench rows={[]} />);
    expect(button()).toBeDisabled();
    expect(screen.getByText(/Your home page has no image yet/)).toBeInTheDocument();
    rerender(<Bench rows={[{ current: { ...image.current, visible: false } }]} />);
    expect(button()).toBeDisabled();

    rerender(<Bench />);
    readImagePixels.mockRejectedValueOnce(new Error('blocked'));
    fireEvent.click(button());
    expect(await screen.findByText(/cannot be read/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Hide the suggested accents' }));
    readImagePixels.mockResolvedValueOnce(area([128, 128, 128]));
    fireEvent.click(button());
    expect(await screen.findByText(/no clear colors/)).toBeInTheDocument();
    expect(screen.queryByRole('radio')).toBeNull();
  });
});
