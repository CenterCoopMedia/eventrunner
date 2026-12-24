import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

let language = 'en';
vi.mock('../contexts/PublicLanguageContext.jsx', () => ({
  usePublicLanguage: () => ({ language, text: (en, es) => (language === 'es' ? es : en) }),
}));

import BriefLiveUpdates from './BriefLiveUpdates.jsx';

const NEW = { id: 'new', message: 'Lunch is served.', postedAt: new Date(9000) };
const PINNED = { id: 'pinned', message: 'The doors open at nine.', pinned: true, category: 'Venue', postedAt: new Date(1000) };
const draw = (props) => render(<BriefLiveUpdates updates={[]} loading={false} failed={false} {...props} />);
const more = () => screen.getByText(/^(Show|Mostrar)/);

// The mark that the server puts in the head of a site with updates.
beforeEach(() => {
  const mark = document.createElement('meta');
  mark.name = 'eventrunner-live-updates';
  document.head.append(mark);
});

afterEach(() => {
  document.head.querySelector('meta[name="eventrunner-live-updates"]')?.remove();
  language = 'en';
  vi.restoreAllMocks();
});

describe('BriefLiveUpdates', () => {
  it.each([
    ['while it waits', { loading: true }, 'Loading the updates…', 'Cargando las novedades…'],
    ['with no updates', {}, 'No updates yet.', 'Aún no hay novedades.'],
    ['with no answer', { failed: true }, /could not be loaded/, /No se pudieron cargar/],
  ])('says what it knows %s, in both languages, with no button', (_name, props, en, es) => {
    const { unmount } = draw(props);
    expect(within(screen.getByRole('region', { name: 'Live updates' })).getByText(en)).toBeVisible();
    expect(more()).toHaveClass('invisible');
    unmount();
    language = 'es';
    draw(props);
    expect(within(screen.getByRole('region', { name: 'Novedades en vivo' })).getByText(es)).toBeVisible();
  });

  it('draws nothing on a site with no updates, until one arrives, and then keeps its place', async () => {
    document.head.querySelector('meta[name="eventrunner-live-updates"]').remove();
    const props = { updates: [], loading: true, failed: false };
    const { container, rerender } = draw(props);
    expect(container).toBeEmptyDOMElement();
    rerender(<BriefLiveUpdates {...props} loading={false} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BriefLiveUpdates {...props} loading={false} failed />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BriefLiveUpdates updates={[NEW]} loading={false} failed={false} />);
    expect(await screen.findByText('Lunch is served.')).toBeVisible();
    // A sign-in asks again.
    rerender(<BriefLiveUpdates {...props} />);
    expect(screen.getByText('Loading the updates…')).toBeVisible();
  });

  it('shows the pinned update first, and opens the rest with the focus on the list', async () => {
    draw({ updates: [NEW, PINNED] });
    const row = await screen.findByRole('listitem');
    expect(row).toHaveTextContent('The doors open at nine.');
    expect(row).toHaveTextContent('Venue');
    expect(screen.queryByText('Lunch is served.')).not.toBeInTheDocument();
    expect(more()).toHaveTextContent('Show all 2 updates');
    expect(more()).not.toHaveClass('invisible');
    fireEvent.click(more());
    expect((await screen.findAllByRole('listitem')).map((item) => item.querySelector('p').textContent)).toEqual([PINNED.message, NEW.message]);
    expect(screen.getByRole('list', { name: 'Live updates' })).toHaveFocus();
  });

  it('offers the full text of one update only when it is cut', async () => {
    const { unmount } = draw({ updates: [NEW] });
    await screen.findByRole('listitem');
    expect(more()).toHaveClass('invisible');
    unmount();
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(90);
    draw({ updates: [NEW] });
    await screen.findByRole('listitem');
    expect(more()).toHaveTextContent('Show the full update');
    expect(more()).not.toHaveClass('invisible');
  });

  it('measures again when the language changes', async () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(0);
    const { rerender } = draw({ updates: [NEW] });
    await screen.findByRole('listitem');
    expect(more()).toHaveClass('invisible');
    height.mockReturnValue(90);
    language = 'es';
    rerender(<BriefLiveUpdates updates={[NEW]} loading={false} failed={false} />);
    expect(more()).toHaveTextContent('Mostrar la novedad completa');
    expect(more()).not.toHaveClass('invisible');
  });
});
