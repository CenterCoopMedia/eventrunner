import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { englishLanguage, LanguageContext } from '../contexts/PublicLanguageContext.jsx';
import PublicRichText from './PublicRichText.jsx';

it('routes a page link in the app and leaves the light version to the browser', () => {
  const navigate = vi.fn();
  render(
    <LanguageContext.Provider value={{ ...englishLanguage, rootHref: '/summit/', navigate }}>
      <PublicRichText value={'<p><a href="/faq">Questions</a> <a href="/low-bandwidth">Light</a></p>'} />
    </LanguageContext.Provider>,
  );
  const click = (name) => {
    const event = new MouseEvent('click', { bubbles: true, cancelable: true });
    let prevented;
    document.addEventListener('click', () => { prevented = event.defaultPrevented; event.preventDefault(); }, { once: true });
    screen.getByRole('link', { name }).dispatchEvent(event);
    return prevented;
  };
  expect(click('Questions')).toBe(true);
  expect(navigate).toHaveBeenCalledWith('/faq');
  expect(click('Light')).toBe(false);
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('link', { name: 'Light' })).toHaveAttribute('href', '/summit/low-bandwidth');
});
