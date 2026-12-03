// The bridge between a control and its tooltip (useControlTooltip.js).
import { describe, expect, it } from 'vitest';
import { besideOrBelow, below, bridgeOver } from './useControlTooltip.js';

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });

describe('the bridge to a control tooltip', () => {
  it('spans the whole gap beside a control taller than its tooltip, and stops at the control', () => {
    const control = rect(100, 200, 36, 36);
    const hint = rect(0, 0, 120, 24);
    const placed = besideOrBelow(control, hint, 1440, 900);
    expect(placed).toMatchObject({ side: 'beside', left: 144, top: 206 });
    const bridge = bridgeOver(control, placed, hint);
    // From the control's right edge to the tooltip, over the control's full height.
    expect(placed.left + bridge.x).toBe(control.right);
    expect(bridge.w).toBe(8);
    expect(placed.top + bridge.y).toBe(control.top);
    expect(placed.top + bridge.y + bridge.h).toBe(control.bottom);
  });

  it('spans the gap under a control across both widths, and stops at the control', () => {
    const control = rect(100, 200, 44, 44);
    const hint = rect(0, 0, 160, 24);
    const placed = below(control, hint, 1440, 900);
    const bridge = bridgeOver(control, placed, hint);
    expect(placed.top + bridge.y).toBe(control.bottom);
    expect(bridge.h).toBe(6);
    expect(placed.left + bridge.x).toBe(Math.min(control.left, placed.left));
    expect(placed.left + bridge.x + bridge.w).toBe(Math.max(control.right, placed.left + hint.width));
  });

  it('goes above a control near the window corner instead of over it, and bridges that gap', () => {
    const control = rect(960, 720, 36, 36);
    const hint = rect(0, 0, 120, 28);
    for (const place of [besideOrBelow, below]) {
      const placed = place(control, hint, 1024, 768);
      expect(placed.side).toBe('above');
      // The tooltip ends above the control: it covers no part of it.
      expect(placed.top + hint.height).toBeLessThan(control.top);
      const bridge = bridgeOver(control, placed, hint);
      expect(placed.top + bridge.y).toBe(placed.top + hint.height);
      expect(placed.top + bridge.y + bridge.h).toBe(control.top);
    }
  });

  it('keeps a tall tooltip inside a small window on the roomier side, letting the pointer through when it covers the control', () => {
    const control = rect(20, 115, 16, 16);
    const hint = rect(0, 0, 200, 110);
    const placed = below(control, hint, 320, 200);
    expect(placed.side).toBe('above');
    expect(placed.top).toBeGreaterThanOrEqual(8);
    expect(placed.top + hint.height).toBeLessThanOrEqual(200 - 8);
    expect(placed.overControl).toBe(true);
    // With room on one side, it never covers the control.
    expect(below(control, rect(0, 0, 200, 40), 320, 200).overControl).toBeUndefined();
  });

  it('has no size when the tooltip touches or overlaps its control', () => {
    const control = rect(100, 200, 44, 44);
    expect(bridgeOver(control, { side: 'below', left: 100, top: 240 }, rect(0, 0, 80, 24)).h).toBe(0);
    expect(bridgeOver(control, { side: 'beside', left: 140, top: 200 }, rect(0, 0, 80, 24)).w).toBe(0);
  });
});
