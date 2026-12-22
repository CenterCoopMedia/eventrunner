import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { LanguageContext } from '../../contexts/PublicLanguageContext.jsx';
import SavedCount from './SavedCount.jsx';

describe('SavedCount in Spanish', () => {
  const value = { language: 'es', available: ['en', 'es'], text: (english, spanish) => spanish ?? english };

  it.each([[0, '0 guardados'], [1, '1 guardado'], [2, '2 guardados']])('words a count of %i', (count, words) => {
    const { container } = render(
      <LanguageContext.Provider value={value}><SavedCount count={count} /></LanguageContext.Provider>,
    );
    expect(container.textContent.replace(/\s+/g, ' ').trim()).toBe(words);
  });
});
