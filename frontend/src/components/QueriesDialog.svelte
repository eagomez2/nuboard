<script lang="ts">
  import Icon from './Icon.svelte';
  import { api } from '../lib/api';
  import { confirmAction } from '../lib/dialog.svelte';
  import { EXAMPLES, type SavedQuery } from '../lib/queries';

  // Manage the saved queries of the query bar: rename, edit, reorder and delete them, and add
  // examples. Opened from the bar's ▾ menu; nothing is written until Save, which sends the whole
  // list and keeps the dialog open with the server's error when a query does not parse.
  let {
    open = $bindable(false),
    onuse,
    onsaved,
  }: {
    open?: boolean;
    /** Put a query in the bar and apply it. */
    onuse: (query: string) => void;
    /** The saved queries changed. */
    onsaved: (queries: SavedQuery[]) => void;
  } = $props();

  let el = $state<HTMLDialogElement>();
  let rows = $state<SavedQuery[]>([]);
  let loaded = ''; // the list as loaded, to tell whether anything changed
  let error = $state('');
  let saving = $state(false);
  let list = $state<HTMLElement>();

  const draft = $derived(
    rows.filter((q) => q.query.trim()).map((q) => ({ name: q.name.trim() || q.query.trim(), query: q.query.trim() })),
  );
  const changed = $derived(JSON.stringify(draft) !== loaded);
  const has = (query: string) => rows.some((q) => q.query.trim() === query);

  $effect(() => {
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      load();
    } else if (!open && el.open) el.close();
  });

  async function load() {
    error = '';
    try {
      const got = await api.queries();
      rows = got.map((q) => ({ ...q }));
      loaded = JSON.stringify(got);
    } catch (e) {
      rows = [];
      loaded = '[]';
      error = `Could not load the saved queries: ${(e as Error).message}`;
    }
  }

  async function close() {
    if (changed && !(await confirmAction('Discard the changes?', 'The saved queries stay as they were.'))) return;
    open = false;
  }

  async function save() {
    saving = true;
    error = '';
    try {
      const got = await api.replaceQueries(draft);
      rows = got.map((q) => ({ ...q }));
      loaded = JSON.stringify(got);
      onsaved(got);
      open = false;
    } catch (e) {
      error = (e as Error).message;
    } finally {
      saving = false;
    }
  }

  function move(i: number, by: number) {
    const j = i + by;
    if (j < 0 || j >= rows.length) return;
    const [row] = rows.splice(i, 1);
    rows.splice(j, 0, row);
    // keep the focus on the moved row's button, so ↑ ↓ can be pressed again
    queueMicrotask(() =>
      list?.querySelector<HTMLButtonElement>(`[data-row="${j}"] .${by < 0 ? 'up' : 'down'}`)?.focus(),
    );
  }

  async function add(q: SavedQuery = { name: '', query: '' }) {
    rows.push({ ...q });
    if (q.query) return;
    await Promise.resolve();
    list?.querySelector<HTMLInputElement>(`[data-row="${rows.length - 1}"] input`)?.focus();
  }

  async function use(query: string) {
    if (changed && !(await confirmAction('Discard the changes?', 'The saved queries stay as they were.'))) return;
    open = false;
    onuse(query);
  }
</script>

<dialog
  bind:this={el}
  class="card queries"
  aria-labelledby="nb-queries-title"
  oncancel={(e) => {
    e.preventDefault();
    close();
  }}
  onclose={() => (open = false)}
  onclick={(e) => e.target === el && close()}
>
  {#if open}
    <div class="qhead">
      <h2 id="nb-queries-title">Saved queries</h2>
      <button class="btn btn-ghost close" aria-label="Close" onclick={close}><Icon name="x" size={16} /></button>
    </div>
    <p class="faint lead">
      Offered by the ▾ menu of the query bar, in this order. Kept in <span class="mono">queries.json</span> in the served
      folder, so every browser sees them. Each query is checked when you save.
    </p>

    <div class="rows" bind:this={list}>
      {#each rows as q, i (i)}
        <div class="row" data-row={i}>
          <span class="moves">
            <button
              type="button"
              class="btn btn-ghost mv up"
              aria-label="Move {q.name || 'this query'} up"
              title="Move up"
              disabled={i === 0}
              onclick={() => move(i, -1)}><Icon name="chevron" size={12} /></button
            >
            <button
              type="button"
              class="btn btn-ghost mv down"
              aria-label="Move {q.name || 'this query'} down"
              title="Move down"
              disabled={i === rows.length - 1}
              onclick={() => move(i, 1)}><Icon name="chevron" size={12} /></button
            >
          </span>
          <input class="input" bind:value={q.name} placeholder={q.query.trim() || 'Name'} aria-label="Name" />
          <input
            class="input mono"
            bind:value={q.query}
            placeholder="where status != crashed"
            spellcheck="false"
            aria-label="Query"
          />
          <button
            type="button"
            class="btn btn-ghost del"
            aria-label="Remove {q.name || q.query || 'this query'}"
            title="Remove"
            onclick={() => rows.splice(i, 1)}><Icon name="x" size={13} /></button
          >
        </div>
      {:else}
        <p class="faint none">None yet. Add one here, take an example below, or use Save this query… in the ▾ menu.</p>
      {/each}
    </div>
    <div class="acts">
      <button type="button" class="btn" onclick={() => add()}><Icon name="plus" size={13} /> Add a query</button>
      <span class="grow"></span>
      <button type="button" class="btn" onclick={close}>Cancel</button>
      <button type="button" class="btn btn-primary" disabled={!changed || saving} onclick={save}>Save</button>
    </div>
    {#if error}<p class="err" role="alert">{error}</p>{/if}

    <h3>Examples</h3>
    <p class="faint lead">
      Useful expressions to start from. Change the names (<span class="mono">train/loss</span>,
      <span class="mono">config.lr</span>, <span class="mono">sweep</span>) to the ones in your runs.
    </p>
    <div class="examples">
      {#each EXAMPLES as ex (ex.name)}
        <div class="ex">
          <div class="exhead">
            <strong>{ex.name}</strong>
            <span class="exacts">
              <button
                type="button"
                class="btn btn-ghost sm"
                title="Put it in the query bar"
                onclick={() => use(ex.query)}>Use</button
              >
              <button
                type="button"
                class="btn sm"
                disabled={has(ex.query)}
                onclick={() => add({ name: ex.name, query: ex.query })}
                >{has(ex.query) ? 'Added' : 'Add to mine'}</button
              >
            </span>
          </div>
          <code class="mono exq">{ex.query}</code>
          <p class="faint does">{ex.does}</p>
        </div>
      {/each}
    </div>
  {/if}
</dialog>

<style>
  .queries {
    width: min(720px, calc(100vw - 32px));
    max-height: min(820px, calc(100vh - 48px));
    margin: auto;
    padding: 18px 20px 20px;
    color: var(--text);
    overflow: auto;
    box-shadow:
      0 24px 60px -20px rgba(0, 0, 0, 0.35),
      0 2px 6px rgba(0, 0, 0, 0.08);
  }
  .queries::backdrop {
    background: rgba(10, 14, 20, 0.35);
    backdrop-filter: blur(2px);
  }
  .qhead {
    display: flex;
    align-items: center;
  }
  h2 {
    font-size: 17px;
    margin: 0;
  }
  h3 {
    font-size: 14px;
    margin: 22px 0 0;
  }
  .close {
    margin-left: auto;
  }
  .lead {
    font-size: 12.5px;
    line-height: 1.5;
    margin: 6px 0 12px;
  }
  .rows {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .row {
    display: grid;
    grid-template-columns: auto minmax(0, 2fr) minmax(0, 3fr) auto;
    gap: 6px;
    align-items: center;
  }
  .moves {
    display: flex;
    flex-direction: column;
  }
  .mv {
    height: 16px;
    width: 22px;
    padding: 0;
    justify-content: center;
  }
  .mv.up :global(svg) {
    transform: rotate(180deg);
  }
  .del {
    width: 30px;
    padding: 0;
    justify-content: center;
  }
  .none {
    font-size: 13px;
    margin: 4px 0;
  }
  .acts {
    display: flex;
    gap: 8px;
    margin-top: 12px;
  }
  .grow {
    flex: 1;
  }
  .err {
    color: var(--err);
    font-size: 13px;
    margin: 8px 0 0;
  }
  .examples {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
    gap: 8px;
  }
  .ex {
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 8px 10px;
    min-width: 0;
  }
  .exhead {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
  }
  .exacts {
    margin-left: auto;
    display: flex;
    gap: 4px;
  }
  .btn.sm {
    height: 26px;
    padding: 0 8px;
    font-size: 12.5px;
  }
  .exq {
    display: block;
    font-size: 12px;
    margin-top: 4px;
    overflow-wrap: anywhere;
    color: var(--accent);
  }
  .does {
    font-size: 12px;
    margin: 4px 0 0;
    line-height: 1.4;
  }
  @media (max-width: 560px) {
    .row {
      grid-template-columns: auto minmax(0, 1fr) auto;
      grid-template-areas: 'mv name del' 'mv query query';
    }
    .moves {
      grid-area: mv;
    }
    .row input:not(.mono) {
      grid-area: name;
    }
    .row input.mono {
      grid-area: query;
    }
    .del {
      grid-area: del;
    }
  }
</style>
