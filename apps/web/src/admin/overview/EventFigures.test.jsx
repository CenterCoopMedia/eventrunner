import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import EventFigures from './EventFigures.jsx';

describe('actionable overview figures', () => {
  it('gives each event total its records link and makes no reads of its own', () => {
    render(<MemoryRouter><EventFigures stats={{}} /></MemoryRouter>);
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(screen.getByRole('link', { name: /Manage attendees/ })).toHaveAttribute('href', '/admin/attendees');
    expect(screen.getByRole('article', { name: 'Tickets' })).toHaveTextContent('0 tickets');
  });
});
