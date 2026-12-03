import { describe, expect, it } from 'vitest';
import { saveBarCount } from './SettingsLayout.jsx';

describe('saveBarCount', () => {
  it('keeps the bar up while a save is in flight, and takes it away while an answer is lost', () => {
    expect(saveBarCount(0, { saving: false, unconfirmed: false })).toBe(0);
    expect(saveBarCount(3, { saving: false, unconfirmed: false })).toBe(3);
    expect(saveBarCount(0, { saving: true, unconfirmed: false })).toBe(1);
    expect(saveBarCount(2, { saving: true, unconfirmed: false })).toBe(2);
    expect(saveBarCount(2, { saving: false, unconfirmed: true })).toBe(0);
  });
});
