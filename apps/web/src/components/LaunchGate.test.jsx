import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import LaunchGate from './LaunchGate.jsx';

const state = vi.hoisted(() => ({ comingSoon: true, isAdmin: false }));
vi.mock('../lib/launchSource.js', () => ({ snapshotComingSoon: () => false, useComingSoon: () => state.comingSoon }));
vi.mock('../contexts/AuthContext.jsx', () => ({ useAuth: () => ({ isAdmin: state.isAdmin }) }));
vi.mock('./ComingSoon.jsx', () => ({ default: () => <h1>Coming soon</h1> }));

beforeEach(() => {
  state.comingSoon = true;
  state.isAdmin = false;
});

function at(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<LaunchGate />}>
          <Route path="*" element={<p>Site page</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

it('shows a visitor the coming-soon page, loaded with its own chunk', async () => {
  at('/schedule');
  expect(await screen.findByRole('heading', { name: 'Coming soon' })).toBeVisible();
  expect(screen.queryByText('Site page')).not.toBeInTheDocument();
});

it.each([
  ['an open site', () => { state.comingSoon = false; }, '/schedule'],
  ['a page that stays open', () => {}, '/tickets'],
  ['an admin', () => { state.isAdmin = true; }, '/schedule'],
])('shows the site for %s', (_, arrange, path) => {
  arrange();
  at(path);
  expect(screen.getByText('Site page')).toBeVisible();
  expect(screen.queryByRole('heading', { name: 'Coming soon' })).not.toBeInTheDocument();
});
