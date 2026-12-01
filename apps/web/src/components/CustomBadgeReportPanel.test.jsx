// The badge report confirmation when its report module fails to load.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('../lib/customBadgeReportSource.js', () => {
  throw new Error('Failed to fetch dynamically imported module');
});

const { default: CustomBadgeReportPanel } = await import('./CustomBadgeReportPanel.jsx');

describe('CustomBadgeReportPanel', () => {
  it('states a module load failure and leaves Try again and Cancel usable', async () => {
    const onClose = vi.fn();
    render(<CustomBadgeReportPanel uid="u1" badge="News nerd" user={{ getIdToken: async () => 't' }} onClose={onClose} />);
    fireEvent.click(screen.getByRole('button', { name: 'Send report' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The report could not be prepared.');
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry).toBeEnabled();
    expect(retry).not.toHaveAttribute('aria-busy');
    fireEvent.keyDown(retry, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
