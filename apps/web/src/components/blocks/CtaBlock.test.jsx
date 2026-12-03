// CtaBlock draws an organizer's button style from theme roles (#1450). An
// unstyled block stays the site's filled primary action.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { rgbToHex } from 'shared/theme';
import { primaryActionClass } from '../controlClasses.js';

// A bright secondary color (issue #1668): dark text reads on it in both modes.
const hex = (roles) => Object.fromEntries(Object.entries(roles).map(([role, rgb]) => [role, rgbToHex(rgb)]));
const light = { accent: [255, 200, 0], surface: [255, 255, 255], ink: [17, 17, 17] };
const theme = { colors: hex(light), tokens: { dark: hex(light) } };
vi.mock('../../contexts/EventConfigContext.jsx', () => ({ useEventConfig: () => ({ publicTheme: theme }) }));

const { default: CtaBlock } = await import('./CtaBlock.jsx');

const BUTTON = { blockType: 'cta', label: 'Register', url: 'https://example.org/register' };

describe('CtaBlock', () => {
  it('keeps the filled primary action when the block names no style', () => {
    render(<CtaBlock block={BUTTON} />);
    expect(screen.getByRole('link', { name: 'Register' })).toHaveAttribute('class', primaryActionClass);
  });

  it('draws the chosen size, corners and theme colors', () => {
    render(<CtaBlock block={{ ...BUTTON, size: 'large', corners: 'rounded', color: 'surface', textColor: 'accent' }} />);
    const link = screen.getByRole('link', { name: 'Register' });
    for (const name of ['px-lg', 'text-body', 'rounded-action-round', 'bg-surface', 'border-control', 'text-accent', 'touch-target']) {
      expect(link).toHaveClass(name);
    }
    expect(link).not.toHaveClass('rounded-brand');
  });

  it('draws the secondary color with the label the theme measures as readable', () => {
    render(<CtaBlock block={{ ...BUTTON, color: 'accent-secondary', textColor: 'surface' }} />);
    const link = screen.getByRole('link', { name: 'Register' });
    expect(link).toHaveClass('bg-accent-secondary');
    expect(link).toHaveClass('text-text-primary');
    expect(link).not.toHaveClass('text-surface');
    expect(link).not.toHaveClass('[@media_screen]:[[data-mode=dark]_&]:text-surface');
  });

  it('never draws a text color the button color cannot carry', () => {
    render(<CtaBlock block={{ ...BUTTON, color: 'accent', textColor: 'accent' }} />);
    expect(screen.getByRole('link', { name: 'Register' })).toHaveAttribute('class', primaryActionClass);
  });
});
