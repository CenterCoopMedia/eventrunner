// The badge report confirmation when its report module fails to load, and
// while a report is slow.
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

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

  it('names the work while a report is slow, keeps focus, and says when it is late (issue 1530)', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn(() => new Promise(() => {}));
      render(<CustomBadgeReportPanel uid="u1" badge="News nerd" user={{ getIdToken: async () => 't' }} onClose={vi.fn()} send={send} />);
      const button = screen.getByRole('button', { name: 'Send report' });
      expect(button).toHaveFocus();
      fireEvent.click(button);
      await act(async () => {});
      expect(button).toHaveAttribute('aria-busy', 'true');
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleName('Sending report…');
      expect(button).toHaveFocus();
      fireEvent.click(button);
      expect(send).toHaveBeenCalledTimes(1);
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(button).toHaveAccessibleName('Still sending report…');
      expect(button).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });
});
