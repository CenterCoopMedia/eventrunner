import { describe, expect, it, vi } from 'vitest';
import { useEffect, useRef, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, Link, useLocation } from 'react-router';
import { inAppPath, useUnsavedNavigation } from './useUnsavedNavigation.js';
import { UnsavedChangesDialog } from './components/UnsavedChanges.jsx';

function Editor({ unsaved, blocked = false, onSignOut = () => {} }) {
  const guard = useUnsavedNavigation(unsaved, { blocked });
  return (
    <>
      <h1>Editor</h1>
      <Link to="/other">Other page</Link>
      <button type="button" onClick={onSignOut} data-admin-action="sign-out" aria-label="Sign out"><svg aria-hidden="true" /></button>
      {guard.pending ? (
        <UnsavedChangesDialog
          onStay={guard.stay}
          onDiscard={guard.discard}
          canDiscard={guard.canDiscard}
        />
      ) : null}
    </>
  );
}

// Like the real editors: the form is inert while the prompt is open, and
// Escape in a field leaves in code.
function FormEditor() {
  const [title, setTitle] = useState('');
  const guard = useUnsavedNavigation(title !== '');
  const formRef = useRef(null);
  useEffect(() => {
    const form = formRef.current;
    if (guard.pending) form.setAttribute('inert', '');
    else form.removeAttribute('inert');
    return () => form.removeAttribute('inert');
  }, [guard.pending]);
  return (
    <>
      <h1>Editor</h1>
      <form ref={formRef} onKeyDown={(event) => { if (event.key === 'Escape') guard.leave('/other'); }}>
        <Link to="/other">Back to the list</Link>
        <label>Title <input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <button type="button">After</button>
      </form>
      {guard.pending ? <UnsavedChangesDialog onStay={guard.stay} onDiscard={guard.discard} canDiscard={guard.canDiscard} /> : null}
    </>
  );
}

function renderEditor(unsaved, props = {}) {
  return render(
    <MemoryRouter initialEntries={['/edit']}>
      <Routes>
        <Route path="/edit" element={<Editor unsaved={unsaved} {...props} />} />
        <Route path="/other" element={<h1>Other page</h1>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('inAppPath', () => {
  it('passes an app-relative target to the mounted router and leaves a sibling alone', () => {
    vi.stubEnv('BASE_URL', '/events/conference/');
    try {
      const current = 'https://events.example.org/events/conference/admin/edit';
      expect(inAppPath('/events/conference/admin/content?tab=one', current)).toBe('/admin/content?tab=one');
      expect(inAppPath('/events/conference-old/admin/content', current)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('returns a same-origin path and ignores a new page or the current one', () => {
    expect(inAppPath('/admin/content', 'https://demo.example/admin/edit')).toBe('/admin/content');
    expect(inAppPath('https://demo.example/admin/edit', 'https://demo.example/admin/edit')).toBe(null);
    expect(inAppPath('https://elsewhere.example/admin', 'https://demo.example/admin/edit')).toBe(null);
    expect(inAppPath('https://demo.example/#/admin/section', 'https://demo.example/#/admin/edit')).toBe('/admin/section');
    expect(inAppPath('https://demo.example/#/admin/edit', 'https://demo.example/#/admin/edit')).toBe(null);
  });
});

describe('useUnsavedNavigation', () => {
  it('asks before an in-app link and stays or discards', () => {
    renderEditor(true);
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Editor' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Editor' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.getByRole('heading', { name: 'Other page' })).toBeInTheDocument();
  });

  it('leaves through the held link itself on discard, so its state goes with it', () => {
    function Arrived() {
      const location = useLocation();
      return <h1>{location.state?.keepScroll ? 'Kept scroll' : 'Lost state'}</h1>;
    }
    function StateEditor() {
      const guard = useUnsavedNavigation(true);
      return (
        <>
          <Link to="/other" state={{ keepScroll: true }}>Open link</Link>
          {guard.pending ? <UnsavedChangesDialog onStay={guard.stay} onDiscard={guard.discard} canDiscard={guard.canDiscard} /> : null}
        </>
      );
    }
    render(
      <MemoryRouter initialEntries={['/edit']}>
        <Routes>
          <Route path="/edit" element={<StateEditor />} />
          <Route path="/other" element={<Arrived />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('link', { name: 'Open link' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(screen.getByRole('heading', { name: 'Kept scroll' })).toBeInTheDocument();
  });

  it('moves in the app on discard when the held link is a plain anchor', () => {
    function PlainEditor() {
      const guard = useUnsavedNavigation(true);
      return (
        <>
          <a href="/other">Plain link</a>
          {guard.pending ? <UnsavedChangesDialog onStay={guard.stay} onDiscard={guard.discard} canDiscard={guard.canDiscard} /> : null}
        </>
      );
    }
    render(
      <MemoryRouter initialEntries={['/edit']}>
        <Routes>
          <Route path="/edit" element={<PlainEditor />} />
          <Route path="/other" element={<h1>Other page</h1>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('link', { name: 'Plain link' }));
    const discard = screen.getByRole('button', { name: 'Discard changes' });
    const unhandled = vi.fn();
    const watch = (event) => { if (!event.defaultPrevented) unhandled(); };
    window.addEventListener('click', watch);
    try {
      fireEvent.click(discard);
    } finally {
      window.removeEventListener('click', watch);
    }
    expect(screen.getByRole('heading', { name: 'Other page' })).toBeInTheDocument();
    // Only the Discard press itself reaches the window unhandled; the replayed anchor click does not.
    expect(unhandled).toHaveBeenCalledTimes(1);
  });

  it('follows an in-app link while the form is clean', () => {
    renderEditor(false);
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Other page' })).toBeInTheDocument();
  });

  it('contains focus and restores the attempted link when Escape keeps the draft', () => {
    renderEditor(true);
    const link = screen.getByRole('link', { name: 'Other page' });
    link.focus();
    fireEvent.click(link);
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.tagName).toBe('DIALOG');
    expect(dialog).toHaveAttribute('open');
    const stay = screen.getByRole('button', { name: 'Stay' });
    expect(stay).toHaveFocus();
    fireEvent.keyDown(stay, { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('button', { name: 'Discard changes' })).toHaveFocus();
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(link).toHaveFocus();
    expect(screen.getByRole('heading', { name: 'Editor' })).toBeInTheDocument();
  });

  // #2004: the editor's inert form had not been released when the dialog
  // returned focus, so focus fell to the page.
  it('puts focus back in the field after Stay or Escape on the prompt, twice, and keeps the edits', () => {
    render(
      <MemoryRouter initialEntries={['/edit']}>
        <Routes>
          <Route path="/edit" element={<FormEditor />} />
          <Route path="/other" element={<h1>Other page</h1>} />
        </Routes>
      </MemoryRouter>,
    );
    const field = screen.getByRole('textbox', { name: 'Title' });
    fireEvent.change(field, { target: { value: 'Opening night' } });
    for (const choose of ['Stay', 'Escape']) {
      field.focus();
      fireEvent.keyDown(field, { key: 'Escape' });
      const stay = screen.getByRole('button', { name: 'Stay' });
      expect(stay).toHaveFocus();
      fireEvent.keyDown(stay, { key: 'Tab', shiftKey: true });
      fireEvent.keyDown(screen.getByRole('button', { name: 'Discard changes' }), { key: 'Tab' });
      expect(stay).toHaveFocus();
      if (choose === 'Stay') fireEvent.click(stay);
      else fireEvent(screen.getByRole('alertdialog'), new Event('cancel', { cancelable: true }));
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(field).toHaveFocus();
      expect(field).toHaveValue('Opening night');
    }
  });

  it('puts focus on a clicked link after Stay, even when the click did not focus it', () => {
    render(
      <MemoryRouter initialEntries={['/edit']}>
        <Routes>
          <Route path="/edit" element={<FormEditor />} />
          <Route path="/other" element={<h1>Other page</h1>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'Title' }), { target: { value: 'Opening night' } });
    const link = screen.getByRole('link', { name: 'Back to the list' });
    for (let cycle = 0; cycle < 2; cycle += 1) {
      document.body.focus();
      fireEvent.click(link);
      fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
      expect(link).toHaveFocus();
    }
    expect(screen.getByRole('textbox', { name: 'Title' })).toHaveValue('Opening night');
  });

  it('puts focus on the page heading when the control that tried to leave can no longer take focus', () => {
    renderEditor(true);
    const link = screen.getByRole('link', { name: 'Other page' });
    fireEvent.click(link);
    link.setAttribute('hidden', '');
    fireEvent.click(screen.getByRole('button', { name: 'Stay' }));
    expect(screen.getByRole('heading', { name: 'Editor' })).toHaveFocus();
  });

  it('blocks reload while unsaved and lets a clean form reload', () => {
    const view = renderEditor(true);
    const blocked = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(blocked);
    expect(blocked.defaultPrevented).toBe(true);

    view.rerender(
      <MemoryRouter initialEntries={['/edit']}>
        <Routes>
          <Route path="/edit" element={<Editor unsaved={false} />} />
          <Route path="/other" element={<h1>Other page</h1>} />
        </Routes>
      </MemoryRouter>,
    );
    const allowed = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(allowed);
    expect(allowed.defaultPrevented).toBe(false);
  });

  it('stops browser Back and offers the same choice', () => {
    const go = vi.spyOn(window.history, 'go').mockImplementation(() => {});
    renderEditor(true);
    const event = new PopStateEvent('popstate');
    const stop = vi.spyOn(event, 'stopImmediatePropagation');
    act(() => {
      window.dispatchEvent(event);
    });
    expect(stop).toHaveBeenCalled();
    expect(go).toHaveBeenCalledWith(1);
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(go).toHaveBeenLastCalledWith(-1);
    go.mockRestore();
  });

  it('guards again when the same editor has new changes after a discard', () => {
    // React Router keeps one editor instance across two records of one route
    // (Back from a duplicated invoice to its source). A discard must not turn
    // the guard off for the rest of that instance's life.
    const go = vi.spyOn(window.history, 'go').mockImplementation(() => {});
    const tree = (unsaved) => (
      <MemoryRouter initialEntries={['/edit']}>
        <Routes>
          <Route path="/edit" element={<Editor unsaved={unsaved} />} />
          <Route path="/other" element={<h1>Other page</h1>} />
        </Routes>
      </MemoryRouter>
    );
    const view = render(tree(true));
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));

    view.rerender(tree(false)); // the other record loads clean
    view.rerender(tree(true)); // and is edited
    const reload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(reload);
    expect(reload.defaultPrevented).toBe(true);
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    go.mockRestore();
  });

  it('undoes a forward history move by the index delta', () => {
    window.history.replaceState({ idx: 2 }, '');
    const go = vi.spyOn(window.history, 'go').mockImplementation(() => {});
    renderEditor(true);
    window.history.replaceState({ idx: 4 }, '');
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(go).toHaveBeenCalledWith(-2);
    go.mockRestore();
  });

  it('keeps a second link from leaving while the dialog is open', () => {
    renderEditor(true);
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Editor' })).toBeInTheDocument();
  });

  it('asks before sign out and only signs out after discard', () => {
    const onSignOut = vi.fn();
    renderEditor(true, { onSignOut });
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('hides discard while a save is running', () => {
    renderEditor(true, { blocked: true });
    fireEvent.click(screen.getByRole('link', { name: 'Other page' }));
    expect(screen.getByRole('button', { name: 'Stay' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discard changes' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Editor' })).toBeInTheDocument();
  });
});
