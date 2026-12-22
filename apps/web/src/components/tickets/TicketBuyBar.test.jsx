import { afterEach, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import TicketBuyBar from './TicketBuyBar.jsx';

afterEach(() => vi.unstubAllGlobals());

it('reserves its measured height while it is on the page, and nothing after', () => {
  const disconnect = vi.fn();
  let notify;
  vi.stubGlobal('ResizeObserver', class { constructor(run) { notify = run; } observe() {} disconnect() { disconnect(); } });
  vi.stubGlobal('requestAnimationFrame', (run) => { run(); return 0; });
  const { container, unmount } = render(<TicketBuyBar>Total</TicketBuyBar>);
  Object.defineProperty(container.firstChild, 'offsetHeight', { value: 94 });
  notify();
  const reserved = () => document.documentElement.style.getPropertyValue('--ticket-buy-bar-height');
  expect(reserved()).toBe('94px');
  unmount();
  expect(disconnect).toHaveBeenCalledOnce();
  expect(reserved()).toBe('');
});
