<script lang="ts">
  import Icon from './Icon.svelte';
  import { keyFilter } from '../lib/keyfilter';
  import { tailName } from '../lib/format';

  /**
   * Pick one scalar out of many: a button that opens a searchable list (type to narrow, ↑ ↓ and
   * Enter to pick, Esc to close). Every screen that picks a scalar uses it, so hundreds of scalars
   * stay easy to find. Without `label` the button shows the picked scalar, like a menu; with it,
   * the button shows that text (such as "All 24"). With `pressed` too, the button is one choice of
   * a `.seg` group, on while `pressed` is true (as Charts' X axis "Scalar…").
   */
  let {
    metrics,
    value,
    onpick,
    label,
    none,
    disabled = false,
    size = 'md',
    ariaLabel = 'Scalar',
    title,
    pressed,
    onpickall,
  }: {
    metrics: string[];
    value: string;
    onpick: (m: string) => void;
    /** Text of the button instead of the picked scalar. */
    label?: string;
    /** Label of an empty first choice (no scalar), such as "None". */
    none?: string;
    disabled?: boolean;
    size?: 'sm' | 'md';
    ariaLabel?: string;
    title?: string;
    /** Draw the button as a `.seg` choice that is on while this is true. */
    pressed?: boolean;
    /** With it, a typed filter offers "Add all N matching", which passes every match at once. */
    onpickall?: (ms: string[]) => void;
  } = $props();

  const LIMIT = 300;
  let open = $state(false);
  let find = $state('');
  let index = $state(0);
  let el = $state<HTMLElement>();
  let input = $state<HTMLInputElement>();

  // on open: place the list in the window, not inside the box that holds the button, so a
  // scrolling side panel (as Hypotheses') cannot clip it. It sits below the button, left edges
  // lined up; with no room on the right it lines up right edges (as for a picker at the right end
  // of a toolbar), and it opens upward when there is more room above. Then focus the search box and
  // bring the picked scalar into view.
  let pop = $state<HTMLElement>();
  let place = $state('');
  function position() {
    if (!el || !pop) return;
    const r = el.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    const w = Math.min(360, vw - 16);
    let left = r.left + w > vw - 8 ? r.right - w : r.left;
    left = Math.max(8, Math.min(left, vw - w - 8));
    const below = vh - r.bottom - 12;
    const above = r.top - 12;
    const up = below < Math.min(pop.scrollHeight, 360) && above > below;
    const y = up ? `bottom: ${vh - r.top + 4}px` : `top: ${r.bottom + 4}px`;
    place = `${y}; left: ${left}px; width: ${w}px; max-height: ${Math.max(160, up ? above : below)}px`;
  }
  $effect(() => {
    if (!open || !el || !pop) return;
    position();
    input?.focus({ preventScroll: true });
    requestAnimationFrame(() => el?.querySelector('.opt.on')?.scrollIntoView({ block: 'nearest' }));
    // follow the button when the page or the panel scrolls, or the window resizes; a scroll inside
    // the list itself moves nothing
    const follow = (e: Event) => {
      if (!(e.target instanceof Node && pop?.contains(e.target))) position();
    };
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  });

  // the empty choice (when offered) stays first while nothing is typed
  const list = $derived.by((): string[] => {
    const f = keyFilter(find);
    const all = value && !metrics.includes(value) ? [value, ...metrics] : metrics;
    const hits = (f.empty ? all : all.filter((m) => f.test(m))).slice(0, LIMIT);
    return none !== undefined && f.empty ? ['', ...hits] : hits;
  });

  // every scalar the typed filter matches (not only the first LIMIT shown), for "Add all"
  const matches = $derived.by((): string[] => {
    const f = keyFilter(find);
    return f.empty ? [] : metrics.filter((m) => f.test(m));
  });
  function pickAll() {
    const ms = matches;
    open = false;
    find = '';
    onpickall?.(ms);
  }

  function toggle() {
    open = !open;
    find = '';
    index = Math.max(0, list.indexOf(value));
  }
  function pick(m: string) {
    open = false;
    find = '';
    if (m !== value) onpick(m);
  }
  function onkeydown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = list.length;
      if (n) index = (index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
      el?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && index < list.length) {
      e.preventDefault();
      pick(list[index]);
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      open = false;
    }
  }
  $effect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!el?.contains(e.target as Node)) open = false;
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  });
</script>

<span class="picker" class:small={size === 'sm'} bind:this={el}>
  {#if label && pressed !== undefined}
    <button
      class="segpick"
      aria-pressed={pressed}
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-label="{ariaLabel}: {value || 'none'}"
      title={title ?? value}
      {disabled}
      onclick={toggle}><span class="val" class:mono={pressed}>{label}</span><Icon name="chevron" size={12} /></button
    >
  {:else if label}
    <button class="btn btn-ghost sm" aria-expanded={open} aria-haspopup="dialog" {title} {disabled} onclick={toggle}
      ><Icon name="search" size={14} /> {label}</button
    >
  {:else}
    <button
      class="input mono trigger"
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-label="{ariaLabel}: {value || none || 'none'}"
      title={title ?? value}
      {disabled}
      onclick={toggle}
      ><span class="val" class:faint={!value}>{value ? tailName(value, size === 'sm' ? 20 : 26) : none || '—'}</span
      ><Icon name="chevron" size={13} /></button
    >
  {/if}
  {#if open}
    <div class="card pop" style={place} role="dialog" aria-label="Pick a scalar" bind:this={pop}>
      <input
        class="input sm mono"
        placeholder="Filter {metrics.length} scalars (/regex/, !exclude)"
        aria-label="Filter the scalar list"
        bind:this={input}
        bind:value={find}
        oninput={() => {
          // a new filter starts at its first match, not where the full list was scrolled
          index = 0;
          pop?.querySelector('.list')?.scrollTo(0, 0);
        }}
        {onkeydown}
      />
      <div class="list" role="listbox" aria-label="Scalars">
        {#each list as m, i (m)}
          <button
            class="opt mono"
            class:none={m === ''}
            role="option"
            data-i={i}
            aria-selected={i === index}
            class:on={m === value}
            class:tail={m !== ''}
            title={m || none}
            onmouseenter={() => (index = i)}
            onclick={() => pick(m)}
            >{#if m}<span dir="ltr">{m}</span>{:else}{none}{/if}</button
          >
        {:else}
          <p class="faint small">No scalar matches “{find}”.</p>
        {/each}
      </div>
      {#if list.length >= LIMIT}<p class="faint small">Showing the first {LIMIT}; type to narrow.</p>{/if}
      {#if onpickall && matches.length > 1}
        <button class="btn btn-ghost sm all" onclick={pickAll}>Add all {matches.length} matching</button>
      {/if}
    </div>
  {/if}
</span>

<style>
  .picker {
    position: relative;
    display: inline-flex;
    min-width: 0;
  }
  .trigger {
    display: inline-flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 240px;
    max-width: 100%;
    font-size: 12.5px;
    text-align: left;
    cursor: pointer;
  }
  .segpick {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 220px;
  }
  .small .trigger {
    width: 200px;
    height: 30px;
  }
  .val {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  /* fixed, placed by position(): an ancestor that scrolls (a side panel) must not clip it */
  .pop {
    position: fixed;
    z-index: 30;
    width: 360px;
    max-width: calc(100vw - 16px);
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    box-shadow: var(--lift);
  }
  .list {
    max-height: 320px;
    min-height: 0;
    flex: 0 1 auto;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
  }
  .opt {
    border: 0;
    background: none;
    text-align: left;
    padding: 5px 8px;
    border-radius: 6px;
    font-size: 12.5px;
    color: var(--text);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: none;
  }
  .opt.none {
    font-family: var(--sans);
    color: var(--muted);
  }
  .opt[aria-selected='true'] {
    background: var(--panel-2);
  }
  .opt.on {
    color: var(--accent);
    font-weight: 600;
  }
  .all {
    align-self: flex-start;
  }
  .small p,
  .pop p {
    margin: 4px 8px;
    font-size: 12px;
  }
</style>
