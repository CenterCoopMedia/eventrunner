import { lazy } from 'react';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import DeferredPage from '../components/DeferredPage.jsx';
import { loadPageFrames, pageFrames } from './pageFrames.js';

vi.mock('../contexts/EventConfigContext.jsx', () => ({
  useEventConfig: () => ({ eventConfig: {}, features: {}, theme: {} }),
}));

const Held = lazy(() => new Promise(() => {}));
const page = (path) => (
  <MemoryRouter>
    <DeferredPage component={Held} label="sign in" shape="rows" frame="signin" routeKey={path} />
  </MemoryRouter>
);

it('keeps a plain wait in place when its frame arrives late, and frames the next page', async () => {
  const { rerender } = render(page('/signin'));
  expect(pageFrames()).toBeNull();
  expect(screen.getByText('Loading sign in…')).toBeInTheDocument();
  await act(loadPageFrames);
  rerender(page('/signin'));
  expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull();
  rerender(page('/signin?next=1'));
  expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
});
