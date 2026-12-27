import { afterEach, describe, expect, it, vi } from 'vitest';
import { inUnits, onUnits, setUnits, units } from './units';

afterEach(() => {
  setUnits('km');
});

describe('units', () => {
  it('converts kilometres to miles when toggled and notifies listeners', () => {
    setUnits('km');
    expect(units()).toBe('km');
    expect(inUnits(100)).toBe(100);

    const spy = vi.fn();
    onUnits(spy);
    setUnits('mi');
    expect(units()).toBe('mi');
    expect(inUnits(160.9344)).toBeCloseTo(100, 4);
    expect(spy).toHaveBeenCalledTimes(1);

    // Setting the same unit does not re-notify.
    setUnits('mi');
    expect(spy).toHaveBeenCalledTimes(1);

    setUnits('km');
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
