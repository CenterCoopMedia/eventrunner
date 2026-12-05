import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import AdminPageHeader, { AdminCrumbContext } from './adminChrome.jsx';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderHeader(props, crumbs = []) {
  return render(
    <MemoryRouter>
      <AdminCrumbContext.Provider value={crumbs}>
        <AdminPageHeader title="Speakers" {...props} />
      </AdminCrumbContext.Provider>
    </MemoryRouter>,
  );
}

describe('the admin page header', () => {
  it('takes its breadcrumb from the shell and keeps older help text as its sentence', () => {
    renderHeader({ help: 'People who speak at the event.' }, [{ label: 'Program' }, { label: 'Speakers', to: '/admin/speakers' }]);
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByText('Program')).toBeInTheDocument();
    expect(within(crumbs).getByRole('link', { name: 'Speakers' })).toHaveAttribute('href', '/admin/speakers');
    expect(screen.getByText('People who speak at the event.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /help/i })).toBeNull();
  });

  it('keeps an editor’s feedback beside its actions and reserves the bar’s measured height', () => {
    const observed = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback) { this.callback = callback; }
      observe(element) { observed.push(element); }
      disconnect() {}
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(96);
    const { unmount } = renderHeader({
      actions: <button type="button">Publish</button>,
      feedback: <p>Saved</p>,
    });
    const status = screen.getByRole('region', { name: 'Editor action status' });
    const dock = status.parentElement;
    expect(dock).toHaveClass('admin-job-line__dock');
    expect(within(dock).getByRole('button', { name: 'Publish' })).toBeInTheDocument();
    expect(observed).toContain(dock);
    expect(document.documentElement.style.getPropertyValue('--admin-dock-height')).toBe('96px');
    unmount();
    expect(document.documentElement.style.getPropertyValue('--admin-dock-height')).toBe('');
  });

  it('reserves the bar without ResizeObserver', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(80);
    renderHeader({ actions: <button type="button">Publish</button>, feedback: null });
    expect(document.documentElement.style.getPropertyValue('--admin-dock-height')).toBe('80px');
  });

  it('keeps help text beside a description', () => {
    renderHeader({ description: 'Entries appear on the Timeline page.', help: 'Add a Timeline block in the page editor to show them.' });
    expect(screen.getByText('Entries appear on the Timeline page.')).toBeInTheDocument();
    expect(screen.getByText('Add a Timeline block in the page editor to show them.')).toBeInTheDocument();
  });

  it('keeps an editor\u2019s last two actions in its bar and the rest under the title', () => {
    renderHeader({
      feedback: null,
      more: [{ label: 'Duplicate', onSelect: () => {} }],
      actions: (
        <>
          <a href="/admin/pages">Back to pages</a>
          <button type="button">Preview</button>
          {null}
          <button type="button">Save draft</button>
          <button type="button">Save and publish</button>
        </>
      ),
    });
    const dock = document.querySelector('.admin-job-line__dock');
    expect([...dock.querySelectorAll('button')].map((node) => node.textContent)).toEqual(['Save draft', 'Save and publish']);
    const lead = document.querySelector('.admin-job-line__lead');
    expect(within(lead).getByRole('link', { name: 'Back to pages' })).toBeInTheDocument();
    expect(within(lead).getByRole('button', { name: 'Preview' })).toBeInTheDocument();
    expect(within(lead).getByRole('button', { name: 'More actions' })).toBeInTheDocument();
  });

  it('gives a list no dock', () => {
    renderHeader({ actions: <button type="button">Add speaker</button> });
    expect(document.querySelector('.admin-job-line__dock')).toBeNull();
  });
});
