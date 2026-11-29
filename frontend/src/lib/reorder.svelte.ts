/**
 * Reordering a list by dragging a row's grip (saved queries in Manage
 * queries). The grip also moves its row with ↑ and ↓ when it has focus. Rows carry `data-reorder={i}` inside one container, and get the
 * classes from `rowClass(i)` for the drop line and the row being dragged.
 */

export class Reorder {
  /** The row being dragged. */
  from = $state<number | null>(null);
  /** The gap it would land in: 0 is before the first row, `length` after the last. */
  gap = $state<number | null>(null);

  constructor(
    private opts: {
      /** How many rows there are. */
      length: () => number;
      /** Moves row `from` to index `to`. */
      move: (from: number, to: number) => void;
      /** Whether a row can land in this gap (say, not above a pinned row). */
      allowed?: (gap: number) => boolean;
      disabled?: () => boolean;
    },
  ) {}

  private ok(gap: number) {
    const from = this.from;
    return from !== null && gap !== from && gap !== from + 1 && (this.opts.allowed?.(gap) ?? true);
  }

  /** Classes for row `i`: the line where the dragged row would land, and the dragged row. */
  rowClass(i: number) {
    const shown = this.gap !== null && this.ok(this.gap);
    return {
      'drop-before': shown && this.gap === i,
      'drop-after': shown && this.gap === i + 1 && i === this.opts.length() - 1,
      'reorder-dragged': this.from === i,
    };
  }

  /** Event handlers for row `i`'s grip, to spread on it. */
  grip(i: number) {
    return {
      onpointerdown: (e: PointerEvent) => {
        if (e.button !== 0 || this.opts.disabled?.()) return;
        e.preventDefault();
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        this.from = i;
        this.gap = null;
      },
      onpointermove: (e: PointerEvent) => {
        if (this.from === null) return;
        const grip = e.currentTarget as HTMLElement;
        const list = grip.closest('[data-reorder]')?.parentElement;
        const row = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('[data-reorder]');
        if (!row || row.parentElement !== list) return;
        const r = row.getBoundingClientRect();
        this.gap = Number(row.dataset.reorder) + (e.clientY > r.top + r.height / 2 ? 1 : 0);
      },
      onpointerup: () => {
        if (this.from !== null && this.gap !== null && this.ok(this.gap)) {
          const to = this.gap > this.from ? this.gap - 1 : this.gap;
          this.opts.move(this.from, to);
        }
        this.from = this.gap = null;
      },
      onpointercancel: () => {
        this.from = this.gap = null;
      },
      onkeydown: (e: KeyboardEvent) => {
        if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || this.opts.disabled?.()) return;
        e.preventDefault();
        const to = i + (e.key === 'ArrowUp' ? -1 : 1);
        const gap = e.key === 'ArrowUp' ? i - 1 : i + 2;
        if (to < 0 || to >= this.opts.length() || !(this.opts.allowed?.(gap) ?? true)) return;
        this.opts.move(i, to);
        // keep focus on the grip of the row that moved
        const list = (e.currentTarget as HTMLElement).closest('[data-reorder]')?.parentElement;
        requestAnimationFrame(() =>
          list?.querySelector<HTMLElement>(`:scope > [data-reorder="${to}"] .reorder-grip`)?.focus(),
        );
      },
    };
  }
}

/** Moves an item of an array (a $state proxy is changed in place). */
export function moveItem<T>(list: T[], from: number, to: number) {
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
}
