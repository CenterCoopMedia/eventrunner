// CtaBlock draws an organizer's button style from theme roles (#1450). An
// unstyled block stays the site's filled primary action.
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import CtaBlock from './CtaBlock.jsx';
import { primaryActionClass } from '../controlClasses.js';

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

  it('never draws a text color the button color cannot carry', () => {
    render(<CtaBlock block={{ ...BUTTON, color: 'accent', textColor: 'accent' }} />);
    expect(screen.getByRole('link', { name: 'Register' })).toHaveAttribute('class', primaryActionClass);
  });
});
