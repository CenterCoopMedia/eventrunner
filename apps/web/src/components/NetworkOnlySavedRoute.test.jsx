// A page that the saved copy does not hold (#634).
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { siteAnswers } from '../lib/chunkReload.js';
import NetworkOnlySavedRoute from './NetworkOnlySavedRoute.jsx';

vi.mock('../lib/chunkReload.js', () => ({ siteAnswers: vi.fn() }));

const replace = vi.fn();
let online;
beforeEach(() => {
  online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  vi.stubGlobal('location', { href: 'https://event.example/tickets?lang=es', replace });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  replace.mockClear();
  document.documentElement.lang = 'en';
});

const signalBack = () => act(async () => {
  online.mockReturnValue(true);
  globalThis.dispatchEvent(new Event('online'));
});

it('speaks the language of the address and opens the page when the site answers', async () => {
  siteAnswers.mockResolvedValue(true);
  render(<NetworkOnlySavedRoute search="?lang=es" />);
  expect(screen.getByRole('heading')).toHaveTextContent('Esta página necesita conexión');
  expect(document.documentElement.lang).toBe('es');
  expect(screen.getByRole('link', { name: 'Abrir el inicio guardado' })).toHaveAttribute('href', '/?lang=es');
  expect(screen.queryByRole('link', { name: 'Abrir esta página' })).toBeNull();
  expect(replace).not.toHaveBeenCalled();
  await signalBack();
  expect(replace).toHaveBeenCalledWith('https://event.example/tickets?lang=es');
});

it('offers a button when the signal is back but the site does not answer', async () => {
  siteAnswers.mockResolvedValue(false);
  render(<NetworkOnlySavedRoute search="" />);
  await signalBack();
  expect(screen.getByRole('link', { name: 'Open this page' })).toBeInTheDocument();
  expect(replace).not.toHaveBeenCalled();
});

it('opens from the network at once with a connection', () => {
  online.mockReturnValue(true);
  render(<NetworkOnlySavedRoute search="" />);
  expect(replace).toHaveBeenCalledOnce();
});
