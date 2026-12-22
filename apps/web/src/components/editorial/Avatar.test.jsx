// Avatar: square on the brand radius, an initial where there is no picture.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Avatar, { initialOf, initialsOf } from './Avatar.jsx';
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

  it('spells a speaker\'s initials from the first and last names, or the display name', () => {
    expect(initialsOf({ firstName: 'Mary Ann', lastName: 'de la Cruz', displayName: 'Mary Ann de la Cruz' })).toBe('MD');
    expect(initialsOf({ firstName: 'Émile', lastName: '', displayName: 'Émile' })).toBe('É');
    expect(initialsOf({ displayName: 'rae okonkwo' })).toBe('R');
  });

  it('renders in every style and both modes', () => {
    renderInEveryStyle(<Avatar src={null} name="Rae Okonkwo" />, (container, pair) => {
      expect(container.querySelector('.avatar')?.textContent, `${pair.style} ${pair.mode}`).toBe('R');
    });
  });
});

// The drawn face (#1830): the site's option, and only ever the fallback.
// The face a fixed name gets, written down rather than recomputed.
const PINNED = {
  blocks: { id: 'blocks/shy-glance', tone: 0 },
  doodles: { id: 'doodles/smirking', tone: 1 },
};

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
    expect(art).toHaveAttribute('data-art', PINNED[pack].id);
    expect(art).toHaveClass(`avatar-art--tone-${PINNED[pack].tone}`);
    expect(art).toHaveAttribute('aria-hidden', 'true');
    expect(art.parentElement).toHaveClass('avatar');
  });

  it('gives a name the same face and tone every time, and spreads names across the pack', () => {
    expect(pickArt('blocks', ' Rae Okonkwo ')).toEqual(pickArt('blocks', 'Rae Okonkwo'));
    // Pinned against Winkfold's own FNV-1a pick: a change here re-faces every person.
    expect(pickArt('blocks', 'Alicia Bell')).toMatchObject({ item: { id: 'blocks/tall-deadpan' }, tone: 1 });
    expect(pickArt('doodles', 'Alicia Bell')).toMatchObject({ item: { id: 'doodles/blissful' }, tone: 1 });
    const faces = new Set(['Ana', 'Bo', 'Cy', 'Di', 'Ed', 'Flo', 'Gus', 'Hal'].map((name) => pickArt('doodles', name).item.id));
    expect(faces.size).toBeGreaterThan(1);
  });

  it('treats an unknown style as no style', () => {
    inSite({ avatarStyle: 'bloom' }, <Avatar src={null} name="Rae" />);
    expect(screen.getByText('R')).toBeInTheDocument();
  });

  it('paints every colour slot the vendored art names, as fill and as stroke', () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const packs = fs.readFileSync(path.join(here, 'avatarArt/packs.js'), 'utf8');
    const paint = fs.readFileSync(path.join(here, 'avatarArt/paint.css'), 'utf8');
    const named = new Set([...packs.matchAll(/data-avatar-(paint|stroke)=\\"([a-z]+)\\"/g)].map((m) => `${m[1]}:${m[2]}`));
    expect(named.size).toBeGreaterThan(0);
    for (const slot of named) {
      const [kind, name] = slot.split(':');
      expect(paint, slot).toContain(`[data-avatar-${kind}='${name}'] { ${kind === 'paint' ? 'fill' : 'stroke'}: var(`);
    }
  });
});
