<script lang="ts">
  import { regexFilter } from '../lib/keyfilter';
  import { pickMatches } from '../lib/runlabel';
  import ScalarStat from '../components/ScalarStat.svelte';
  import HistChart from '../components/HistChart.svelte';
  import Icon from '../components/Icon.svelte';
  import MediaCard from '../components/MediaCard.svelte';
  import MediaView from '../components/MediaView.svelte';
  import PrChart from '../components/PrChart.svelte';
  import { api, type MediaItem, type RunBrief } from '../lib/api';
  import { seriesVar } from '../lib/colors';
  import { addOverlayToReport, appendToReport, askReport } from '../lib/reports.svelte';
  import { chartToPng } from '../lib/snapshot';
  import { defaultMetric, fmtNum, fmtValue } from '../lib/format';
  import { rememberStat, statFor, type Extreme } from '../lib/stat';
  import { directionOf } from '../lib/directions.svelte';
  import {
    HIST_MIME,
    MEDIA_KINDS,
    PR_MIME,
    WAVEFORM_MIME,
    embedLine,
    extensionOf,
    kindOf,
    mediaRef,
    type MediaKind,
  } from '../lib/media';
  import { waveformKit } from '../lib/waveform';
  import { prefs, router } from '../lib/router.svelte';
  import { app } from '../lib/state.svelte';
  import { NAME } from '../lib/brand';

  const MAX_RUNS = 48;
  const runs = $derived(app.visibleRuns().slice(0, MAX_RUNS));
  const runIndex = $derived(new Map(runs.map((r, i) => [r.key, i])));
  // Runs hidden with the legend chips (All / None, click to hide, double-click or Alt-click to solo)
  let hiddenRuns = $state(new Set<string>());
  // Past CHIPS_MAX runs, as in Charts' legend: a filter (name, id, tags, notes or a setting such as
  // `lr=3e-4`) with "Only these", and the first CHIPS_SHOWN chips until "+N more" or a filter
  const CHIPS_MAX = 12;
  const CHIPS_SHOWN = 10;
  let runFind = $state('');
  let chipsOpen = $state(false);
  const settingsText = (r: RunBrief) =>
    Object.entries(r.config ?? {})
      .flatMap(([k, v]) => [`${k}=${fmtValue(v)}`, `${k.split('.').slice(-1)[0]}=${fmtValue(v)}`])
      .join('\n');
  const runMatching = $derived(runs.filter((r) => pickMatches(r, runFind, settingsText(r))));
  const chipRuns = $derived(
    runs.length <= CHIPS_MAX ? runs : runFind.trim() || chipsOpen ? runMatching : runs.slice(0, CHIPS_SHOWN),
  );
  const shownRuns = $derived(runs.filter((r) => !hiddenRuns.has(r.key)));
  function toggleRun(key: string) {
    const next = new Set(hiddenRuns);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    hiddenRuns = next;
  }
  function soloRun(key: string) {
    const alone = !hiddenRuns.has(key) && runs.every((r) => r.key === key || hiddenRuns.has(r.key));
    hiddenRuns = alone ? new Set() : new Set(runs.filter((r) => r.key !== key).map((r) => r.key));
  }
  let items = $state<Record<string, MediaItem[]>>({});
  let loaded = $state(false);

  $effect(() => {
    const keys = runs.map((r) => r.key);
    // media cells of tables (kind "cell") are shown inside their table, not as keys
    const own = (list: MediaItem[]) => list.filter((it) => it.kind !== 'cell');
    Promise.all(keys.map((k) => api.media(k).then((res) => [k, own(res.items)] as const))).then((pairs) => {
      items = Object.fromEntries(pairs);
      loaded = true;
    });
  });

  // -- what to show ---------------------------------------------------------------
  const LABELS: Record<MediaKind, string> = {
    image: 'Images',
    audio: 'Audio',
    video: 'Video',
    figure: 'Figures',
    table: 'Tables',
    points: 'Point clouds',
    html: 'HTML',
    text: 'Text',
  };
  const kindCounts = $derived.by(() => {
    const keys: Record<MediaKind, Set<string>> = {
      image: new Set(),
      audio: new Set(),
      video: new Set(),
      figure: new Set(),
      table: new Set(),
      points: new Set(),
      html: new Set(),
      text: new Set(),
    };
    for (const list of Object.values(items)) for (const it of list) keys[kindOf(it)].add(it.key);
    return keys;
  });
  const available = $derived(MEDIA_KINDS.filter((k) => kindCounts[k].size));
  const kinds = $derived.by(() => {
    const picked = router.list('mkinds').filter((k): k is MediaKind => MEDIA_KINDS.includes(k as MediaKind));
    return picked.length ? picked : available;
  });
  function toggleKind(k: MediaKind) {
    const next = kinds.includes(k) ? kinds.filter((x) => x !== k) : [...kinds, k];
    router.set({ mkinds: next.length === available.length || !next.length ? null : next.join(',') });
  }
  function onlyKind(k: MediaKind) {
    router.set({ mkinds: kinds.length === 1 && kinds[0] === k ? null : k });
  }
  const find = $derived(router.get('mfind'));
  const findFilter = $derived(regexFilter(find));

  // Keys of the chosen kinds before the filter, for the "N of M" count
  const keyTotal = $derived.by(() => {
    const keys = new Set<string>();
    for (const r of shownRuns) for (const it of items[r.key] ?? []) if (kinds.includes(kindOf(it))) keys.add(it.key);
    return keys.size;
  });

  // key -> run key -> items sorted by step
  const byKey = $derived.by(() => {
    const map = new Map<string, { kind: MediaKind; runs: Map<string, MediaItem[]> }>();
    for (const r of shownRuns) {
      for (const it of items[r.key] ?? []) {
        const kind = kindOf(it);
        if (!kinds.includes(kind)) continue;
        if (!findFilter.test(it.key)) continue;
        if (!map.has(it.key)) map.set(it.key, { kind, runs: new Map() });
        const per = map.get(it.key)!.runs;
        if (!per.has(r.key)) per.set(r.key, []);
        per.get(r.key)!.push(it);
      }
    }
    for (const v of map.values()) for (const list of v.runs.values()) list.sort((a, b) => a.step - b.step);
    return new Map([...map.entries()].sort(([a], [b]) => a.localeCompare(b)));
  });

  // Sections: one per key (cards are runs), one per run (cards are keys), or one per text a regex
  // takes from each key (cards are the keys that give the same text, one row per run)
  const by = $derived.by(() => {
    const v = router.get('mby', 'key');
    return v === 'run' || v === 'regex' ? v : 'key';
  });
  const rx = $derived(router.get('mrx'));
  const rxRe = $derived.by(() => {
    try {
      return rx ? new RegExp(rx, 'i') : null;
    } catch {
      return null;
    }
  });
  interface Card {
    id: string;
    run: RunBrief;
    items: MediaItem[];
    title: string;
    tip?: string;
  }
  interface Section {
    id: string;
    title: string;
    sub: string;
    kind: MediaKind | null;
    cards: Card[];
    /** By regex: the cards in one row per run */
    rows?: { run: RunBrief; cards: Card[] }[];
  }
  const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  /** What the regex takes from a key: its first group if it has one, else the whole match. */
  function labelOf(key: string): string | null {
    const m = rxRe?.exec(key);
    return m ? (m[1] ?? m[0]) : null;
  }
  /** Each key without the path parts that every key of its section shares, such as "Input". */
  function shortNames(keys: string[]): Map<string, string> {
    const parts = keys.map((k) => k.split('/'));
    const shared = (at: (p: string[], i: number) => string | undefined) => {
      let n = 0;
      while (parts.every((p) => n < p.length - 1 && at(p, n) === at(parts[0], n))) n++;
      return n;
    };
    const head = keys.length > 1 ? shared((p, i) => p[i]) : 0;
    const tail = keys.length > 1 ? shared((p, i) => p[p.length - 1 - i]) : 0;
    return new Map(
      keys.map((k, i) => {
        const p = parts[i];
        const mid = p.slice(head, Math.max(head, p.length - tail)).join('/');
        return [k, mid || k];
      }),
    );
  }
  const regexSections = $derived.by((): Section[] => {
    if (by !== 'regex' || !rxRe) return [];
    const groups = new Map<string, string[]>();
    const unmatched: string[] = [];
    for (const key of byKey.keys()) {
      const label = labelOf(key);
      if (label === null || label === '') unmatched.push(key);
      else groups.set(label, [...(groups.get(label) ?? []), key]);
    }
    const out = [...groups.entries()].sort(([a], [b]) => natural(a, b));
    if (unmatched.length) out.push(['', unmatched]);
    return out.map(([label, keys]) => {
      const names = shortNames(keys);
      const rows = shownRuns
        .map((r) => ({
          run: r,
          cards: keys
            .filter((k) => byKey.get(k)!.runs.has(r.key))
            .map((k) => ({
              id: `${r.key}\u0000${k}`,
              run: r,
              items: byKey.get(k)!.runs.get(r.key)!,
              title: label ? names.get(k)! : k,
              tip: k,
            })),
        }))
        .filter((row) => row.cards.length);
      const kinds = new Set(keys.map((k) => byKey.get(k)!.kind));
      return {
        id: `rx:${label}`,
        title: label || 'Unmatched',
        kind: kinds.size === 1 ? [...kinds][0] : null,
        sub: `${keys.length} key${keys.length === 1 ? '' : 's'} · ${rows.length} run${rows.length === 1 ? '' : 's'}`,
        cards: rows.flatMap((row) => row.cards),
        rows,
      };
    });
  });
  // -- pins: cards (a run and a key) kept together above the sections, whatever the filter and
  // the arrangement. In the URL as JSON, since keys may hold commas.
  const pins = $derived.by((): [string, string][] => {
    try {
      const v = JSON.parse(router.get('mpin') || '[]');
      return Array.isArray(v) ? v.filter((p) => Array.isArray(p) && p.length === 2) : [];
    } catch {
      return [];
    }
  });
  const pinId = (runKey: string, key: string) => JSON.stringify([runKey, key]);
  const pinSet = $derived(new Set(pins.map(([r, k]) => pinId(r, k))));
  function togglePin(runKey: string, key: string) {
    const next = pinSet.has(pinId(runKey, key))
      ? pins.filter(([r, k]) => !(r === runKey && k === key))
      : [...pins, [runKey, key]];
    router.set({ mpin: next.length ? JSON.stringify(next) : null });
  }
  /** Pin a card: by key and by regex, a card is one key; by run, too (its title is the key) */
  const cardKey = (s: Section, c: Card) => (by === 'run' ? c.id : by === 'key' ? s.id : c.tip!);
  const pinned = $derived.by((): Section | null => {
    const runOf = new Map(shownRuns.map((r) => [r.key, r]));
    const live = pins.filter(([r]) => runOf.has(r));
    if (!live.length) return null;
    const names = shortNames([...new Set(live.map(([, k]) => k))]);
    const manyRuns = new Set(live.map(([r]) => r)).size > 1;
    const cards = live.map(([r, k]) => {
      const run = runOf.get(r)!;
      const short = live.length > 1 ? names.get(k)! : k;
      return {
        id: pinId(r, k),
        run,
        items: (items[r] ?? []).filter((it) => it.key === k).sort((a, b) => a.step - b.step),
        title: manyRuns ? `${run.name} · ${short}` : short,
        tip: k,
      };
    });
    return { id: 'pinned', title: 'Pinned', sub: '', kind: null, cards };
  });

  const sections = $derived.by((): Section[] => {
    if (by === 'regex') return regexSections;
    if (by === 'key')
      return [...byKey.entries()].map(([key, v]) => ({
        id: key,
        title: key,
        kind: v.kind,
        sub: `${v.runs.size} of ${shownRuns.length} runs`,
        cards: shownRuns.map((r) => ({ id: r.key, run: r, items: v.runs.get(r.key) ?? [], title: r.name })),
      }));
    return shownRuns
      .map((r) => {
        const cards = [...byKey.entries()]
          .filter(([, v]) => v.runs.has(r.key))
          .map(([key, v]) => ({ id: key, run: r, items: v.runs.get(r.key)!, title: key }));
        return { id: r.key, title: r.name, kind: null, sub: `${cards.length} keys`, cards };
      })
      .filter((s) => s.cards.length);
  });
  // Runs that logged nothing under a key are hidden unless asked for
  const showEmpty = $derived(router.get('mempty') === '1');

  // -- which step -------------------------------------------------------------------
  const mode = $derived(router.get('mmode', 'latest') as 'latest' | 'step' | 'best' | 'picked');
  // `mat`: the step of each run (`key@step,...`), as the Shortlist's Picks open it; mode `picked`
  // shows each run at its own step
  const pickedAt = $derived(
    new Map(
      router
        .list('mat')
        .map((id) => [id.slice(0, id.lastIndexOf('@')), Number(id.slice(id.lastIndexOf('@') + 1))] as const)
        .filter(([k, n]) => k && Number.isFinite(n)),
    ),
  );
  // runs given more than one picked step: one card each, at the last one listed (the newest pick)
  const pickedTwice = $derived.by(() => {
    const seen = new Map<string, number>();
    for (const id of router.list('mat')) {
      const k = id.slice(0, id.lastIndexOf('@'));
      seen.set(k, (seen.get(k) ?? 0) + 1);
    }
    return [...seen.values()].filter((n) => n > 1).length;
  });
  const allSteps = $derived(
    [...new Set([...byKey.values()].flatMap((v) => [...v.runs.values()].flatMap((l) => l.map((i) => i.step))))].sort(
      (a, b) => a - b,
    ),
  );
  const pickedStep = $derived.by(() => {
    const want = Number(router.get('mstep', ''));
    if (!allSteps.length) return 0;
    if (!router.get('mstep') || !Number.isFinite(want)) return allSteps[allSteps.length - 1];
    return allSteps.reduce((b, s) => (Math.abs(s - want) < Math.abs(b - want) ? s : b), allSteps[0]);
  });
  const metricNames = $derived([...new Set(runs.flatMap((r) => Object.keys(r.summary)))].sort());
  const bestMetric = $derived(
    metricNames.includes(router.get('mmetric')) ? router.get('mmetric') : defaultMetric(metricNames),
  );
  // the step where the scalar is at its min or max (`mdir`, as in older links; see lib/stat.ts)
  const bestDir = $derived(
    statFor(
      'media',
      bestMetric,
      router.get('mdir'),
      false,
      directionOf([...new Set(runs.map((r) => r.project))], bestMetric).direction ?? undefined,
    ) as Extreme,
  );
  function setBestDir(v: Extreme) {
    rememberStat('media', bestMetric, v);
    router.set({ mdir: v });
  }
  let best = $state<Record<string, { step: number; value: number }>>({});
  let bestAsked = 0;
  $effect(() => {
    if (mode !== 'best' || !bestMetric || !runs.length) return;
    // only the newest answer counts: one for an older choice (Min before Max, another
    // scalar, a live refresh) can arrive after it and would show the other end
    const asked = ++bestAsked;
    api
      .best(
        runs.map((r) => r.key),
        bestMetric,
        bestDir,
      )
      .then((res) => {
        if (asked === bestAsked) best = res.best;
      })
      .catch(() => {
        if (asked === bestAsked) best = {};
      });
  });
  // The item a card shows for the page-wide step (its own slider aside), as MediaCard picks it
  function shownItem(list: MediaItem[], target: number | null, nearest: boolean): MediaItem | null {
    if (!list.length) return null;
    if (target === null) return list[list.length - 1];
    if (nearest) return list.reduce((a, b) => (Math.abs(b.step - target) < Math.abs(a.step - target) ? b : a));
    let found = list[0];
    for (const it of list) if (it.step <= target) found = it;
    return found;
  }
  // PR curves or distributions of every run under one key, overlaid on one chart above the cards
  function prOverlay(cards: { run: RunBrief; items: MediaItem[] }[]) {
    return cards.flatMap((c) => {
      const it = shownItem(c.items, targetFor(c.run.key), mode === 'best' || mode === 'picked');
      return it && it.index !== undefined
        ? [
            {
              name: `${c.run.name} · step ${it.step.toLocaleString()}`,
              color: seriesVar(runIndex.get(c.run.key) ?? 0),
              url: api.mediaUrl(c.run.key, it.index),
              ref: mediaRef(c.run.id, it.key, it.step),
            },
          ]
        : [];
    });
  }

  function targetFor(runKey: string): number | null {
    if (mode === 'step') return pickedStep;
    if (mode === 'best') return best[runKey]?.step ?? null;
    if (mode === 'picked') return pickedAt.get(runKey) ?? null;
    return null;
  }

  // -- grid ---------------------------------------------------------------------------
  const cols = $derived(Number(router.get('mcols', String(prefs.get('mcols', 0)))) || 0); // 0: fit to width
  const rows = $derived(Number(router.get('mrows', String(prefs.get('mrows', 2)))) || 0); // 0: all
  function setGrid(k: 'mcols' | 'mrows', v: string) {
    prefs.set(k, Number(v));
    router.set({ [k]: v });
  }
  let width = $state(1200);
  function minWidth(s: Section): number {
    const k = s.kind ?? (s.cards.some((c) => c.items.some((i) => kindOf(i) === 'audio')) ? 'audio' : 'image');
    return k === 'table' ? 860 : k === 'audio' && player === 'wave' ? 520 : k === 'image' ? 200 : 380;
  }
  function colsFor(s: Section): number {
    // By regex, a row holds one run's keys of the group, so a row is one comparison
    if (!cols && s.rows) return Math.min(6, Math.max(1, ...s.rows.map((r) => r.cards.length)));
    return cols || Math.max(1, Math.floor((width + 14) / (minWidth(s) + 14)));
  }
  let pages = $state<Record<string, number>>({});
  let folded = $state<Record<string, boolean>>({});
  function isOpen(s: Section, i: number): boolean {
    return folded[s.id] === undefined ? sections.length <= 6 || i < 3 : !folded[s.id];
  }
  function setAll(open: boolean) {
    folded = Object.fromEntries(sections.map((s) => [s.id, !open]));
  }

  // -- audio player options -------------------------------------------------------------
  const player = $derived(router.get('player', prefs.get('player', 'wave')));
  function setPlayer(p: string) {
    prefs.set('player', p);
    router.set({ player: p === 'wave' ? null : p });
  }
  const AUDIO_DEFAULTS = { cmap: 'theme', fscale: 'linear', fft: '1024', spec: '1', amp: '1', fax: '1' };
  type AudioOpt = keyof typeof AUDIO_DEFAULTS;
  const opt = (k: AudioOpt) => router.get(k, prefs.get(k, AUDIO_DEFAULTS[k]));
  function setOpt(k: AudioOpt, v: string) {
    prefs.set(k, v);
    router.set({ [k]: v === AUDIO_DEFAULTS[k] ? null : v });
  }
  const audioOptions = $derived({
    colormap: opt('cmap'),
    scale: opt('fscale'),
    fftSize: Number(opt('fft')) || 1024,
    spectrogram: opt('spec') !== '0',
    axis: opt('amp') !== '0',
    freqAxis: opt('fax') !== '0',
  });
  const showsAudio = $derived(kinds.includes('audio') && kindCounts.audio.size > 0);

  // -- saving to a report and the large view ---------------------------------------------
  async function save(run: RunBrief, it: MediaItem) {
    const res = await askReport(
      run.project,
      `${it.key} · ${run.name} · step ${it.step}`,
      `${it.key} at step ${it.step} of ${run.name}`,
    );
    if (res) await appendToReport(run.project, res.name, embedLine(run.id, it.key, it.step, res.caption));
  }
  let zoom = $state<{ run: RunBrief; item: MediaItem } | null>(null);
  // Save the "All runs on one chart" overlay that holds `button`, with its legend, as a PNG
  async function overlayPng(button: HTMLElement, key: string) {
    const root = button.closest('.prall') ?? button.closest('.big')?.querySelector('.bigbody');
    return root ? await chartToPng(root, `${key} · all runs`) : null;
  }
  async function downloadOverlay(e: MouseEvent, key: string) {
    const png = await overlayPng(e.currentTarget as HTMLElement, key);
    if (!png) return;
    const a = document.createElement('a');
    a.href = png;
    a.download = `${key.replaceAll('/', '_')}-all-runs.png`;
    a.click();
  }
  async function reportOverlay(e: MouseEvent, key: string, curves: { ref: string }[]) {
    const project = router.get('project') ?? runs[0]?.project;
    const png = await overlayPng(e.currentTarget as HTMLElement, key);
    if (!png || !project) return;
    zoomAll = null;
    await addOverlayToReport(
      project,
      png,
      `${key}, all runs`,
      curves.map((c) => c.ref),
    );
  }
  // The "All runs on one chart" overlay of one key, opened large
  let zoomAll = $state<{ title: string; kind: 'pr' | 'hist'; curves: ReturnType<typeof prOverlay> } | null>(null);

  // Several items picked with the card checkboxes, added to one report in the order picked.
  let selecting = $state(false);
  let picked = $state<{ id: string; run: RunBrief; item: MediaItem }[]>([]);
  const pickId = (run: RunBrief, it: MediaItem) => `${run.key}\u0000${it.key}\u0000${it.step}`;
  const pickedIds = $derived(new Set(picked.map((p) => p.id)));
  function pick(run: RunBrief, it: MediaItem, on: boolean) {
    const id = pickId(run, it);
    picked = on ? [...picked.filter((p) => p.id !== id), { id, run, item: it }] : picked.filter((p) => p.id !== id);
  }
  // "All runs on one chart" overlays picked too, each drawn as a PNG when ticked
  let pickedOv = $state<{ key: string; refs: string[]; png: string }[]>([]);
  const pickedOvKeys = $derived(new Set(pickedOv.map((o) => o.key)));
  const nPicked = $derived(picked.length + pickedOv.length);
  const ovEl = (key: string) => document.querySelector<HTMLElement>(`.prall[data-ov="${CSS.escape(key)}"]`);
  async function pickOverlay(key: string, refs: string[], on: boolean) {
    if (!on) return void (pickedOv = pickedOv.filter((o) => o.key !== key));
    const el = ovEl(key);
    const png = el ? await chartToPng(el, `${key} · all runs`) : null;
    if (png && !pickedOvKeys.has(key)) pickedOv = [...pickedOv, { key, refs, png }];
  }
  function clearPicked() {
    picked = [];
    pickedOv = [];
  }
  function stopSelecting() {
    zipAbort?.abort();
    selecting = false;
    clearPicked();
  }
  // the overlays on screen: open sections by key whose runs all logged PR curves or distributions
  const shownOverlays = $derived(
    by !== 'key'
      ? []
      : sections.flatMap((s, si) => {
          const cards = showEmpty ? s.cards : s.cards.filter((c) => c.items.length);
          const mime = cards[0]?.items[0]?.mime;
          return isOpen(s, si) && cards.length > 1 && (mime === PR_MIME || mime === HIST_MIME)
            ? [{ key: s.title, refs: prOverlay(cards).map((c) => c.ref) }]
            : [];
        }),
  );
  // Select all shown: the item each card of the filtered sections shows (all pages, folded sections too)
  const shownPicks = $derived(
    [...(pinned ? [pinned] : []), ...sections].flatMap((s) =>
      s.cards.flatMap((c) => {
        const it = shownItem(c.items, targetFor(c.run.key), mode === 'best' || mode === 'picked');
        return it && it.index !== undefined ? [{ id: pickId(c.run, it), run: c.run, item: it }] : [];
      }),
    ),
  );
  const shownCount = $derived(shownPicks.length + shownOverlays.length);
  const allShownPicked = $derived(
    shownPicks.every((p) => pickedIds.has(p.id)) && shownOverlays.every((o) => pickedOvKeys.has(o.key)),
  );
  async function selectShown() {
    const seen = new Set(picked.map((p) => p.id));
    picked = [...picked, ...shownPicks.filter((p) => !seen.has(p.id) && seen.add(p.id))];
    for (const o of shownOverlays) if (!pickedOvKeys.has(o.key)) await pickOverlay(o.key, o.refs, true);
  }

  // Download the picked items as one .zip, built in the browser. It stops past ZIP_MAX bytes, which
  // keeps the page's memory in check (the zip is held in memory until it is saved).
  const ZIP_MAX = 1024 ** 3;
  let zipping = $state<{ done: number; total: number; bytes: number } | null>(null);
  let zipError = $state('');
  let zipAbort: AbortController | null = null;
  const mb = (n: number) => `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`;
  async function downloadPicked() {
    const list = picked.filter((p) => p.item.index !== undefined);
    const overlays = [...pickedOv];
    const total = list.length + overlays.length;
    if (!total || zipping) return;
    zipError = '';
    const abort = (zipAbort = new AbortController());
    zipping = { done: 0, total, bytes: 0 };
    const files: [string, Uint8Array][] = new Array(list.length);
    const names = new Set<string>();
    const nameOf = (p: (typeof list)[number]) => {
      const wave = p.item.mime === WAVEFORM_MIME;
      const base = `${p.run.name}-${p.item.key.replaceAll('/', '_')}-${p.item.step}`;
      const ext = wave ? '.wav' : extensionOf(p.item.mime);
      let name = base + ext;
      // runs with the same name: add the end of the run id
      if (names.has(name)) name = `${base}-${p.run.id.slice(-8)}${ext}`;
      for (let i = 2; names.has(name); i++) name = `${base}-${i}${ext}`;
      names.add(name);
      return name;
    };
    const named = list.map((p) => ({ p, name: nameOf(p) }));
    let next = 0;
    let bytes = 0;
    let tooBig = false;
    const worker = async () => {
      while (next < named.length && !abort.signal.aborted) {
        const i = next++;
        const { p, name } = named[i];
        const r = await fetch(api.mediaUrl(p.run.key, p.item.index!), { signal: abort.signal });
        if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
        let data = new Uint8Array(await r.arrayBuffer());
        if (p.item.mime === WAVEFORM_MIME && p.item.audio_bytes) data = data.slice(0, p.item.audio_bytes);
        bytes += data.length;
        if (bytes > ZIP_MAX) {
          tooBig = true;
          abort.abort();
          return;
        }
        files[i] = [name, data];
        zipping = { done: zipping!.done + 1, total, bytes };
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(4, named.length) }, worker));
      if (tooBig) zipError = `The files pass ${mb(ZIP_MAX)}: select fewer and download them in parts.`;
      if (abort.signal.aborted) return;
      for (const o of overlays) {
        const data = new Uint8Array(await (await fetch(o.png)).arrayBuffer());
        let name = `${o.key.replaceAll('/', '_')}-all-runs.png`;
        for (let i = 2; names.has(name); i++) name = `${o.key.replaceAll('/', '_')}-all-runs-${i}.png`;
        names.add(name);
        files.push([name, data]);
        bytes += data.length;
        zipping = { done: zipping!.done + 1, total, bytes };
      }
      const zip = waveformKit().zipStored(files);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }));
      a.download = `${list[0]?.run.project ?? router.get('project') ?? NAME}-media-${total}.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch (e) {
      if (tooBig) zipError = `The files pass ${mb(ZIP_MAX)}: select fewer and download them in parts.`;
      else if (!abort.signal.aborted) zipError = `Could not download: ${e instanceof Error ? e.message : e}`;
      abort.abort();
    } finally {
      zipping = null;
      zipAbort = null;
    }
  }
  async function savePicked() {
    if (!nPicked) return;
    const project = picked[0]?.run.project ?? router.get('project') ?? runs[0]?.project;
    if (!project) return;
    const n = nPicked;
    const res = await askReport(project, null, `Add ${n} item${n === 1 ? '' : 's'}, each with its own caption.`);
    if (!res) return;
    const lines = picked.map((p) =>
      embedLine(p.run.id, p.item.key, p.item.step, `${p.item.key} at step ${p.item.step} of ${p.run.name}`),
    );
    // an overlay goes in live, with a PNG copy for exports (as its own Add to a report button does)
    for (const o of pickedOv) {
      const shot = await api.saveSnapshot(project, res.name, o.png);
      if (shot.path) lines.push(`![${o.key}, all runs](${shot.path} "overlay:${o.refs.join(' ')}")`);
    }
    await appendToReport(project, res.name, lines.join('\n\n'));
    stopSelecting();
  }
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && ((zoom = null), (zoomAll = null))} />

{#if !runs.length}
  <div class="card empty">No runs selected. Pick runs on the Runs page and press “Media”.</div>
{:else if loaded && !available.length}
  <div class="card empty">
    These runs logged no images, audio, figures, HTML or text. Use <code>run.add_image</code>,
    <code>add_audio</code>, <code>add_figure</code>, <code>add_html</code>
    or <code>add_text</code>.
  </div>
{:else}
  <div class="card bar">
    {#if runs.length > 1}
      <div class="row legend">
        <div class="seg" role="group" aria-label="Show runs">
          <button aria-pressed={hiddenRuns.size === 0} title="Show every run" onclick={() => (hiddenRuns = new Set())}
            >All</button
          >
          <button
            aria-pressed={runs.every((r) => hiddenRuns.has(r.key))}
            title="Hide every run, then click chips to add them back"
            onclick={() => (hiddenRuns = new Set(runs.map((r) => r.key)))}>None</button
          >
        </div>
        {#if runs.length > CHIPS_MAX}
          <input
            class="input sm mono runfind"
            placeholder="Filter runs, e.g. lr=3e-4"
            aria-label="Filter runs"
            bind:value={runFind}
            onkeydown={(e) => e.key === 'Escape' && (runFind = '')}
          />
          {#if runFind.trim()}
            <span class="faint small chipcount">{runMatching.length} of {runs.length}</span>
            <button
              class="btn btn-ghost sm"
              disabled={!runMatching.length}
              title="Show only the runs that match, hide the rest"
              onclick={() => (hiddenRuns = new Set(runs.filter((r) => !runMatching.includes(r)).map((r) => r.key)))}
              >Only these</button
            >
          {/if}
        {/if}
        {#each chipRuns as r (r.key)}
          {@const i = runIndex.get(r.key) ?? 0}
          <button
            class="chip run-chip"
            class:off={hiddenRuns.has(r.key)}
            title="{r.name}&#10;&#10;Click to hide · double-click or Alt-click to solo"
            onclick={(e) => (e.altKey || e.metaKey || e.ctrlKey ? soloRun(r.key) : toggleRun(r.key))}
            ondblclick={() => soloRun(r.key)}
            ><i class="dot" style="background:{seriesVar(i)}"></i><span class="mono rn">{r.name}</span></button
          >
        {/each}
        {#if runs.length > CHIPS_MAX && !runFind.trim()}
          <button class="btn btn-ghost sm chipmore" onclick={() => (chipsOpen = !chipsOpen)}
            >{chipsOpen ? 'Show fewer' : `+${runs.length - CHIPS_SHOWN} more`}</button
          >
        {/if}
      </div>
    {/if}
    <div class="row">
      <div class="kinds" role="group" aria-label="Kinds of media">
        {#each available as k (k)}
          <button
            class="chip kind"
            aria-pressed={kinds.includes(k)}
            title="Click to show or hide · double-click to show only {LABELS[k].toLowerCase()}"
            onclick={() => toggleKind(k)}
            ondblclick={() => onlyKind(k)}>{LABELS[k]} <span class="n">{kindCounts[k].size}</span></button
          >
        {/each}
      </div>
      <input
        class="input sm find mono"
        placeholder="Filter keys (regex, !exclude)"
        aria-label="Filter keys"
        value={find}
        oninput={(e) => router.set({ mfind: e.currentTarget.value })}
      />
      {#if find}<span class="faint small">{byKey.size} of {keyTotal}</span>{/if}
      <div class="seg" role="group" aria-label="Arrange by">
        <button aria-pressed={by === 'key'} onclick={() => router.set({ mby: null })}>By key</button>
        <button aria-pressed={by === 'run'} onclick={() => router.set({ mby: 'run' })}>By run</button>
        <button
          aria-pressed={by === 'regex'}
          title="Group the keys by the text a regex finds in each one"
          onclick={() => router.set({ mby: 'regex' })}>By regex</button
        >
      </div>
      {#if by === 'regex'}
        <input
          class="input sm find mono"
          placeholder="Group by (regex)"
          aria-label="Group by regex"
          aria-invalid={!!rx && !rxRe}
          title="Keys whose match is the same go in one section, side by side. With a group in parentheses, only the group counts."
          value={rx}
          oninput={(e) => router.set({ mrx: e.currentTarget.value })}
        />
      {/if}
    </div>

    <div class="row">
      <span class="label">Step</span>
      <div class="seg" role="group" aria-label="Step to show">
        <button aria-pressed={mode === 'latest'} onclick={() => router.set({ mmode: null })}>Latest</button>
        <button aria-pressed={mode === 'step'} onclick={() => router.set({ mmode: 'step' })}>Pick step</button>
        <button aria-pressed={mode === 'best'} onclick={() => router.set({ mmode: 'best' })}>At scalar min/max</button>
        {#if pickedAt.size}<button aria-pressed={mode === 'picked'} onclick={() => router.set({ mmode: 'picked' })}
            >At picked steps</button
          >{/if}
      </div>
      {#if mode === 'step' && allSteps.length}
        <label class="slider">
          <input
            type="range"
            min="0"
            max={allSteps.length - 1}
            value={allSteps.indexOf(pickedStep)}
            aria-label="Step"
            oninput={(e) => router.set({ mstep: allSteps[Number(e.currentTarget.value)] })}
          />
          <span class="mono">Step {pickedStep.toLocaleString()}</span>
        </label>
      {:else if mode === 'best'}
        <ScalarStat
          metrics={metricNames}
          metric={bestMetric}
          stat={bestDir}
          allowLast={false}
          size="sm"
          onmetric={(m) => router.set({ mmetric: m, mdir: null })}
          onstat={(s) => setBestDir(s as Extreme)}
        />
        <span class="faint small">each run shows the item logged closest to the step of its {bestDir}</span>
      {:else if mode === 'picked'}
        <span class="faint small"
          >each run shows the item logged closest to its picked step{#if pickedTwice}; {pickedTwice} run{pickedTwice ===
            1
              ? ' has'
              : 's have'} more than one pick, and show{pickedTwice === 1 ? 's' : ''} the newest{/if}</span
        >
      {/if}
      <span class="spacer"></span>
      <span class="label">Grid</span>
      <label class="opt"
        ><span class="faint">Columns</span>
        <select
          class="input sm"
          aria-label="Columns"
          value={String(cols)}
          onchange={(e) => setGrid('mcols', e.currentTarget.value)}
        >
          <option value="0">Fit</option>
          {#each [1, 2, 3, 4, 5, 6, 8] as n (n)}<option value={String(n)}>{n}</option>{/each}
        </select></label
      >
      <label class="opt"
        ><span class="faint">Rows</span>
        <select
          class="input sm"
          aria-label="Rows per page"
          value={String(rows)}
          onchange={(e) => setGrid('mrows', e.currentTarget.value)}
        >
          {#each [1, 2, 3, 4, 6] as n (n)}<option value={String(n)}>{n}</option>{/each}
          <option value="0">All</option>
        </select></label
      >
    </div>

    {#if showsAudio}
      <div class="row">
        <span class="label">Audio</span>
        <div class="seg">
          <button aria-pressed={player === 'wave'} onclick={() => setPlayer('wave')}>Waveform</button>
          <button aria-pressed={player === 'simple'} onclick={() => setPlayer('simple')}>Simple</button>
        </div>
        {#if player === 'wave'}
          <label class="opt"
            ><span class="faint">Colors</span>
            <select
              class="input sm"
              aria-label="Spectrogram colors"
              value={audioOptions.colormap}
              onchange={(e) => setOpt('cmap', e.currentTarget.value)}
            >
              <option value="theme">Theme</option>
              <option value="viridis">Viridis</option>
              <option value="magma">Magma</option>
              <option value="gray">Gray</option>
            </select></label
          >
          <label class="opt"
            ><span class="faint">Frequency</span>
            <select
              class="input sm"
              aria-label="Frequency scale"
              value={audioOptions.scale}
              onchange={(e) => setOpt('fscale', e.currentTarget.value)}
            >
              <option value="linear">Linear</option>
              <option value="logarithmic">Log</option>
              <option value="mel">Mel</option>
            </select></label
          >
          <label class="opt"
            ><span class="faint">Window</span>
            <select
              class="input sm mono"
              aria-label="FFT window"
              value={String(audioOptions.fftSize)}
              onchange={(e) => setOpt('fft', e.currentTarget.value)}
            >
              {#each [256, 512, 1024, 2048, 4096] as n (n)}<option value={String(n)}>{n}</option>{/each}
            </select></label
          >
          <label class="opt"
            ><button
              class="switch"
              role="switch"
              aria-checked={audioOptions.spectrogram}
              aria-label="Spectrogram"
              onclick={() => setOpt('spec', audioOptions.spectrogram ? '0' : '1')}
            ></button>
            <span class="faint">Spectrogram</span></label
          >
          {#if audioOptions.spectrogram}
            <label class="opt"
              ><button
                class="switch"
                role="switch"
                aria-checked={audioOptions.freqAxis}
                aria-label="Frequency axis"
                onclick={() => setOpt('fax', audioOptions.freqAxis ? '0' : '1')}
              ></button>
              <span class="faint">Frequency axis</span></label
            >
          {/if}
          <label class="opt"
            ><button
              class="switch"
              role="switch"
              aria-checked={audioOptions.axis}
              aria-label="Amplitude axis"
              onclick={() => setOpt('amp', audioOptions.axis ? '0' : '1')}
            ></button>
            <span class="faint">Amplitude axis</span></label
          >
          <span class="faint small"
            >Players follow each other's zoom and selection · space plays · ctrl + wheel zooms</span
          >
        {/if}
      </div>
    {/if}
  </div>

  <div class="sections-head">
    <span class="faint"
      >{sections.length}
      {by === 'key' ? 'key' : by === 'run' ? 'run' : 'group'}{sections.length === 1 ? '' : 's'}{runs.length === MAX_RUNS
        ? ` · first ${MAX_RUNS} runs`
        : ''}</span
    >
    <label class="opt"
      ><button
        class="switch"
        role="switch"
        aria-checked={showEmpty}
        aria-label="Show runs without this key"
        onclick={() => router.set({ mempty: showEmpty ? null : '1' })}
      ></button>
      <span class="faint">Show runs without the key</span></label
    >
    <span class="spacer"></span>
    <button
      class="btn btn-ghost sm toggle"
      aria-pressed={selecting}
      onclick={() => (selecting ? stopSelecting() : (selecting = true))}
      title="Tick items to add them to a report or download them"><Icon name="check" size={14} /> Select items</button
    >
    <button class="btn btn-ghost sm" onclick={() => setAll(true)}>Expand all</button>
    <button class="btn btn-ghost sm" onclick={() => setAll(false)}>Collapse all</button>
  </div>

  {#if find && !byKey.size}<p class="faint">No key matches “{find}”.</p>{/if}
  {#if by === 'regex' && !rx}
    <p class="faint">
      Type a regex next to <b>By regex</b>. Keys in which it finds the same text go in one section, side by side, with
      one row per run. For example, <code>[^/]+$</code> groups the keys by what follows their last “/”.
    </p>
  {:else if by === 'regex' && !rxRe}
    <p class="faint">“{rx}” is not a valid regex.</p>
  {/if}
  <div class="sections" bind:clientWidth={width}>
    {#if pinned}
      {@const n = cols || Math.min(pinned.cards.length, colsFor(pinned))}
      <section class="card section pinned" aria-label="Pinned">
        <header>
          <span class="ptitle"><Icon name="pin" size={15} /> <span class="stitle">Pinned</span></span>
          <span class="faint small">{pinned.cards.length} item{pinned.cards.length === 1 ? '' : 's'}</span>
          <span class="spacer"></span>
          <button class="btn btn-ghost sm" onclick={() => router.set({ mpin: null })}>Unpin all</button>
        </header>
        <div class="grid" style="grid-template-columns: repeat({n}, minmax(0, 1fr))">
          {#each pinned.cards as c (c.id)}
            <MediaCard
              run={c.run}
              items={c.items}
              target={targetFor(c.run.key)}
              nearest={mode === 'best' || mode === 'picked'}
              title={c.title}
              tip={c.tip}
              color={seriesVar(runIndex.get(c.run.key) ?? 0)}
              {player}
              {audioOptions}
              onsave={(it) => save(c.run, it)}
              onzoom={(it) => (zoom = { run: c.run, item: it })}
              {selecting}
              isSelected={(it) => pickedIds.has(pickId(c.run, it))}
              onselect={(it, on) => pick(c.run, it, on)}
              pinned
              onpin={() => togglePin(c.run.key, c.tip!)}
            />
          {/each}
        </div>
      </section>
    {/if}
    {#each sections as s, si (s.id)}
      {@const open = isOpen(s, si)}
      {@const cards = showEmpty || by !== 'key' ? s.cards : s.cards.filter((c) => c.items.length)}
      {@const n = colsFor(s)}
      {@const size = s.rows ? rows || s.rows.length : rows ? n * rows : cards.length}
      {@const pageCount = Math.max(1, Math.ceil((s.rows?.length ?? cards.length) / Math.max(1, size)))}
      {@const page = Math.min(pages[s.id] ?? 0, pageCount - 1)}
      <section class="card section">
        <header>
          <button
            class="fold"
            aria-expanded={open}
            onclick={() => (folded = { ...folded, [s.id]: open })}
            title={s.title}
          >
            <span class="chev" class:closed={!open}><Icon name="chevron" size={16} /></span>
            <span class="mono stitle">{s.title}</span>
            {#if s.kind}<span class="chip kindtag">{LABELS[s.kind]}</span>{/if}
            <span class="faint small">{s.sub}</span>
          </button>
          {#if open && pageCount > 1}
            <span class="pager">
              <button
                class="btn btn-ghost sm"
                aria-label="Previous page"
                disabled={page === 0}
                onclick={() => (pages = { ...pages, [s.id]: page - 1 })}>‹</button
              >
              <span class="mono small">{page + 1} / {pageCount}</span>
              <button
                class="btn btn-ghost sm"
                aria-label="Next page"
                disabled={page >= pageCount - 1}
                onclick={() => (pages = { ...pages, [s.id]: page + 1 })}>›</button
              >
            </span>
          {/if}
        </header>
        {#if open && by === 'key' && cards.length > 1 && cards[0].items[0]?.mime === PR_MIME}
          <div class="prall" data-ov={s.title}>
            <span class="prhead"
              >{#if selecting}<input
                  type="checkbox"
                  class="pick"
                  aria-label="Select the chart of all runs of {s.title}"
                  checked={pickedOvKeys.has(s.title)}
                  onchange={(e) =>
                    pickOverlay(
                      s.title,
                      prOverlay(cards).map((c) => c.ref),
                      e.currentTarget.checked,
                    )}
                />{/if}<span class="faint small">All runs on one chart</span>
              <button
                class="icon"
                title="Open large"
                aria-label="Open large"
                onclick={() => (zoomAll = { title: s.title, kind: 'pr', curves: prOverlay(cards) })}
                ><Icon name="search" size={14} /></button
              ><button
                class="icon"
                title="Download as PNG"
                aria-label="Download as PNG"
                onclick={(e) => downloadOverlay(e, s.title)}><Icon name="download" size={14} /></button
              ><button
                class="icon"
                title="Add to a report"
                aria-label="Add to a report"
                onclick={(e) => reportOverlay(e, s.title, prOverlay(cards))}><Icon name="bookmark" size={14} /></button
              ></span
            >
            <PrChart curves={prOverlay(cards)} height={300} label="Precision-recall curves of {s.title} for all runs" />
          </div>
        {:else if open && by === 'key' && cards.length > 1 && cards[0].items[0]?.mime === HIST_MIME}
          <div class="prall" data-ov={s.title}>
            <span class="prhead"
              >{#if selecting}<input
                  type="checkbox"
                  class="pick"
                  aria-label="Select the chart of all runs of {s.title}"
                  checked={pickedOvKeys.has(s.title)}
                  onchange={(e) =>
                    pickOverlay(
                      s.title,
                      prOverlay(cards).map((c) => c.ref),
                      e.currentTarget.checked,
                    )}
                />{/if}<span class="faint small">All runs on one chart</span>
              <button
                class="icon"
                title="Open large"
                aria-label="Open large"
                onclick={() => (zoomAll = { title: s.title, kind: 'hist', curves: prOverlay(cards) })}
                ><Icon name="search" size={14} /></button
              ><button
                class="icon"
                title="Download as PNG"
                aria-label="Download as PNG"
                onclick={(e) => downloadOverlay(e, s.title)}><Icon name="download" size={14} /></button
              ><button
                class="icon"
                title="Add to a report"
                aria-label="Add to a report"
                onclick={(e) => reportOverlay(e, s.title, prOverlay(cards))}><Icon name="bookmark" size={14} /></button
              ></span
            >
            <HistChart curves={prOverlay(cards)} height={260} label="Distributions of {s.title} for all runs" />
          </div>
        {/if}
        {#if open && s.rows}
          {#each s.rows.slice(page * size, page * size + size) as row (row.run.key)}
            {#if s.rows.length > 1}
              <div class="rowrun small">
                <span class="dot" style="background: {seriesVar(runIndex.get(row.run.key) ?? 0)}"></span>{row.run.name}
              </div>
            {/if}
            <div class="grid" style="grid-template-columns: repeat({n}, minmax(0, 1fr))">
              {#each row.cards as c (c.id)}
                <MediaCard
                  run={c.run}
                  items={c.items}
                  target={targetFor(c.run.key)}
                  nearest={mode === 'best' || mode === 'picked'}
                  title={c.title}
                  tip={c.tip}
                  color={seriesVar(runIndex.get(c.run.key) ?? 0)}
                  {player}
                  {audioOptions}
                  onsave={(it) => save(c.run, it)}
                  onzoom={(it) => (zoom = { run: c.run, item: it })}
                  {selecting}
                  isSelected={(it) => pickedIds.has(pickId(c.run, it))}
                  onselect={(it, on) => pick(c.run, it, on)}
                  pinned={pinSet.has(pinId(c.run.key, cardKey(s, c)))}
                  onpin={() => togglePin(c.run.key, cardKey(s, c))}
                />
              {/each}
            </div>
          {/each}
        {:else if open}
          <div class="grid" style="grid-template-columns: repeat({n}, minmax(0, 1fr))">
            {#each cards.slice(page * size, page * size + size) as c (c.id)}
              <MediaCard
                peers={cards.filter((o) => o.run.key !== c.run.key && o.items[0]?.key === c.items[0]?.key)}
                run={c.run}
                items={c.items}
                target={targetFor(c.run.key)}
                nearest={mode === 'best' || mode === 'picked'}
                title={c.title}
                color={seriesVar(runIndex.get(c.run.key) ?? 0)}
                {player}
                {audioOptions}
                onsave={(it) => save(c.run, it)}
                onzoom={(it) => (zoom = { run: c.run, item: it })}
                {selecting}
                isSelected={(it) => pickedIds.has(pickId(c.run, it))}
                onselect={(it, on) => pick(c.run, it, on)}
                pinned={pinSet.has(pinId(c.run.key, cardKey(s, c)))}
                onpin={() => togglePin(c.run.key, cardKey(s, c))}
              />
            {/each}
          </div>
          {#if mode === 'best' && by === 'key'}
            <p class="faint small bestnote">
              {bestDir === 'min' ? 'Min' : 'Max'}
              {bestMetric}:
              {#each cards.slice(page * size, page * size + size) as c, i (c.id)}{#if best[c.run.key]}{@const b =
                    best[c.run.key]}{@const shown = shownItem(c.items, b.step, true)}{i ? ' · ' : ''}{c.run.name}
                  {fmtNum(b.value)} at step {b.step.toLocaleString()}{#if shown && shown.step !== b.step}
                    {` (item from step ${shown.step.toLocaleString()})`}{/if}{/if}{/each}
            </p>
          {/if}
        {/if}
      </section>
    {/each}
  </div>
{/if}

{#if selecting}
  <div class="selpad" aria-hidden="true"></div>
  <div class="selbar" role="toolbar" aria-label="Selected media">
    {#if zipping}
      <span class="zipnote">Downloading {zipping.done} of {zipping.total} · {mb(zipping.bytes)}</span>
      <div
        class="zipbar"
        role="progressbar"
        aria-label="Download progress"
        aria-valuemin={0}
        aria-valuemax={zipping.total}
        aria-valuenow={zipping.done}
      >
        <span style="width:{(100 * zipping.done) / zipping.total}%"></span>
      </div>
      <button class="btn btn-ghost" onclick={() => zipAbort?.abort()}>Cancel</button>
    {:else}
      <span class:selcount={!zipError && nPicked} class:hint={!zipError && !nPicked} class:err={!!zipError}
        >{zipError || (nPicked ? `${nPicked} selected` : 'Tick items to add them to a report or download them')}</span
      >
      <span class="sep" aria-hidden="true"></span>
      <button
        class="btn btn-ghost"
        onclick={selectShown}
        disabled={allShownPicked}
        title="Tick the item every card shows, in all the sections that match the filter"
        >Select all shown ({shownCount})</button
      >
      <button class="btn btn-ghost" onclick={clearPicked} disabled={!nPicked}>Clear</button>
      <button class="btn btn-ghost" disabled={!nPicked} onclick={downloadPicked}
        ><Icon name="download" size={15} /> Download {nPicked || ''} as .zip</button
      >
      <button class="btn btn-primary" disabled={!nPicked} onclick={savePicked}
        ><Icon name="bookmark" size={15} /> Add {nPicked || ''} to report</button
      >
      <button class="btn btn-ghost" onclick={stopSelecting}>Done</button>
    {/if}
  </div>
{/if}

{#if zoomAll}
  <div class="overlay" role="presentation" onclick={(e) => e.target === e.currentTarget && (zoomAll = null)}>
    <div class="card big" role="dialog" aria-label="{zoomAll.title}, all runs">
      <header>
        <span class="mono stitle">{zoomAll.title}</span>
        <span class="faint small">All runs on one chart</span>
        <span class="spacer"></span>
        <button class="btn btn-ghost sm" onclick={(e) => zoomAll && downloadOverlay(e, zoomAll.title)}
          ><Icon name="download" size={14} /> Download</button
        >
        <button class="btn btn-ghost sm" onclick={(e) => zoomAll && reportOverlay(e, zoomAll.title, zoomAll.curves)}
          ><Icon name="bookmark" size={14} /> Add to report</button
        >
        <button class="btn btn-ghost sm" aria-label="Close" onclick={() => (zoomAll = null)}
          ><Icon name="x" size={16} /></button
        >
      </header>
      <div class="bigbody">
        {#if zoomAll.kind === 'pr'}
          <PrChart
            curves={zoomAll.curves}
            height={560}
            label="Precision-recall curves of {zoomAll.title} for all runs"
          />
        {:else}
          <HistChart curves={zoomAll.curves} height={520} label="Distributions of {zoomAll.title} for all runs" />
        {/if}
      </div>
    </div>
  </div>
{/if}

{#if zoom}
  <div class="overlay" role="presentation" onclick={(e) => e.target === e.currentTarget && (zoom = null)}>
    <div class="card big" role="dialog" aria-label="{zoom.item.key} at step {zoom.item.step}">
      <header>
        <span class="mono stitle">{zoom.item.key}</span>
        <span class="faint mono small">{zoom.run.name} · step {zoom.item.step.toLocaleString()}</span>
        <span class="spacer"></span>
        <button class="btn btn-ghost sm" onclick={() => zoom && save(zoom.run, zoom.item)}
          ><Icon name="bookmark" size={14} /> Add to report</button
        >
        <button class="btn btn-ghost sm" aria-label="Close" onclick={() => (zoom = null)}
          ><Icon name="x" size={16} /></button
        >
      </header>
      <div class="bigbody">
        <MediaView
          runKey={zoom.run.key}
          runName={zoom.run.name}
          item={zoom.item}
          {player}
          {audioOptions}
          tall
          color={seriesVar(runIndex.get(zoom.run.key) ?? 0)}
        />
      </div>
    </div>
  </div>
{/if}

<style>
  .empty {
    padding: 40px;
    text-align: center;
    color: var(--muted);
  }
  .empty code {
    font-family: var(--mono);
  }
  .faint {
    color: var(--faint);
  }
  .small {
    font-size: 12px;
  }
  .bar {
    padding: 12px 14px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    font-size: 13px;
  }
  .label {
    min-width: 46px;
  }
  .kinds {
    display: flex;
    gap: 6px;
    flex-wrap: wrap;
  }
  .kind {
    height: 30px;
    padding: 0 12px;
    font-size: 13px;
    cursor: pointer;
  }
  .toggle[aria-pressed='true'] {
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .kind[aria-pressed='true'] {
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    background: var(--accent-soft);
    color: var(--accent);
    font-weight: 600;
  }
  .kind .n {
    font-family: var(--mono);
    font-size: 11.5px;
    opacity: 0.75;
  }
  .find {
    width: 220px;
    height: 30px;
  }
  .find[aria-invalid='true'] {
    border-color: var(--err);
  }
  .rowrun {
    display: flex;
    align-items: center;
    gap: 6px;
    margin: 8px 0 4px;
    color: var(--muted);
  }
  .rowrun .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
  }
  .sm {
    height: 30px;
  }
  .slider {
    display: flex;
    align-items: center;
    gap: 10px;
    flex: 1;
    min-width: 200px;
  }
  .slider input {
    flex: 1;
    accent-color: var(--accent);
  }
  .legend {
    gap: 6px;
  }
  .runfind {
    width: 220px;
  }
  .chipcount,
  .chipmore {
    align-self: center;
  }
  .run-chip {
    height: 28px;
    padding: 0 10px;
    gap: 6px;
    background: var(--panel);
    color: var(--text);
    font-size: 12.5px;
    box-shadow: var(--lift);
    max-width: 240px;
    min-width: 0;
  }
  .run-chip.off {
    opacity: 0.4;
  }
  .run-chip .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex: none;
  }
  .run-chip .rn {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .opt {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .spacer {
    flex: 1;
  }
  .selbar .hint {
    color: var(--muted);
  }
  .selbar .err {
    color: var(--err);
  }
  .zipbar {
    width: 180px;
    height: 6px;
    border-radius: 3px;
    background: var(--panel-2);
    overflow: hidden;
  }
  .zipbar > span {
    display: block;
    height: 100%;
    background: var(--accent);
    transition: width 0.2s;
  }
  .zipnote {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .sections-head {
    display: flex;
    align-items: center;
    gap: 12px;
    font-size: 13px;
    margin-bottom: -6px;
  }
  .sections {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .section {
    padding: 8px 12px 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }
  .pinned {
    border-color: var(--accent);
  }
  .ptitle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    color: var(--accent);
  }
  .section header,
  .big header {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
  }
  .fold {
    display: flex;
    align-items: center;
    gap: 8px;
    border: 0;
    background: none;
    padding: 4px 2px;
    min-width: 0;
    flex: 1;
    text-align: left;
    font-size: 13.5px;
  }
  .chev {
    display: inline-grid;
    color: var(--muted);
    transition: transform 0.15s;
  }
  .chev.closed {
    transform: rotate(-90deg);
  }
  .stitle {
    font-weight: 650;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .kindtag {
    height: 20px;
    font-size: 11px;
    flex: none;
  }
  .fold .small {
    flex: none;
  }
  .pager {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
  }
  .grid {
    display: grid;
    gap: 12px;
  }
  .bestnote {
    margin: 0;
  }
  .prall {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-width: 760px;
    margin-bottom: 4px;
  }
  .prhead .pick {
    margin: 0 2px 0 0;
    accent-color: var(--accent);
  }
  .prhead {
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .icon {
    display: inline-grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: 6px;
    border: 0;
    background: none;
    color: var(--muted);
    cursor: pointer;
  }
  .icon:hover {
    background: var(--panel-2);
    color: var(--accent);
  }
  .overlay {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: color-mix(in srgb, var(--bg) 70%, transparent);
    backdrop-filter: blur(2px);
    display: grid;
    place-items: center;
    padding: 24px;
  }
  .big {
    width: min(1100px, 100%);
    max-height: calc(100vh - 48px);
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow: auto;
  }
  .bigbody :global(img) {
    image-rendering: auto;
    max-height: calc(100vh - 160px);
    object-fit: contain;
  }
  .bigbody :global(iframe) {
    height: 70vh;
  }
  .bigbody :global(pre) {
    max-height: none;
  }
</style>
