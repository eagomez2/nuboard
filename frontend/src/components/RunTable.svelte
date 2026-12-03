<script lang="ts">
  import Icon from './Icon.svelte';
  import JobChips from './JobChips.svelte';
  import Status from './Status.svelte';
  import TagPills from './TagPills.svelte';
  import { api, EditConflict, num, type FieldDef, type FieldValue, type RunBrief } from '../lib/api';
  import { resolveFields } from '../lib/conflicts';
  import { fieldProblem, fieldText, parseFieldValue } from '../lib/fields';
  import { defaultMetric, defaultStat, fmtAgo, fmtDateTime, fmtDuration, fmtNum, fmtValue } from '../lib/format';
  import { rememberStat, statFor, type Stat } from '../lib/stat';
  import { directionOf } from '../lib/directions.svelte';
  import { keyFilter } from '../lib/keyfilter';
  import { pickMatches } from '../lib/runlabel';
  import ScalarStat from './ScalarStat.svelte';
  import { router, type Page } from '../lib/router.svelte';
  import { SCOPED_PAGES } from '../lib/scoped';
  import { ask, notice } from '../lib/dialog.svelte';
  import { defineProperty, valueField } from '../lib/properties';
  import { editTags, knownTags, parseTags } from '../lib/tags';
  import { app } from '../lib/state.svelte';
  import { fonts, textWidth } from '../lib/measure.svelte';

  const ROW = 56;
  const MAX_COMPARE = 8;
  let scrollTop = $state(0);
  let viewport = $state(600);
  let editing = $state<string | null>(null);
  let noteDraft = $state('');
  // `start` is the stored value the edit began from: the save is refused if it changed meanwhile
  let fieldEdit = $state<{ key: string; field: string; start: FieldValue | null } | null>(null);
  let fieldDraft = $state('');
  let menu = $state(false);
  let colFind = $state('');
  let colFindEl = $state<HTMLInputElement>();
  $effect(() => {
    if (menu) colFindEl?.focus();
  });
  const colFilter = $derived(keyFilter(colFind));
  const colMatch = (name: string) => colFilter.test(name);
  // The Columns menu is fixed to the window, under its button, so a short table cannot clip it
  let menuButton = $state<HTMLButtonElement | null>(null);
  let menuPos = $state({ top: 0, right: 0, maxHeight: 420 });
  function placeMenu() {
    if (!menuButton) return;
    const r = menuButton.getBoundingClientRect();
    menuPos = {
      top: r.bottom + 6,
      right: Math.max(8, window.innerWidth - r.right),
      maxHeight: Math.max(160, Math.min(420, window.innerHeight - r.bottom - 18)),
    };
  }
  $effect(() => {
    if (!menu) return;
    placeMenu();
    window.addEventListener('scroll', placeMenu, true);
    window.addEventListener('resize', placeMenu);
    return () => {
      window.removeEventListener('scroll', placeMenu, true);
      window.removeEventListener('resize', placeMenu);
    };
  });

  // Property definitions of the listed projects, so edits in the table keep their types
  let defs = $state<Record<string, FieldDef[]>>({});
  $effect(() => {
    for (const p of new Set((app.runs?.runs ?? []).map((r) => r.project)))
      if (!(p in defs)) {
        defs[p] = [];
        api.fields(p).then((res) => (defs[p] = res.fields));
      }
  });
  const listedProjects = $derived([...new Set((app.runs?.runs ?? []).map((r) => r.project))]);
  const defOf = (r: RunBrief, name: string) => defs[r.project]?.find((d) => d.name === name);
  /** Parse a value typed in the table for `name` on `r`'s project; a string is a problem to show. */
  function typedValue(r: RunBrief, name: string, raw: string): { value: FieldValue | null } | string {
    const d = defOf(r, name);
    if (!d) return { value: parseField(raw) };
    return fieldProblem(raw, d) ?? { value: parseFieldValue(raw, d.type) };
  }
  const errText = (e: unknown) => String(e instanceof Error ? e.message : e).replace(/^\d+ /, '');

  const find = $derived(router.get('find'));
  const showArchived = $derived(router.get('archived') === '1');
  const metrics = $derived(app.runs?.metrics ?? []);
  const metric = $derived.by(() => {
    const m = router.get('metric');
    if (m && metrics.includes(m)) return m;
    return defaultMetric(metrics);
  });
  // the result column shows each run's min, max or last value of the scalar (see lib/stat.ts), and
  // sorts first in the scalar's direction (lib/directions.svelte.ts): ↑ highest first, ↓ lowest
  const direction = $derived(directionOf(listedProjects, metric, true, router.get('dir')));
  const resultMode = $derived(statFor('runs', metric, router.get('res'), true, direction.direction ?? undefined));
  function setResult(stat: Stat) {
    rememberStat('runs', metric, stat);
    router.set({ res: stat });
  }

  function result(r: RunBrief): number | null {
    const s = r.summary[metric];
    if (!s) return null;
    if (resultMode === 'last') return num(s.last);
    return resultMode === 'min' ? s.min : s.max;
  }

  const sortedRows = $derived.by(() => {
    let list = (app.runs?.runs ?? []).filter((r) => showArchived || !r.archived);
    if (find) list = list.filter((r) => pickMatches(r, find));
    const sort = router.get('sort');
    if (sort) {
      const dir = router.get('desc') ? -1 : 1;
      const key = (r: RunBrief): number | string | null =>
        sort === 'result'
          ? result(r)
          : sort === 'name'
            ? r.name
            : sort === 'status'
              ? r.status
              : sort === 'duration'
                ? r.duration
                : r.started;
      list = [...list].sort((a, b) => {
        const ka = key(a);
        const kb = key(b);
        if (ka === null || (typeof ka === 'number' && Number.isNaN(ka))) return 1;
        if (kb === null || (typeof kb === 'number' && Number.isNaN(kb))) return -1;
        return (ka < kb ? -1 : ka > kb ? 1 : 0) * dir;
      });
    }
    return list;
  });

  // While the pointer is over the rows, live updates change values in place but never move
  // rows, so the row under the cursor stays put; runs that appear meanwhile go at the end.
  let frozen = $state<string[] | null>(null);
  const rows = $derived.by(() => {
    if (!frozen) return sortedRows;
    const byKey = new Map(sortedRows.map((r) => [r.key, r]));
    const out = frozen.flatMap((k) => byKey.get(k) ?? []);
    const seen = new Set(frozen);
    return [...out, ...sortedRows.filter((r) => !seen.has(r.key))];
  });

  // Config keys whose values differ between the listed runs: the ones worth showing.
  const varying = $derived.by(() => {
    // the first value seen per key; a key drops out of the comparison once it differs. It reads
    // `sortedRows`, not `rows`: the order does not matter, and `rows` changes on each pointer
    // enter and leave of the table
    const first = new Map<string, string>();
    const differs = new Set<string>();
    for (const r of sortedRows)
      for (const [k, v] of Object.entries(r.config)) {
        if (differs.has(k)) continue;
        const text = JSON.stringify(v);
        const seen = first.get(k);
        if (seen === undefined) first.set(k, text);
        else if (seen !== text) differs.add(k);
      }
    return [...first.keys()].filter((k) => differs.has(k));
  });

  // Extra columns picked in the Columns menu: field:<name>, config:<key>, metric:<name>.
  const cols = $derived(router.list('cols'));
  const definedNames = $derived(new Set(Object.values(defs).flatMap((list) => list.map((d) => d.name))));
  const fieldNames = $derived.by(() => {
    const names = new Set<string>(listedProjects.flatMap((p) => (defs[p] ?? []).map((d) => d.name)));
    for (const r of app.runs?.runs ?? []) for (const k of Object.keys(r.fields ?? {})) names.add(k);
    for (const c of cols) if (c.startsWith('field:')) names.add(c.slice(6));
    return [...names].sort();
  });
  const configKeys = $derived.by(() => {
    const keys = new Set<string>();
    for (const r of app.runs?.runs ?? []) for (const k of Object.keys(r.config)) keys.add(k);
    return [...keys].sort();
  });
  // Columns are as wide as their widest value, so nothing is cut off; a table wider
  // than the window scrolls sideways. Notes are the one exception: they are capped.
  const pills = (tags: string[], max: number) =>
    tags.slice(0, max).reduce((w, t) => w + textWidth(t, 11, false, 550) + 20, 0) +
    (tags.length > max ? textWidth(`+${tags.length - max}`, 11) + 4 : 0);
  const widths = $derived.by(() => {
    void fonts.ready;
    const all = (app.runs?.runs ?? []).filter((r) => showArchived || !r.archived);
    let run = 220;
    let config = textWidth('CONFIG', 11.5, false, 600) + 12;
    let res = 170;
    let notes = 120;
    const extra = cols.map((c) => textWidth(colLabel(c), 11.5, true) + 30);
    for (const r of all) {
      const name =
        textWidth(r.name, 13.5, true, 600) +
        (r.alerts?.length ? textWidth(String(r.alerts.length), 11, true, 600) + 37 : 0) +
        (r.collections ?? []).reduce((w, c) => w + textWidth(c, 11) + 26, 0);
      const sub = (r.tags.length ? pills(r.tags, 3) + 6 : 0) + textWidth(`${r.path}/`, 11.5, true);
      run = Math.max(run, name, sub);
      const shown = varying.filter((k) => k in r.config);
      config = Math.max(
        config,
        shown.reduce((w, k) => w + textWidth(`${short(k)}=${fmtValue(r.config[k])}`, 12, true), 0) +
          10 * Math.max(0, shown.length - 1),
      );
      const value = result(r);
      if (value !== null)
        res = Math.max(
          res,
          textWidth(`${metric} · ${resultMode}`, 11.5, true) + 8 + textWidth(fmtNum(value), 14, true),
        );
      notes = Math.max(notes, textWidth(notePreview(r.notes ?? ''), 13));
      cols.forEach((c, i) => {
        const v = c.startsWith('field:') ? r.fields?.[c.slice(6)] : undefined;
        const w = Array.isArray(v) && v.length ? pills(v.map(String), 3) : textWidth(cell(r, c), 12.5, true);
        extra[i] = Math.max(extra[i], w);
      });
    }
    return {
      run: Math.ceil(run) + 4,
      config: Math.ceil(config) + 4,
      res: Math.ceil(res) + 4,
      notes: Math.min(480, notes + 4),
      extra,
    };
  });
  const template = $derived(
    `30px 26px 96px ${widths.run}px` +
      widths.extra.map((w, i) => ` ${Math.max(cols[i].startsWith('field:') ? 120 : 80, Math.ceil(w) + 4)}px`).join('') +
      ` ${widths.config}px ${widths.res}px 84px 80px 76px ${widths.notes}px`,
  );
  // The sum of the columns, the gaps between them and the row padding
  const width = $derived(
    template.split(' ').reduce((w, c) => w + parseFloat(c), 0) + 10 * (template.split(' ').length - 1) + 28,
  );

  function toggleCol(c: string) {
    const next = cols.includes(c) ? cols.filter((x) => x !== c) : [...cols, c];
    router.set({ cols: next.join(',') || null });
  }
  const showColumn = (name: string) => {
    if (!cols.includes(`field:${name}`)) router.set({ cols: [...cols, `field:${name}`].join(',') });
  };
  const projectsOf = (keys: string[]) =>
    [...new Set(keys.map((k) => app.runByKey(k)?.project))].filter((p): p is string => !!p).sort();

  // A new property for the listed projects, shown as a column whose cells are editable
  async function newProperty() {
    menu = false;
    const projects = projectsOf((app.runs?.runs ?? []).map((r) => r.key));
    const def = await defineProperty(projects);
    if (!def) return;
    for (const p of projects) defs[p] = (await api.fields(p)).fields;
    showColumn(def.name);
  }

  // Set one property on every selected run; a name not defined yet is defined first
  async function setPropertyOnSelected() {
    const keys = [...selected];
    const n = keys.length;
    const projects = projectsOf(keys);
    const defined = [...new Set(projects.flatMap((p) => (defs[p] ?? []).map((d) => d.name)))].sort();
    const shown = cols.filter((c) => c.startsWith('field:')).map((c) => c.slice(6));
    const res = await ask(
      `Set a property on ${n} run${n === 1 ? '' : 's'}`,
      [
        {
          label: 'Property',
          value: shown.find((f) => defined.includes(f)) ?? defined[0] ?? '',
          placeholder: 'e.g. verdict',
          suggestions: [...new Set([...defined, ...fieldNames])].sort(),
          hint: 'A new name is defined first, with its type.',
        },
      ],
      { confirm: 'Next' },
    );
    const name = res?.[0].trim();
    if (!name) return;
    let def = projects.flatMap((p) => defs[p] ?? []).find((d) => d.name === name);
    const missing = projects.filter((p) => !(defs[p] ?? []).some((d) => d.name === name));
    if (missing.length) {
      const made = await defineProperty(missing, {
        name,
        type: def?.type,
        title: def ? `Define ${name} here too` : 'Add a property',
      });
      if (!made) return;
      for (const p of missing) defs[p] = (await api.fields(p)).fields;
      def = made;
    }
    if (!def) return;
    const first = app.runByKey(keys[0]);
    const current = keys.every(
      (k) =>
        fieldText(app.runByKey(k)?.fields?.[def.name], def.type) === fieldText(first?.fields?.[def.name], def.type),
    )
      ? fieldText(first?.fields?.[def.name], def.type)
      : '';
    const field = def.name;
    const starts = Object.fromEntries(keys.map((k) => [k, app.runByKey(k)?.fields?.[field] ?? null]));
    const value = await ask(`Set ${def.name} on ${n} run${n === 1 ? '' : 's'}`, [valueField(def, current)], {
      confirm: 'Set property',
      message: def.description,
    });
    if (!value) return;
    const problem = fieldProblem(value[0], def);
    if (problem) return notice('Not saved', problem);
    const mine = parseFieldValue(value[0], def.type);
    let todo = keys;
    let expect = Object.fromEntries(keys.map((k) => [k, { fields: { [def.name]: starts[k] ?? null } }]));
    while (todo.length) {
      try {
        await api.annotate(todo, { fields: { [def.name]: mine } }, expect);
        break;
      } catch (e) {
        if (!(e instanceof EditConflict)) return notice('Not saved', errText(e));
        // the other runs are saved; ask about the ones someone changed meanwhile
        const changed = Object.entries(e.current);
        const theirs = changed[0]?.[1].fields?.[def.name];
        const keep = await resolveFields({ [def.name]: { mine, theirs } }, changed.length);
        if (!keep) break;
        todo = changed.map(([k]) => k);
        expect = Object.fromEntries(
          changed.map(([k, c]) => [k, { fields: { [def.name]: c.fields?.[def.name] ?? null } }]),
        );
      }
    }
    showColumn(def.name);
    app.loadRuns();
  }
  function colLabel(c: string) {
    const [kind, ...rest] = c.split(':');
    const name = rest.join(':');
    return kind === 'config' ? short(name) : name;
  }
  function cell(r: RunBrief, c: string): string {
    const [kind, ...rest] = c.split(':');
    const name = rest.join(':');
    if (kind === 'field') return fieldText(r.fields?.[name]);
    if (kind === 'config') return name in r.config ? fmtValue(r.config[name]) : '';
    const s = r.summary[name];
    return s ? fmtNum(num(s.last)) : '';
  }
  function startField(r: RunBrief, field: string) {
    fieldEdit = { key: r.key, field, start: r.fields?.[field] ?? null };
    fieldDraft = fieldText(r.fields?.[field], defOf(r, field)?.type);
  }
  // numbers and booleans are stored as such so queries like `score > 3` work
  function parseField(raw: string): FieldValue | null {
    const text = raw.trim();
    if (text === '') return null;
    if (text === 'true' || text === 'false') return text === 'true';
    return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(text) ? Number(text) : text;
  }

  async function saveField() {
    const edit = fieldEdit;
    if (!edit) return;
    fieldEdit = null;
    const r = app.runByKey(edit.key);
    if (!r) return;
    const typed = typedValue(r, edit.field, fieldDraft);
    if (typeof typed === 'string') return notice('Not saved', typed);
    const value = typed.value;
    const before = r.fields ?? {};
    if (JSON.stringify(value) === JSON.stringify(before[edit.field] ?? null)) return;
    const fields = { ...before };
    if (value === null) delete fields[edit.field];
    else fields[edit.field] = value;
    r.fields = fields;
    let start = edit.start;
    for (;;) {
      try {
        await api.annotate(
          [r.key],
          { fields: { [edit.field]: value } },
          { [r.key]: { fields: { [edit.field]: start } } },
        );
        return;
      } catch (e) {
        if (!(e instanceof EditConflict)) {
          r.fields = before;
          return notice('Not saved', errText(e));
        }
        const theirs = e.current[r.key]?.fields?.[edit.field] ?? null;
        if (await resolveFields({ [edit.field]: { mine: value, theirs } })) {
          start = theirs; // keep mine: save again over theirs
          continue;
        }
        const next = { ...before };
        if (theirs === null) delete next[edit.field];
        else next[edit.field] = theirs;
        r.fields = next;
        return;
      }
    }
  }
  // Add and remove tags on every selected run
  async function tagSelected() {
    const keys = [...selected];
    const n = keys.length;
    const used = [...new Set(keys.flatMap((k) => app.runByKey(k)?.tags ?? []))].sort();
    const res = await ask(
      `Tags of ${n} run${n === 1 ? '' : 's'}`,
      [
        {
          label: 'Add',
          placeholder: 'e.g. baseline, keep',
          suggestions: knownTags(),
          hint: 'Comma or space separated.',
        },
        ...(used.length
          ? [
              {
                label: 'Remove',
                multiple: true,
                options: used.map((t) => ({ value: t, label: t })),
                hint: 'Tags of the selected runs; pick the ones to remove.',
              },
            ]
          : []),
      ],
      { confirm: 'Save tags' },
    );
    if (!res) return;
    try {
      await editTags(keys, parseTags(res[0]), parseTags(res[1] ?? ''));
    } catch (e) {
      notice('Not saved', errText(e));
    }
  }
  async function addToCollection() {
    const keys = [...app.selected];
    const existing = [...new Set((app.runs?.runs ?? []).flatMap((r) => r.collections ?? []))];
    const res = await ask(
      `Add ${keys.length} run${keys.length === 1 ? '' : 's'} to a collection`,
      [
        {
          label: 'Collection',
          value: existing[0] ?? 'shortlist',
          suggestions: existing,
          hint: existing.length ? `Existing: ${existing.join(', ')}` : 'A new collection is created if needed.',
        },
      ],
      { confirm: 'Add' },
    );
    const name = res?.[0].trim();
    if (!name) return;
    await api.saveCollection({ name, add: keys });
    app.loadRuns();
    app.loadCollections();
  }
  function openAlert(r: RunBrief) {
    const first = r.alerts[0];
    router.go('charts', { sel: r.key, metric: first?.metric ?? null });
  }

  const start = $derived(Math.max(0, Math.floor(scrollTop / ROW) - 8));
  const end = $derived(Math.min(rows.length, Math.ceil((scrollTop + viewport) / ROW) + 8));
  const allSelected = $derived(rows.length > 0 && rows.every((r) => app.selected.has(r.key)));
  const someSelected = $derived(!allSelected && rows.some((r) => app.selected.has(r.key)));

  function toggle(key: string) {
    if (app.selected.has(key)) app.selected.delete(key);
    else app.selected.add(key);
  }
  function toggleAll() {
    if (allSelected) app.selected.clear();
    else rows.forEach((r) => app.selected.add(r.key));
  }
  // the Result column sorts best first: highest first unless lower is better (by the projects'
  // direction, else the guess from the name)
  const bestFirstDesc = (m: string, own: string | null = router.get('dir') || null) =>
    (directionOf(listedProjects, m, true, own).direction ?? defaultStat(m)) !== 'min';
  function sortBy(col: string) {
    const same = router.get('sort') === col;
    router.set({
      sort: col,
      desc: same
        ? router.get('desc')
          ? null
          : '1'
        : col === 'started' || (col === 'result' && bestFirstDesc(metric))
          ? '1'
          : null,
    });
  }
  async function annotate(keys: string[], patch: Parameters<typeof api.annotate>[1]) {
    for (const k of keys) {
      const r = app.runByKey(k);
      if (r) Object.assign(r, patch);
    }
    try {
      await api.annotate(keys, patch);
    } catch (e) {
      app.loadRuns(); // show what was really saved
      await notice('Not saved', errText(e));
    }
  }
  function startNote(r: RunBrief) {
    // multi-line (Markdown) notes are edited in the run's details
    if (r.notes?.includes('\n')) return router.set({ cmp: r.key, tab: 'notes' });
    editing = r.key;
    noteDraft = r.notes;
  }
  // first line of a note, without Markdown marks
  function notePreview(n: string): string {
    const line = n.split('\n').find((l) => l.trim()) ?? '';
    return line.replace(/^\s*(#+|[-*+]|\d+\.|>)\s*/, '').replace(/[*_`]/g, '');
  }
  async function saveNote(r: RunBrief) {
    if (editing !== r.key) return;
    editing = null;
    if (noteDraft !== r.notes) await annotate([r.key], { notes: noteDraft });
  }
  function short(k: string) {
    const parts = k.split('.');
    return parts[parts.length - 1];
  }
  /** Open a page limited to the selected runs. */
  const openSelected = (page: Page) => router.go(page, { sel: selected.join(',') });
  const selected = $derived([...app.selected]);
  const selectedArchived = $derived(selected.length > 0 && selected.every((k) => app.runByKey(k)?.archived));
  const arrow = (col: string) => (router.get('sort') === col ? (router.get('desc') ? ' ↓' : ' ↑') : '');
</script>

<div class="card panel">
  <div class="toolbar">
    <span class="muted">{rows.length} runs</span>
    <input
      class="input find"
      placeholder="Filter runs (name, id, tag, note; /regex/, !exclude)"
      aria-label="Filter runs"
      value={router.get('find')}
      oninput={(e) => router.set({ find: (e.currentTarget as HTMLInputElement).value || null })}
      onkeydown={(e) => e.key === 'Escape' && router.set({ find: null })}
    />
    <span class="label">Scalar</span>
    <ScalarStat
      {metrics}
      {metric}
      stat={resultMode}
      projects={listedProjects}
      onmetric={(m) =>
        router.set({
          metric: m,
          res: null,
          dir: null,
          // a table sorted by Result stays sorted best first for the new scalar
          ...(router.get('sort') === 'result' ? { desc: bestFirstDesc(m, null) ? '1' : null } : {}),
        })}
      onstat={setResult}
      ondir={(next) => {
        // flipping the arrow keeps a table sorted by Result best first
        if (router.get('sort') === 'result') router.set({ desc: next !== 'min' ? '1' : null });
      }}
    />
    <label class="toggle">
      <button
        class="switch"
        role="switch"
        aria-checked={showArchived}
        aria-label="Show archived"
        onclick={() => router.set({ archived: showArchived ? null : '1' })}
      ></button>
      Show archived
    </label>
    <div class="colmenu">
      <button class="btn" bind:this={menuButton} aria-expanded={menu} onclick={() => (menu = !menu)}>
        <Icon name="columns" size={15} /> Columns{cols.length ? ` (${cols.length})` : ''}
      </button>
      {#if menu}
        <div
          class="card pop"
          role="dialog"
          aria-label="Columns"
          style="top:{menuPos.top}px;right:{menuPos.right}px;max-height:{menuPos.maxHeight}px"
        >
          <input
            class="input sm mono colfind"
            placeholder="Filter columns (/regex/, !exclude)"
            aria-label="Filter columns"
            bind:this={colFindEl}
            bind:value={colFind}
            onkeydown={(e) => e.key === 'Escape' && (colFind ? (colFind = '') : (menu = false))}
          />
          {#if colFind}
            {@const n = [...fieldNames, ...metrics, ...configKeys].filter(colMatch).length}
            <span class="faint small">{n} of {fieldNames.length + metrics.length + configKeys.length} match</span>
          {/if}
          <div class="label">Properties</div>
          {#each fieldNames.filter(colMatch) as f (f)}
            <label class="opt"
              ><input type="checkbox" checked={cols.includes(`field:${f}`)} onchange={() => toggleCol(`field:${f}`)} />
              <span class="mono">{f}</span>
              {#if !definedNames.has(f)}<span class="untyped" title="Has values but no definition in fields.json"
                  >Untyped</span
                >{/if}</label
            >
          {/each}
          <button class="btn sm newprop" onclick={newProperty}><Icon name="plus" size={14} /> New property…</button>
          <p class="fieldhint">
            Click a cell in a ✎ column to edit it (Enter saves, Esc cancels, empty clears), or select runs and use <b
              >Properties</b
            >.
          </p>
          {#if colFilter.empty || metrics.some(colMatch)}<div class="label">Scalars (last value)</div>{/if}
          {#each metrics.filter(colMatch) as m (m)}
            <label class="opt"
              ><input
                type="checkbox"
                checked={cols.includes(`metric:${m}`)}
                onchange={() => toggleCol(`metric:${m}`)}
              />
              <span class="mono">{m}</span></label
            >
          {/each}
          {#if colFilter.empty || configKeys.some(colMatch)}<div class="label">Config</div>{/if}
          {#each configKeys.filter(colMatch) as k (k)}
            <label class="opt"
              ><input
                type="checkbox"
                checked={cols.includes(`config:${k}`)}
                onchange={() => toggleCol(`config:${k}`)}
              />
              <span class="mono">{k}</span></label
            >
          {/each}
        </div>
      {/if}
    </div>
  </div>

  {#if selected.length}
    <!-- floats at the bottom of the window, so ticking a box never pushes the table down -->
    <div class="selbar" role="toolbar" aria-label="Selected runs">
      <span class="selcount">{selected.length} selected</span>
      <span class="sep" aria-hidden="true"></span>
      <button
        class="btn btn-ghost icon"
        title="Star"
        aria-label="Star"
        onclick={() => annotate(selected, { starred: !selected.every((k) => app.runByKey(k)?.starred) })}
      >
        <Icon name="star" size={16} />
      </button>
      <button
        class="btn btn-ghost icon"
        title={selectedArchived ? 'Unarchive' : 'Archive'}
        aria-label={selectedArchived ? 'Unarchive' : 'Archive'}
        onclick={() => annotate(selected, { archived: !selectedArchived })}
      >
        <Icon name="archive" size={16} />
      </button>
      <button
        class="btn btn-ghost icon"
        title="Mark reviewed"
        aria-label="Mark reviewed"
        onclick={() => annotate(selected, { reviewed: !selected.every((k) => app.runByKey(k)?.reviewed) })}
      >
        <Icon name="check" size={16} />
      </button>
      <button class="btn btn-ghost icon" title="Tags" aria-label="Tags" onclick={tagSelected}
        ><Icon name="tag" size={16} /></button
      >
      <button
        class="btn btn-ghost icon"
        title="Set a property on the selected runs"
        aria-label="Properties"
        onclick={setPropertyOnSelected}><Icon name="list-bullet" size={16} /></button
      >
      <button
        class="btn btn-ghost icon"
        title="Add the selected runs to a collection"
        aria-label="Collection"
        onclick={addToCollection}><Icon name="collection" size={16} /></button
      >
      <span class="sep" aria-hidden="true"></span>
      {#each SCOPED_PAGES as p (p.page)}
        <button
          class="btn btn-ghost"
          title="Open {p.label} with only the selected runs"
          onclick={() => openSelected(p.page)}
        >
          <Icon name={p.icon} size={15} />
          {p.label}
        </button>
      {/each}
      <span class="sep" aria-hidden="true"></span>
      <button
        class="btn btn-primary"
        disabled={selected.length > MAX_COMPARE}
        title={selected.length > MAX_COMPARE
          ? `Compare up to ${MAX_COMPARE} runs at a time`
          : selected.length === 1
            ? 'Show the run details'
            : 'Show the selected runs side by side'}
        onclick={() => router.set({ cmp: selected.join(','), pair: null })}
      >
        <!-- one run opens its details; two or more open them side by side -->
        {#if selected.length === 1}<Icon name="info" size={15} /> Details{:else}<Icon name="compare" size={15} /> Compare{/if}
      </button>
      <button
        class="btn btn-ghost icon"
        title="Clear selection"
        aria-label="Clear selection"
        onclick={() => {
          app.selected.clear();
          router.set({ sel: null });
        }}><Icon name="x" size={16} /></button
      >
    </div>
  {/if}

  <div class="table" role="table" aria-rowcount={rows.length} style="--cols:{template}; --width:{width}px">
    <div class="row head" role="row">
      <span
        ><input
          type="checkbox"
          checked={allSelected}
          indeterminate={someSelected}
          onchange={toggleAll}
          aria-label="Select all"
        /></span
      >
      <span title="Starred">★</span>
      <button class="h" onclick={() => sortBy('status')}>Status{arrow('status')}</button>
      <button class="h" onclick={() => sortBy('name')}>Run{arrow('name')}</button>
      {#each cols as c (c)}
        <span class="h colh" class:right={!c.startsWith('field:')} title={c}
          >{#if c.startsWith('field:')}<span class="fieldmark">✎</span>{/if}{colLabel(c)}<button
            class="x"
            aria-label="Hide column {c}"
            onclick={() => toggleCol(c)}>×</button
          ></span
        >
      {/each}
      <span class="h">Config</span>
      <button class="h right" onclick={() => sortBy('result')}
        >Result ({resultMode}){arrow('result')}{#if metric}<span class="better"
            >{directionOf(listedProjects, metric, true, router.get('dir') || null).mixed && !router.get('dir')
              ? 'projects disagree'
              : `${bestFirstDesc(metric) ? 'higher' : 'lower'} is better`}</span
          >{/if}</button
      >
      <button class="h" onclick={() => sortBy('started')}>Started{arrow('started')}</button>
      <button class="h right" onclick={() => sortBy('duration')}>Duration{arrow('duration')}</button>
      <span class="h">Reviewed</span>
      <span class="h">Notes</span>
    </div>
    <div
      class="body"
      role="rowgroup"
      bind:clientHeight={viewport}
      onpointerenter={() => (frozen = sortedRows.map((r) => r.key))}
      onpointerleave={() => (frozen = null)}
      onscroll={(e) => (scrollTop = (e.currentTarget as HTMLElement).scrollTop)}
    >
      <div style="height:{rows.length * ROW}px; position:relative">
        {#each rows.slice(start, end) as r, i (r.key)}
          {@const value = result(r)}
          <div
            class="row"
            role="row"
            class:sel={app.selected.has(r.key)}
            class:archived={r.archived}
            style="top:{(start + i) * ROW}px"
          >
            <span
              ><input
                type="checkbox"
                checked={app.selected.has(r.key)}
                onchange={() => toggle(r.key)}
                aria-label="Select {r.name}"
              /></span
            >
            <span>
              <button
                class="star"
                class:on={r.starred}
                aria-label={r.starred ? 'Unstar' : 'Star'}
                onclick={() => annotate([r.key], { starred: !r.starred })}
              >
                <Icon name="star" size={16} filled={r.starred} />
              </button>
            </span>
            <span><Status status={r.status} /></span>
            <span class="run">
              <span class="nameline">
                <button class="name mono" onclick={() => router.set({ cmp: r.key })} title="Show details"
                  >{r.name}</button
                >
                {#if r.jobs?.length}<JobChips jobs={r.jobs} />{/if}
                {#if r.alerts?.length}
                  <button
                    class="alertbadge"
                    class:err={r.alerts.some((a) => a.severity === 'error')}
                    title={r.alerts.map((a) => a.message).join('\n')}
                    aria-label="{r.alerts.length} health alert(s)"
                    onclick={() => openAlert(r)}
                  >
                    <Icon name="alert" size={13} />{r.alerts.length}
                  </button>
                {/if}
                {#each r.collections ?? [] as c (c)}<span class="chip coll" title="Collection">{c}</span>{/each}
              </span>
              <span class="subline">
                {#if r.tags.length}<TagPills tags={r.tags} max={3} />{/if}
                <span class="path mono tail" title={r.path}><span dir="ltr">{r.path}/</span></span>
              </span>
            </span>
            {#each cols as c (c)}
              {#if c.startsWith('field:')}
                {@const f = c.slice(6)}
                {@const fd = defOf(r, f)}
                <span class="fieldcell">
                  {#if fieldEdit?.key === r.key && fieldEdit.field === f && (fd?.type === 'choice' || fd?.type === 'bool')}
                    <!-- svelte-ignore a11y_autofocus -->
                    <select
                      class="input note"
                      bind:value={fieldDraft}
                      autofocus
                      onchange={saveField}
                      onblur={() => (fieldEdit = null)}
                      onkeydown={(e) => e.key === 'Escape' && (fieldEdit = null)}
                    >
                      <option value="">—</option>
                      {#if fd.type === 'bool'}
                        <option value="true">Yes</option>
                        <option value="false">No</option>
                      {:else}
                        {#each fd.options ?? [] as o (o)}<option value={o}>{o}</option>{/each}
                      {/if}
                    </select>
                  {:else if fieldEdit?.key === r.key && fieldEdit.field === f}
                    <!-- svelte-ignore a11y_autofocus -->
                    <input
                      class="input note"
                      bind:value={fieldDraft}
                      autofocus
                      onblur={saveField}
                      onkeydown={(e) => {
                        if (e.key === 'Enter') saveField();
                        if (e.key === 'Escape') fieldEdit = null;
                      }}
                    />
                  {:else}
                    {@const v = r.fields?.[f]}
                    <button class="notebtn" class:faint={!cell(r, c)} onclick={() => startField(r, f)} title="Edit {f}"
                      >{#if Array.isArray(v) && v.length}<TagPills
                          tags={v}
                          max={3}
                        />{:else if fd?.type === 'choice' && typeof v === 'string'}<TagPills tags={[v]} />{:else}{cell(
                          r,
                          c,
                        ) || '—'}{/if}</button
                    >
                  {/if}
                </span>
              {:else}
                <span class="mono right muted cellv">{cell(r, c) || '—'}</span>
              {/if}
            {/each}
            <span
              class="config mono"
              title={Object.entries(r.config)
                .map(([k, v]) => `${k}=${fmtValue(v)}`)
                .join('\n')}
            >
              {#each varying.filter((k) => k in r.config) as k (k)}<span>{short(k)}={fmtValue(r.config[k])}</span
                >{/each}
            </span>
            <span class="result mono right">
              {#if value !== null}
                <span class="mname">{metric} · {resultMode}</span>
                <span class:bad={!Number.isFinite(value) || r.nonfinite.includes(metric)}>
                  {r.nonfinite.includes(metric) && resultMode === 'last' ? 'NaN' : fmtNum(value)}
                </span>
              {:else}<span class="faint">—</span>{/if}
            </span>
            <span class="muted" title={r.started ? fmtDateTime(r.started, r) : ''}>{fmtAgo(r.started)}</span>
            <span class="mono right muted">{fmtDuration(r.duration)}</span>
            <span
              >{#if r.reviewed}<span class="yes">✓ yes</span>{:else}<span class="faint">—</span>{/if}</span
            >
            <span class="notes">
              {#if editing === r.key}
                <!-- svelte-ignore a11y_autofocus -->
                <input
                  class="input note"
                  bind:value={noteDraft}
                  autofocus
                  onblur={() => saveNote(r)}
                  onkeydown={(e) => {
                    if (e.key === 'Enter') saveNote(r);
                    if (e.key === 'Escape') editing = null;
                  }}
                />
              {:else}
                <button
                  class="notebtn"
                  class:faint={!r.notes}
                  onclick={() => startNote(r)}
                  title={r.notes?.includes('\n') ? 'Open notes' : 'Edit note'}
                  >{notePreview(r.notes ?? '') || (r.status === 'crashed' ? 'Add a note…' : '—')}</button
                >
              {/if}
            </span>
          </div>
        {/each}
      </div>
      {#if !rows.length}
        <div class="empty-state">
          {#if app.loading}Loading…{:else if app.runs?.total === 0}No runs found in this folder yet. Log one with <code
              >nb.init(…)</code
            >
            or run <code>nuboard demo</code>.{:else}No runs match.{/if}
        </div>
      {/if}
    </div>
  </div>
</div>
{#if selected.length}<div class="selpad" aria-hidden="true"></div>{/if}

<style>
  .panel {
    overflow: hidden;
  }
  .toolbar {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 12px 14px;
    flex-wrap: wrap;
    border-bottom: 1px solid var(--border);
  }
  .muted {
    color: var(--muted);
  }
  .find {
    flex: 1 1 200px;
  }
  .toggle {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
    font-size: 13.5px;
  }
  /* display is set here because Tailwind's `table` utility (display: table) also
     matches this class, and a CSS table ignores overflow, so it never scrolled */
  .table {
    display: block;
    overflow-x: auto;
  }
  .row {
    display: grid;
    grid-template-columns: var(--cols);
    align-items: center;
    gap: 10px;
    padding: 0 14px;
    height: 56px;
    min-width: var(--width);
    border-bottom: 1px solid var(--border);
  }
  .body .row {
    position: absolute;
    left: 0;
    right: 0;
  }
  .row.sel {
    background: color-mix(in srgb, var(--accent-soft) 70%, transparent);
  }
  .row.archived {
    opacity: 0.55;
  }
  .row:not(.head):hover {
    background: var(--panel-2);
  }
  .head {
    height: 40px;
    position: sticky;
    top: 0;
    background: var(--panel);
    z-index: 1;
  }
  /* which way is better, under the Result header: its arrow is the sort order only */
  .h .better {
    display: block;
    font-size: 11px;
    font-weight: 400;
    letter-spacing: 0;
    text-transform: none;
    color: var(--faint);
  }
  .h {
    border: 0;
    background: none;
    padding: 0;
    text-align: left;
    font-size: 11.5px;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--muted);
    white-space: nowrap;
  }
  .head > span {
    color: var(--muted);
  }
  .right {
    text-align: right;
    justify-content: flex-end;
  }
  .body {
    max-height: max(360px, calc(100vh - 290px));
    overflow-y: auto;
    position: relative;
    min-width: var(--width);
  }
  .colmenu {
    position: relative;
  }
  .pop {
    position: fixed;
    z-index: 30;
    width: 300px;
    overflow-y: auto;
    padding: 10px 12px;
    box-shadow: var(--lift);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .colfind {
    flex: none;
    margin-bottom: 2px;
  }
  .small {
    font-size: 12px;
  }
  .pop .label {
    margin: 8px 0 4px;
  }
  .opt {
    display: flex;
    gap: 8px;
    align-items: center;
    font-size: 12.5px;
    padding: 3px 0;
  }
  .fieldhint {
    margin: 2px 0 6px;
    font-size: 12px;
    line-height: 1.4;
    color: var(--muted);
    max-width: 280px;
  }
  .newprop {
    height: 28px;
    margin: 4px 0;
    align-self: flex-start;
  }
  .untyped {
    font-size: 11px;
    color: var(--faint);
  }
  .colh {
    display: flex;
    align-items: center;
    gap: 4px;
    overflow: hidden;
    text-transform: none;
    letter-spacing: 0;
    font-family: var(--mono);
  }
  .colh .x {
    border: 0;
    background: none;
    color: var(--faint);
    padding: 0 2px;
    font-size: 14px;
  }
  .fieldmark {
    color: var(--accent);
  }
  .cellv {
    font-size: 12.5px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fieldcell {
    min-width: 0;
  }
  .nameline {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    overflow: hidden;
  }
  .nameline .name {
    white-space: nowrap;
    flex-shrink: 0;
  }
  .nameline .chip {
    flex-shrink: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .alertbadge {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    border: 0;
    border-radius: 6px;
    padding: 1px 6px;
    font: 600 11px var(--mono);
    color: var(--warn);
    background: var(--warn-bg);
  }
  .alertbadge.err {
    color: var(--err);
    background: var(--err-bg);
  }
  .coll {
    font-size: 11px;
    color: var(--accent);
  }
  .run {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .name {
    border: 0;
    background: none;
    padding: 0;
    text-align: left;
    font-weight: 600;
    font-size: 13.5px;
    color: var(--text);
  }
  .name:hover {
    color: var(--accent);
    text-decoration: underline;
  }
  .subline {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
  }
  .subline :global(.pills) {
    flex: none;
    max-width: 70%;
  }
  .subline :global(.tagpill) {
    flex: none;
    height: 17px;
    font-size: 11px;
    padding: 0 6px;
  }
  .path {
    min-width: 0;
    font-size: 11.5px;
    color: var(--faint);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .config {
    font-size: 12px;
    color: var(--muted);
    display: flex;
    gap: 10px;
    overflow: hidden;
    white-space: nowrap;
    align-items: center;
  }
  .result {
    display: flex;
    align-items: baseline;
    gap: 8px;
    justify-content: flex-end;
    font-size: 14px;
  }
  .mname {
    color: var(--faint);
    font-size: 11.5px;
    white-space: nowrap;
  }
  .bad {
    color: var(--err);
  }
  .star {
    border: 0;
    background: none;
    color: var(--faint);
    padding: 2px;
    display: grid;
  }
  .star.on {
    color: #e69f00;
  }
  .yes {
    color: var(--accent);
    font-size: 13px;
  }
  .notes {
    min-width: 0;
  }
  .notebtn {
    border: 0;
    background: none;
    padding: 0;
    text-align: left;
    width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 13px;
    color: var(--text);
  }
  .notebtn.faint {
    color: var(--faint);
  }
  .note {
    height: 30px;
    width: 100%;
  }
</style>
