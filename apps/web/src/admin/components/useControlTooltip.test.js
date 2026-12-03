// Where a control tooltip goes, and the bridge to its control (useControlTooltip.js).
import { describe, expect, it } from 'vitest';
import { BELOW, BESIDE, bridgeOver, placeTooltip } from './useControlTooltip.js';

const rect = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
const overlaps = (place, hint, other) => place.left < other.right && place.left + hint.width > other.left
  && place.top < other.bottom && place.top + hint.height > other.top;

describe('the place of a control tooltip', () => {
  it('goes beside a rail control, unless that covers a neighbour, then under or above it', () => {
    // "Take the tour" with "Report a problem" to its right, as in the rail utilities.
    const control = rect(16, 700, 36, 36);
    const neighbour = rect(60, 700, 36, 36);
    const hint = rect(0, 0, 110, 28);
    const covers = (place) => overlaps(place, hint, neighbour);
    expect(placeTooltip(control, hint, 1440, 900, BESIDE).side).toBe('beside');
    const placed = placeTooltip(control, hint, 1440, 900, BESIDE, covers);
    expect(placed.side).toBe('below');
    expect(placed.passThrough).toBeUndefined();
    expect(overlaps(placed, hint, neighbour)).toBe(false);
    expect(overlaps(placed, hint, control)).toBe(false);
  });

  it('lets the pointer through when every side that fits would cover another control', () => {
    const control = rect(16, 700, 36, 36);
    const placed = placeTooltip(control, rect(0, 0, 110, 28), 1440, 900, BESIDE, () => true);
    expect(placed).toMatchObject({ side: 'beside', passThrough: true });
  });

  it('goes above a control near the window corner instead of over it', () => {
    const control = rect(960, 720, 36, 36);
    const hint = rect(0, 0, 120, 28);
    for (const placement of [BESIDE, BELOW]) {
      const placed = placeTooltip(control, hint, 1024, 768, placement);
      expect(placed.side).toBe('above');
      expect(placed.top + hint.height).toBeLessThan(control.top);
      expect(placed.passThrough).toBeUndefined();
    }
  });

  it('caps a tall tooltip to the roomier side of a small window, off its control and hoverable', () => {
    const control = rect(20, 115, 16, 16);
    const hint = rect(0, 0, 200, 110);
    const placed = placeTooltip(control, hint, 320, 200, BELOW);
    expect(placed).toMatchObject({ side: 'above', top: 8, maxHeight: 101 });
    expect(placed.top + placed.maxHeight).toBeLessThanOrEqual(control.top);
    expect(placed.passThrough).toBeUndefined();
    // With room on one side, it is not capped.
    expect(placeTooltip(control, rect(0, 0, 200, 40), 320, 200, BELOW).maxHeight).toBeUndefined();
  });

  it('caps a tooltip taller than the window inside it, on every placement', () => {
    const control = rect(100, 60, 16, 16);
    const hint = rect(0, 0, 200, 400);
    for (const placement of [BESIDE, BELOW]) {
      const placed = placeTooltip(control, hint, 1024, 300, placement);
      expect(placed.side).toBe('below');
      expect(placed.top).toBe(control.bottom + placement.gap);
      expect(placed.top + placed.maxHeight).toBe(300 - 8);
    }
  });
});

describe('the bridge to a control tooltip', () => {
  it('spans the whole gap beside a control taller than its tooltip, and stops at the control', () => {
    const control = rect(100, 200, 36, 36);
    const hint = rect(0, 0, 120, 24);
    const placed = placeTooltip(control, hint, 1440, 900, BESIDE);
    expect(placed).toMatchObject({ side: 'beside', left: 144, top: 206 });
    const bridge = bridgeOver(control, placed, hint);
    expect(placed.left + bridge.x).toBe(control.right);
    expect(bridge.w).toBe(8);
    expect(placed.top + bridge.y).toBe(control.top);
    expect(placed.top + bridge.y + bridge.h).toBe(control.bottom);
  });

  it('spans the gap under a control across both widths, and stops at the control', () => {
    const control = rect(100, 200, 44, 44);
    const hint = rect(0, 0, 160, 24);
    const placed = placeTooltip(control, hint, 1440, 900, BELOW);
    const bridge = bridgeOver(control, placed, hint);
    expect(placed.top + bridge.y).toBe(control.bottom);
    expect(bridge.h).toBe(6);
    expect(placed.left + bridge.x).toBe(Math.min(control.left, placed.left));
    expect(placed.left + bridge.x + bridge.w).toBe(Math.max(control.right, placed.left + hint.width));
  });

  it('spans the gap above a control', () => {
    const control = rect(960, 720, 36, 36);
    const hint = rect(0, 0, 120, 28);
    const placed = placeTooltip(control, hint, 1024, 768, BELOW);
    const bridge = bridgeOver(control, placed, hint);
    expect(placed.top + bridge.y).toBe(placed.top + hint.height);
    expect(placed.top + bridge.y + bridge.h).toBe(control.top);
  });

  it('has no size when the tooltip touches or overlaps its control', () => {
    const control = rect(100, 200, 44, 44);
    expect(bridgeOver(control, { side: 'below', left: 100, top: 240 }, rect(0, 0, 80, 24)).h).toBe(0);
    expect(bridgeOver(control, { side: 'beside', left: 140, top: 200 }, rect(0, 0, 80, 24)).w).toBe(0);
  });
});
