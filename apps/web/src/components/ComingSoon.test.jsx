import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

const state = vi.hoisted(() => ({ eventConfig: {}, pitchOpen: true }));
vi.mock('../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ eventConfig: state.eventConfig, theme: {} }) }));
vi.mock('../lib/useRegistrationLink.js', () => ({ useRegistrationLink: () => ({ href: '/tickets', label: 'Get tickets' }) }));
vi.mock('../lib/usePitchCallOpen.js', () => ({ usePitchCallOpen: () => state.pitchOpen }));
vi.mock('./RegistrationAction.jsx', () => ({
  RegistrationLink: ({ action }) => <a href={action.href}>{action.label}</a>,
}));
import ComingSoon from './ComingSoon.jsx';

const EVENT = { name: 'Example Summit', venue: { name: 'Main Hall', city: 'Newark' } };

function page() {
  return render(<MemoryRouter><ComingSoon /></MemoryRouter>);
}

describe('ComingSoon', () => {
  beforeEach(() => {
    state.eventConfig = { ...EVENT };
    state.pitchOpen = true;
  });

  it('shows the built-in page on a site nobody edited', () => {
    page();
    expect(screen.getByText('Coming soon')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Example Summit' })).toBeInTheDocument();
    expect(screen.getByText('The full event site is on its way. Check back here for the schedule, speakers and travel details.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get tickets' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Pitch a session' })).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('shows the saved label, headline, message and image, and hides the buttons turned off', () => {
    state.eventConfig = {
      ...EVENT,
      comingSoonPage: {
        label: 'Opening in spring',
        headline: 'See you in May',
        message: '<p>Tickets go on sale <strong>March 1</strong>.</p>',
        image: 'cms-images/asset1/hall.jpg',
        imageAlt: 'The main hall',
        showRegistration: false,
        showPitch: false,
      },
    };
    page();
    expect(screen.getByText('Opening in spring')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'See you in May' })).toBeInTheDocument();
    expect(screen.getByText('March 1').tagName).toBe('STRONG');
    expect(screen.queryByText(/The full event site is on its way/)).not.toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'The main hall' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Get tickets' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Pitch a session' })).not.toBeInTheDocument();
    expect(screen.getByText('Main Hall, Newark')).toBeInTheDocument();
  });

  it('keeps the pitch button hidden while the call is closed, whatever the setting', () => {
    state.pitchOpen = false;
    state.eventConfig = { ...EVENT, comingSoonPage: { showPitch: true } };
    page();
    expect(screen.queryByRole('link', { name: 'Pitch a session' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Get tickets' })).toBeInTheDocument();
  });

  it('sets the picture beside the text, first in reading order, on the chosen side', () => {
    for (const [layout, order] of [['left', false], ['right', true]]) {
      state.eventConfig = { ...EVENT, comingSoonPage: { image: 'cms-images/a1/hall.jpg', imageAlt: 'The hall', imageLayout: layout, imageFocusX: 10, imageFocusY: 90 } };
      const { container, unmount } = page();
      const img = screen.getByRole('img', { name: 'The hall' });
      expect(img.parentElement.className).toContain('md:grid-cols-2');
      expect(img.parentElement.firstElementChild).toBe(img);
      expect(img.className.includes('md:order-last')).toBe(order);
      expect(img.style.objectPosition).toBe('10% 90%');
      expect(container.querySelector('.coming-soon').className).not.toContain('isolate');
      unmount();
    }
  });

  it('draws a background picture behind the page under a surface-colored layer', () => {
    state.eventConfig = { ...EVENT, comingSoonPage: { image: 'cms-images/a1/hall.jpg', imageAlt: 'The hall', imageLayout: 'background', imageFade: 0 } };
    const { container } = page();
    const root = container.querySelector('.coming-soon');
    expect(root.className).toContain('relative isolate');
    const img = screen.getByRole('img', { name: 'The hall' });
    expect(img.className).toContain('absolute inset-0 -z-10');
    const layer = img.nextElementSibling;
    expect(layer.className).toContain('bg-surface');
    // With no readable theme colors the layer stays opaque, so text never drops below AA.
    expect(layer.style.opacity).toBe('1');
  });
});
