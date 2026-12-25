import { describe, expect, it } from 'vitest';
import { saveBarCount } from './SettingsLayout.jsx';

describe('saveBarCount', () => {
  it('keeps the bar up while a save is in flight', () => {
    expect(saveBarCount(0, { saving: false })).toBe(0);
    expect(saveBarCount(3, { saving: false })).toBe(3);
    expect(saveBarCount(0, { saving: true })).toBe(1);
    expect(saveBarCount(2, { saving: true })).toBe(2);
  });

  it('keeps the bar up after a lost answer, also when the form shows the opened values again', () => {
    expect(saveBarCount(0, { saving: false, unconfirmed: true })).toBe(1);
    expect(saveBarCount(2, { saving: false, unconfirmed: true })).toBe(2);
  });
});
