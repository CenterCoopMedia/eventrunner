import { describe, expect, it } from 'vitest';
import { commandShortcut } from '../admin/components/AdminCommandMenu.jsx';
import { keyName } from './keyName.js';

describe('keyName', () => {
  it('reads a browser autofill keydown, which names no key, as no key', () => {
    // Edge autofill dispatches a plain Event, so `key` is undefined.
    const autofill = new Event('keydown', { bubbles: true });
    autofill.ctrlKey = true;
    expect(autofill.key).toBeUndefined();
    expect(keyName(autofill)).toBe('');
    expect(() => commandShortcut(autofill, 'Win32')).not.toThrow();
    expect(commandShortcut(autofill, 'Win32')).toBe(false);
    expect(keyName(new KeyboardEvent('keydown', { key: 'K' }))).toBe('K');
  });
});
