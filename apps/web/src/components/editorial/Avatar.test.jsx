// Avatar: square on the brand radius, an initial where there is no picture.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Avatar, { initialOf } from './Avatar.jsx';
import { renderInEveryStyle } from '../../test/everyStyle.jsx';
import EventConfigContext from '../../contexts/EventConfigContext.jsx';
import { pickArt } from './AvatarArt.jsx';

describe('Avatar', () => {
  it('draws the picture with an empty alt when the name is text beside it', () => {
    const { container } = render(<Avatar src="https://example.test/p.png" name="Rae Okonkwo" />);
    const image = container.querySelector('img');
    expect(image).toHaveAttribute('alt', '');
    expect(image).toHaveClass('avatar', 'avatar--md');
  });

  it('is never a circle: the radius is the contract token, and no class rounds it fully', () => {
    const { container } = render(<Avatar src="https://example.test/p.png" name="Rae Okonkwo" />);
    expect(container.querySelector('img').className).not.toMatch(/rounded-full/u);
  });

  it('falls back to the initial in a hidden stand-in', () => {
    render(<Avatar src={null} name="rae okonkwo" />);
    const stub = screen.getByText('R');
    expect(stub).toHaveAttribute('aria-hidden', 'true');
    expect(stub).toHaveClass('avatar');
  });

  it('reports a failed load to the caller, which decides what to draw instead', () => {
    const onError = vi.fn();
    const { container } = render(<Avatar src="https://example.test/gone.png" name="Rae" onError={onError} />);
    fireEvent.error(container.querySelector('img'));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('takes the three sizes a surface asks for', () => {
    const { container } = render(<Avatar src={null} name="Rae" size="lg" />);
    expect(container.firstChild).toHaveClass('avatar--lg');
  });

  it('spells the initial from the first letter, and a question mark from nothing', () => {
    expect(initialOf('rae okonkwo')).toBe('R');
    expect(initialOf('  Émile')).toBe('É');
    expect(initialOf('')).toBe('?');
    expect(initialOf(undefined)).toBe('?');
  });

  it('renders in every style and both modes', () => {
    renderInEveryStyle(<Avatar src={null} name="Rae Okonkwo" />, (container, pair) => {
      expect(container.querySelector('.avatar')?.textContent, `${pair.style} ${pair.mode}`).toBe('R');
    });
  });
});

// The drawn face (#1830): the site's option, and only ever the fallback.
describe('Avatar with a drawn-face style', () => {
  const inSite = (theme, node) => render(
    <EventConfigContext.Provider value={{ theme }}>{node}</EventConfigContext.Provider>,
  );

  it('keeps the initial when the site never chose a style', () => {
    const { container } = inSite({}, <Avatar src={null} name="Rae Okonkwo" />);
    expect(screen.getByText('R')).toHaveClass('avatar');
    expect(container.querySelector('svg')).toBeNull();
  });

  it('draws the photo, not the face, when there is a photo', () => {
    const { container } = inSite({ avatarStyle: 'blocks' }, <Avatar src="https://example.test/p.png" name="Rae" />);
    expect(container.querySelector('img')).toBeInTheDocument();
    expect(container.querySelector('svg')).toBeNull();
  });

  it.each(['blocks', 'doodles'])('draws the %s face, hidden from assistive technology, when there is no photo', async (pack) => {
    const { container } = inSite({ avatarStyle: pack }, <Avatar src={null} name="Rae Okonkwo" />);
    await waitFor(() => expect(container.querySelector('svg.avatar-art')).toBeInTheDocument());
    const art = container.querySelector('svg.avatar-art');
    expect(art).toHaveClass(`avatar-art--${pack}`);
    expect(art).toHaveAttribute('data-art', pickArt(pack, 'Rae Okonkwo').item.id);
    expect(art).toHaveAttribute('aria-hidden', 'true');
    expect(art.parentElement).toHaveClass('avatar');
  });

  it('gives a name the same face and tone every time, and spreads names across the pack', () => {
    expect(pickArt('blocks', ' Rae Okonkwo ')).toEqual(pickArt('blocks', 'Rae Okonkwo'));
    const faces = new Set(['Ana', 'Bo', 'Cy', 'Di', 'Ed', 'Flo', 'Gus', 'Hal'].map((name) => pickArt('doodles', name).item.id));
    expect(faces.size).toBeGreaterThan(1);
  });

  it('treats an unknown style as no style', () => {
    inSite({ avatarStyle: 'bloom' }, <Avatar src={null} name="Rae" />);
    expect(screen.getByText('R')).toBeInTheDocument();
  });
});
