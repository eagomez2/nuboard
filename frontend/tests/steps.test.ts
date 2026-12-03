import { describe, expect, it } from 'vitest';
import { atOrBeforeIndex, nearestIndex, shownIndex } from '../src/lib/steps';

// the linear scans the Media page, MediaCard and the Shortlist used before lib/steps
const linearNearest = (xs: number[], x: number) => {
  let best = -1;
  for (let i = 0; i < xs.length; i++) if (best < 0 || Math.abs(xs[i] - x) < Math.abs(xs[best] - x)) best = i;
  return best;
};
const linearAtOrBefore = (xs: number[], x: number) => {
  if (!xs.length) return -1;
  let idx = 0;
  for (let i = 0; i < xs.length; i++) if (xs[i] <= x) idx = i;
  return idx;
};

describe('nearestIndex', () => {
  it('finds the closest step, ties going to the earlier one', () => {
    const xs = [0, 10, 20, 40];
    expect(nearestIndex(xs, 14)).toBe(1);
    expect(nearestIndex(xs, 15)).toBe(1);
    expect(nearestIndex(xs, 16)).toBe(2);
    expect(nearestIndex(xs, 30)).toBe(2);
    expect(nearestIndex(xs, -5)).toBe(0);
    expect(nearestIndex(xs, 99)).toBe(3);
    expect(nearestIndex([], 3)).toBe(-1);
    expect(nearestIndex([7], 3)).toBe(0);
  });

  it('measures the distance after `map`, as on a log axis', () => {
    expect(nearestIndex([1, 100], 10)).toBe(0); // tie in log10: earlier
    expect(nearestIndex([1, 100], 20, Math.log10)).toBe(1);
    expect(nearestIndex([1, 100], 20)).toBe(0);
  });

  it('agrees with a linear scan, repeated steps included', () => {
    const xs = [0, 2, 2, 5, 5, 5, 9, 12];
    for (let x = -2; x <= 14; x += 0.5) expect(nearestIndex(xs, x)).toBe(linearNearest(xs, x));
    expect(nearestIndex(Float64Array.from(xs), 4)).toBe(3);
  });
});

describe('atOrBeforeIndex', () => {
  it('finds the last step at or before, and the first when none is', () => {
    const xs = [0, 2, 2, 5, 9];
    for (let x = -2; x <= 11; x += 0.5) expect(atOrBeforeIndex(xs, x)).toBe(linearAtOrBefore(xs, x));
    expect(atOrBeforeIndex([3, 4], 1)).toBe(0);
    expect(atOrBeforeIndex([], 1)).toBe(-1);
  });
});

describe('shownIndex', () => {
  it('picks the last item without a target, else the nearest or the one at or before', () => {
    const xs = [10, 20, 30];
    expect(shownIndex(xs, null, false)).toBe(2);
    expect(shownIndex(xs, null, true)).toBe(2);
    expect(shownIndex(xs, 28, false)).toBe(1);
    expect(shownIndex(xs, 28, true)).toBe(2);
    expect(shownIndex([], 28, true)).toBe(-1);
  });
});
