// Finding a step in a list of steps sorted in ascending order: the nearest one, or the
// last one at or before a given step. Ties go to the earlier step.

/**
 * Index of the value in `sorted` (ascending) closest to `x`, or -1 when it is empty.
 * Ties go to the earlier value, and of equal values to the first. With `map` the
 * distance is measured after mapping the values (on a log axis, `Math.log10`).
 */
export function nearestIndex(sorted: ArrayLike<number>, x: number, map?: (v: number) => number): number {
  const n = sorted.length;
  if (!n) return -1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0) {
    const f = map ?? ((v: number) => v);
    const v = f(x);
    if (Math.abs(f(sorted[lo - 1]) - v) <= Math.abs(f(sorted[lo]) - v)) lo--;
  }
  while (lo > 0 && sorted[lo - 1] === sorted[lo]) lo--;
  return lo;
}

/**
 * Index of the last value in `sorted` (ascending) at or before `x`; the first index
 * when every value is after `x`, and -1 when `sorted` is empty.
 */
export function atOrBeforeIndex(sorted: ArrayLike<number>, x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return sorted.length ? Math.max(0, lo - 1) : -1;
}

/**
 * The item a media card shows of its `steps` for the page's step `target`: the last
 * one when there is no target, else the nearest one (`nearest`) or the last one at or
 * before it. -1 when there are no steps. The Media page and MediaCard both use this,
 * so the page's read-outs name the item the card shows.
 */
export function shownIndex(steps: ArrayLike<number>, target: number | null, nearest: boolean): number {
  if (!steps.length) return -1;
  if (target === null) return steps.length - 1;
  return nearest ? nearestIndex(steps, target) : atOrBeforeIndex(steps, target);
}
