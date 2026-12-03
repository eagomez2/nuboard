<script lang="ts">
  import { onMount } from 'svelte';
  import { fade } from 'svelte/transition';
  import LineChart, { type CursorValue } from '../components/LineChart.svelte';
  import Marker from '../components/Marker.svelte';
  import { fromRegexText, keyFilter } from '../lib/keyfilter';
  import ScalarPicker from '../components/ScalarPicker.svelte';
  import SmallChart from '../components/SmallChart.svelte';
  import { chartZone } from '../lib/chartzone';
  import { LOCAL, timeZone } from '../lib/timezone.svelte';
  import { api, type Alert, type ChartData } from '../lib/api';
  import Icon from '../components/Icon.svelte';
  import { seriesColor } from '../lib/colors';
  import { chartMetric, fmtAgo, fmtNum, fmtSeconds, fmtValue, fmtXParts } from '../lib/format';
  import { defaultStat, rememberedStat, rememberStat, type Extreme } from '../lib/stat';
  import { directionOf } from '../lib/directions.svelte';
  import { reservedPrefixes, sectionOf } from '../lib/prefixes';
  import { EVERYTHING, onLive } from '../lib/live';
  import { prefs, router } from '../lib/router.svelte';
  import { app } from '../lib/state.svelte';
  import { encodeSpec } from '../lib/chartspec';
  import { baselineLines } from '../lib/baselines';
  import { appendToReport, askReport } from '../lib/reports.svelte';
  import { notice } from '../lib/dialog.svelte';
  import { chartPng, framePng } from '../lib/chartpng';
  import { chartFileNames, pngBytes } from '../lib/chartfiles';
  import { waveformKit } from '../lib/waveform';
  import { saveFile } from '../lib/download';
  import { NAME } from '../lib/brand';

  const MAX_LINES = 60;

  // ---- view state (URL) and preferences (localStorage) ----
  const xKind = $derived(router.get('x', 'step'));
  const smoothing = $derived(Number(router.get('smooth', String(prefs.get('smooth', 0.6)))));
  const showRaw = $derived(router.get('raw', '1') === '1');
  const showDots = $derived(router.get('dots', '1') === '1');
  const showNames = $derived(router.get('names', '1') === '1');
  const robust = $derived(router.get('robust', '1') === '1');
  const logY = $derived(router.get('log') === '1');
  // log x makes no sense for wall time, so it is off (and its switch disabled) there
  const logXSet = $derived(router.get('logx') === '1');
  const logX = $derived(logXSet && xKind !== 'time');
  const showBase = $derived(router.get('base', '1') === '1');
  const showBands = $derived(router.get('bands', '1') === '1');
  const zoom = $derived.by((): [number, number] | null => {
    const z = router.get('zoom');
    if (!z) return null;
    const [a, b] = z.split('~').map(Number);
    return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
  });

  const runs = $derived(app.visibleRuns());
  const groupBy = $derived(
    router.get('group') === 'none' ? null : router.get('group') || app.runs?.query.group_by || null,
  );
  const agg = $derived(router.get('agg') || app.runs?.query.agg || 'std');
  const hasBaselines = $derived(runs.some((r) => r.baselines?.length));
  // Kept as a string first: the run list is replaced on every heartbeat of a live run, and an
  // equal string does not wake the fetches below, so Pause, zoom and pin hold (new points come
  // through the live `data` event instead)
  const runKeyList = $derived((groupBy ? runs : runs.slice(0, MAX_LINES)).map((r) => r.key).join(','));
  const runKeys = $derived(runKeyList ? runKeyList.split(',') : []);
  const alertKeyList = $derived(
    runs
      .slice(0, 200)
      .map((r) => r.key)
      .join(','),
  );

  let metricCounts = $state<{ name: string; runs: number }[]>([]);
  const metrics = $derived(metricCounts.map((m) => m.name));
  let focusData = $state<ChartData | null>(null);
  // Offer the Ranges toggle only when something draws a range around a curve.
  const hasRanges = $derived(
    (!!groupBy && agg !== 'none') || !!focusData?.series.some((s) => s.band || (s.n ?? 1) > 1),
  );
  let loading = $state(false);
  // the spinner shows only for a fetch slower than 300 ms, so quick live updates show nothing
  let slow = $state(false);
  $effect(() => {
    if (!loading) {
      slow = false;
      return;
    }
    const t = setTimeout(() => (slow = true), 300);
    return () => clearTimeout(t);
  });
  let tick = $state(0);
  // the runs a live update changed, for the small charts; null after a full update
  let changed = $state<string[] | null>(null);
  let hidden = $state(new Set<string>());
  let highlight = $state<string | null>(null);
  let cursorX = $state<number | null>(null);
  let cursorValues = $state<CursorValue[]>([]);
  let pinned = $state(false);

  $effect(() => {
    const keys = runKeys;
    if (!keys.length) {
      metricCounts = [];
      return;
    }
    api.metrics(keys).then((r) => (metricCounts = r.metrics));
  });

  const focus = $derived.by(() => {
    const m = router.get('metric');
    if (m && metrics.includes(m)) return m;
    // a scalar the newest shown run logged, and among those the one most shown runs logged (a
    // loss when it can), so the first chart has the latest runs on it
    const newest = Object.keys(app.runByKey(runKeys[0])?.summary ?? {});
    const own = metricCounts.filter((m) => !isReserved(sectionOf(m.name)));
    return chartMetric(own, newest) || chartMetric(metricCounts, newest);
  });
  // shown runs with nothing to draw on this chart, said in its header rather than left out silently
  const lacking = $derived(focus ? runKeys.map((k) => app.runByKey(k)).filter((r) => r && !(focus in r.summary)) : []);
  const lackingTitle = $derived(
    lacking.length
      ? `No ${focus} logged by: ${lacking
          .slice(0, 12)
          .map((r) => r!.name || r!.id)
          .join(
            ', ',
          )}${lacking.length > 12 ? ` and ${lacking.length - 12} more` : ''}. Pick another scalar to see them.`
      : '',
  );
  // Timers and system metrics are the run's own scalars: their sections come last and start
  // folded, and timer charts show durations (1.2 s, 3m 05s) with lower being better.
  const reserved = $derived(reservedPrefixes(runs));
  const isReserved = (prefix: string) => reserved.timing.has(prefix) || reserved.system.has(prefix);
  const isTiming = (metric: string) => reserved.timing.has(sectionOf(metric));
  const focusTiming = $derived(isTiming(focus));
  const fmtV = (v: number | null | undefined, digits?: number) =>
    focusTiming && v != null ? fmtSeconds(v) : fmtNum(v, digits);
  // one metric picker instead of a row of tabs: long names never crowd the header, and the
  // arrows step through the scalars in the order the picker lists them
  const focusIndex = $derived(metrics.indexOf(focus));
  const stepMetric = (d: number) => {
    const m = metrics[focusIndex + d];
    if (m) router.set({ metric: m, zoom: null, cstat: null });
  };

  // Colors are stable per label across all charts, assigned in focus-chart order.
  const colorIndex = $derived(new Map((focusData?.series ?? []).map((s, i) => [s.label, i])));
  const colorOf = (label: string, i: number) => seriesColor(colorIndex.get(label) ?? i);

  $effect(() => {
    if (!focus || !runKeys.length) {
      focusData = null;
      return;
    }
    void tick;
    const ctrl = new AbortController();
    loading = true;
    api
      .chart({
        runs: runKeys,
        metric: focus,
        x: xKind,
        group: groupBy,
        agg,
        // a zoomed chart also gets half a view on each side, so smoothing is warmed up at the
        // edges and a small pan or zoom out shows data before the next fetch arrives
        points: zoom ? 2800 : 1400,
        xmin: zoom ? padded(zoom)[0] : undefined,
        xmax: zoom ? padded(zoom)[1] : undefined,
        logx: logX,
        signal: ctrl.signal,
      })
      .then((d) => {
        focusData = d;
        loading = false;
      })
      .catch((e) => {
        if (e.name !== 'AbortError') loading = false;
      });
    return () => ctrl.abort();
  });

  /** A zoom range with half its width added on each side (in log10(x) on a log axis). */
  function padded([a, b]: [number, number]): [number, number] {
    if (!logX || !(a > 0) || !(b > a)) return [a - (b - a) / 2, b + (b - a) / 2];
    const [la, lb] = [Math.log10(a), Math.log10(b)];
    return [10 ** (la - (lb - la) / 2), 10 ** (lb + (lb - la) / 2)];
  }
  // points at x <= 0 that a log x-axis cannot draw, said in the inspector
  const leftOut = $derived(
    logX ? (focusData?.series ?? []).reduce((n, s) => n + (hidden.has(s.label) ? 0 : (s.nonpositive ?? 0)), 0) : 0,
  );

  // Live: new points redraw the charts (at most every 2 s) unless updates are paused or you
  // are working with the chart (zoomed, pinned or hovering it); then an Update button
  // waits, and it applies by itself once you stop hovering a chart that is not zoomed or pinned.
  let live = $state(prefs.get('chartsLive', true));
  let stale = $state(false);
  const interacting = $derived(zoom !== null || pinned || cursorX !== null);
  function setLive(on: boolean) {
    live = on;
    prefs.set('chartsLive', on);
  }
  function update() {
    stale = false;
    changed = null;
    tick++;
  }
  $effect(() => {
    if (stale && live && !interacting) update();
  });

  onMount(() => {
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: Set<string> | null = new Set(); // null: everything may have changed
    return onLive('data', (keys) => {
      const all = keys.includes(EVERYTHING);
      if (!all && !keys.some((k) => runKeys.includes(k))) return;
      if (!live || interacting) {
        stale = true;
        return;
      }
      if (all) pending = null;
      else keys.forEach((k) => pending?.add(k));
      const wait = Math.max(0, 2000 - (Date.now() - last));
      clearTimeout(timer);
      timer = setTimeout(() => {
        last = Date.now();
        changed = pending ? [...pending] : null;
        pending = new Set();
        tick++;
      }, wait);
    });
  });

  // ---- health alerts (stored at compaction, computed live for running runs) ----
  let alerts = $state<{ key: string; name: string; alert: Alert }[]>([]);
  $effect(() => {
    const keys = alertKeyList ? alertKeyList.split(',') : [];
    void tick;
    if (!keys.length) {
      alerts = [];
      return;
    }
    api
      .alerts(keys)
      .then((res) => {
        alerts = Object.entries(res.alerts).flatMap(([key, list]) =>
          list.map((alert) => ({ key, name: app.runByKey(key)?.name ?? key, alert })),
        );
      })
      .catch(() => (alerts = []));
  });
  // Runs switched off in the legend (their series' labels are in `hidden`): their alerts are
  // left out of the strip, and counted in a "+N in hidden runs" note.
  const hiddenRunKeys = $derived(
    new Set((focusData?.series ?? []).filter((s) => hidden.has(s.label)).flatMap((s) => s.runs)),
  );
  const shownAlerts = $derived(alerts.filter((a) => !hiddenRunKeys.has(a.key)));
  const hiddenAlerts = $derived(alerts.length - shownAlerts.length);
  // switch back on every series that holds a run with an alert
  function showHiddenAlerts() {
    const keys = new Set(alerts.map((a) => a.key));
    hidden = new Set(
      [...hidden].filter(
        (l) => !(focusData?.series ?? []).some((s) => s.label === l && s.runs.some((k) => keys.has(k))),
      ),
    );
  }
  const regions = $derived(
    xKind !== 'step'
      ? []
      : alerts
          .filter((a) => a.alert.metric === focus && a.alert.kind !== 'nonfinite' && runKeys.includes(a.key))
          .filter((a) => !hiddenRunKeys.has(a.key))
          .map((a) => ({
            x0: a.alert.step,
            x1: a.alert.end_step ?? a.alert.step,
            label: `${a.alert.kind} · ${a.name}`,
          })),
  );
  function showAlert(a: { key: string; alert: Alert }) {
    const span = Math.max((a.alert.end_step ?? a.alert.step) - a.alert.step, 200);
    router.set({
      metric: a.alert.metric,
      ...(a.alert.metric === focus ? {} : { cstat: null }),
      x: null,
      zoom: `${Math.max(0, a.alert.step - 3 * span)}~${(a.alert.end_step ?? a.alert.step) + 3 * span}`,
    });
  }

  // ---- derived summaries ----
  // The summary card shows the lowest or highest last value (Min / Max on the card), and the
  // inspector lists values in that order. Timers start on Min (see lib/stat.ts).
  const cardStat = $derived.by((): Extreme => {
    const v = router.get('cstat') || rememberedStat('charts', focus);
    if (v === 'min' || v === 'max') return v;
    // the project's direction (or the guess from the name) when none was picked here
    return focusTiming
      ? 'min'
      : (directionOf([...new Set(runs.map((r) => r.project))], focus).direction ?? defaultStat(focus));
  });
  function setCardStat(v: Extreme) {
    rememberStat('charts', focus, v);
    router.set({ cstat: v });
  }
  const lower = $derived(cardStat === 'min');
  // The last value of a series: a run's own last logged value (from its summary, whatever the
  // zoom or the drawn points' averaging), or for a group the last of its drawn mean. A run whose
  // last value is not finite has none.
  function lastOf(s: NonNullable<typeof focusData>['series'][number]): number | null {
    if (s.runs.length !== 1 || s.n) return s.nonfinite ? null : s.last;
    const sum = app.runByKey(s.runs[0])?.summary?.[focus];
    if (!sum) return s.nonfinite ? null : s.last;
    return typeof sum.last === 'number' && Number.isFinite(sum.last) ? sum.last : null;
  }
  const best = $derived.by(() => {
    // runs switched off in the legend are left out, as on the chart
    const scored = (focusData?.series ?? []).flatMap((s) => {
      if (hidden.has(s.label)) return [];
      const last = lastOf(s);
      return last === null ? [] : [{ ...s, last }];
    });
    if (!scored.length) return null;
    return scored.reduce((a, b) => ((lower ? b.last < a.last : b.last > a.last) ? b : a));
  });
  const running = $derived(runs.filter((r) => r.status === 'running'));
  const lastBeat = $derived(Math.max(0, ...running.map((r) => r.heartbeat ?? 0)));
  const nonfinite = $derived(runs.filter((r) => r.nonfinite.length));
  // ---- full screen for the focus chart (with the inspector) ----
  let focusEl = $state<HTMLElement>();
  let full = $state(false);
  let innerHeight = $state(900);
  async function toggleFull() {
    if (full) {
      full = false;
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      return;
    }
    full = true; // the overlay works even where the Fullscreen API is blocked
    await focusEl?.requestFullscreen?.().catch(() => {});
  }
  onMount(() => {
    const sync = () => {
      if (!document.fullscreenElement && full) full = false;
    };
    document.addEventListener('fullscreenchange', sync);
    return () => document.removeEventListener('fullscreenchange', sync);
  });

  // ---- saving the focus chart to a report: a PNG snapshot plus the view to draw it live ----
  function snapshot(): string | null {
    const src = focusEl?.querySelector<HTMLCanvasElement>('.main canvas');
    if (!src) return null;
    const legend = (focusData?.series ?? [])
      .filter((x) => !hidden.has(x.label))
      .map((x, i) => ({ label: x.label, color: colorOf(x.label, i) }));
    return framePng(src, focusEl!, focus + (groupBy ? `  ·  grouped by ${groupBy}` : ''), legend);
  }
  let savingChart = $state(false);
  async function addChartToReport() {
    const project = app.runByKey(runKeys[0])?.project ?? router.get('project');
    const png = snapshot();
    if (!project || !png || !focus) return;
    if (full) await toggleFull(); // dialogs are not shown over a full-screen element
    const res = await askReport(
      project,
      `${focus}${groupBy ? ` by ${groupBy}` : ''}`,
      `The chart as shown now; reports draw it live and keep a PNG copy for exports.`,
    );
    if (!res) return;
    savingChart = true;
    try {
      const shot = await api.saveSnapshot(project, res.name, png);
      if (!shot.path) return;
      const spec = encodeSpec({
        metric: focus,
        runs: runKeys,
        x: xKind,
        group: groupBy,
        agg,
        smooth: smoothing,
        raw: showRaw,
        robust,
        log: logY,
        logx: logX,
        base: showBase,
        bands: showBands,
        zoom,
        hidden: [...hidden],
      });
      const caption = res.caption.replace(/[[\]\n]/g, ' ');
      await appendToReport(project, res.name, `![${caption}](${shot.path} "chart:${spec}")`);
    } finally {
      savingChart = false;
    }
  }

  // ---- the grid of small charts: columns and rows per page, like the Media page ----
  const gridCols = $derived(Number(router.get('ccols', String(prefs.get('ccols', 0)))) || 0); // 0: fit
  const gridRows = $derived(Number(router.get('crows', String(prefs.get('crows', 0)))) || 0); // 0: all
  function setGrid(k: 'ccols' | 'crows', v: string) {
    prefs.set(k, Number(v));
    router.set({ [k]: v === '0' ? null : v });
  }
  let gridWidth = $state(1200);
  const perRow = $derived(gridCols || Math.max(1, Math.floor((gridWidth + 14) / (330 + 14))));
  let gridPages = $state<Record<string, number>>({});

  // Regex filter of the All scalars grid (as in TensorBoard), with the shared rule: several terms,
  // `!exclude`; an invalid pattern matches as plain text.
  const metricFind = $derived(router.get('cfind'));
  const metricFilter = $derived(keyFilter(metricFind));
  // a link or saved view from when this box read its text as a regex: converted once on arrival
  // (lib/keyfilter.ts fromRegexText), never while typing
  let metricFindTyped: string | null = null;
  $effect(() => {
    const v = metricFind;
    if (v === metricFindTyped) return;
    const c = fromRegexText(v);
    if (c !== v) router.set({ cfind: c });
  });
  const shownMetrics = $derived(metricFilter.empty ? metrics : metrics.filter((m) => metricFilter.test(m)));
  // Sections fold like on the Media page; the choice is kept in localStorage per prefix.
  // Unset, all are open when there are few, else the first three; a filter opens every match.
  let folded = $state<Record<string, boolean>>(prefs.get('chartFolds', {}));
  function sectionOpen(prefix: string, i: number): boolean {
    if (metricFind) return true;
    if (folded[prefix] === undefined && isReserved(prefix)) return false;
    return folded[prefix] === undefined ? sections.length <= 6 || i < 3 : !folded[prefix];
  }
  function setFolded(next: Record<string, boolean>) {
    folded = next;
    prefs.set('chartFolds', next);
  }
  const sections = $derived.by(() => {
    const map = new Map<string, string[]>();
    for (const m of shownMetrics) {
      const p = sectionOf(m);
      if (!map.has(p)) map.set(p, []);
      map.get(p)!.push(m);
    }
    const last = (p: string) => (reserved.timing.has(p) ? 2 : reserved.system.has(p) ? 1 : 0);
    return [...map.entries()].sort((a, b) => last(a[0]) - last(b[0]));
  });

  // Without a hover, the inspector shows each shown series' latest value (in the zoomed range).
  const lastValues = $derived(
    (focusData?.series ?? []).flatMap((s, i) => {
      if (hidden.has(s.label)) return [];
      for (let k = s.y.length - 1; k >= 0; k--)
        if (Number.isFinite(s.y[k]) && (!zoom || s.x[k] <= zoom[1]))
          return [{ series: i, label: s.label, value: s.y[k], lo: s.lo[k], hi: s.hi[k], x: s.x[k] }];
      return [];
    }),
  );
  // In the inspector's order: lowest first on Min
  const baseRows = $derived(
    showBase
      ? baselineLines(focusData?.series ?? [], hidden).sort((a, b) => (lower ? a.value - b.value : b.value - a.value))
      : [],
  );
  const inspector = $derived.by(() => {
    const list = [...(cursorX === null ? lastValues : cursorValues)].sort((a, b) =>
      lower ? a.value - b.value : b.value - a.value,
    );
    const vals = list.map((v) => v.value);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    return list.map((v) => ({
      ...v,
      frac: max > min ? (lower ? (max - v.value) / (max - min) : (v.value - min) / (max - min)) * 0.85 + 0.15 : 1,
    }));
  });

  // Any metric can be the x axis (matched by step); counters like tokens or epochs come first.
  const xMetric = $derived(xKind.startsWith('metric:') ? xKind.slice(7) : null);
  const xCandidates = $derived.by(() => {
    const counter = (m: string) => /token|epoch|sample|example|seen|images|flop|step|iter/i.test(m);
    return [...metrics.filter(counter), ...metrics.filter((m) => !counter(m))];
  });

  // The x readout as a name (may be a long metric, so it truncates) and a value (never truncated).
  // the zone of the wall-time axis and read-out: see `timeZone.shared`
  const axisZone = $derived(chartZone(focusData));
  function fmtX(x: number | null): { name: string; value: string } {
    return x === null ? { name: '', value: '—' } : fmtXParts(xKind, x, axisZone.kit, true);
  }
  const xRead = $derived.by(() => {
    if (cursorX !== null) return { prefix: '', ...fmtX(cursorX) };
    if (!lastValues.length) return { prefix: '', name: '', value: '—' };
    const last = fmtX(Math.max(...lastValues.map((v) => v.x)));
    return { prefix: 'Latest ·', ...last, name: last.name === 'Step' ? 'step' : last.name };
  });
  function setSmooth(v: number) {
    prefs.set('smooth', v);
    router.set({ smooth: v });
  }
  function toggleSeries(label: string) {
    const next = new Set(hidden);
    if (next.has(label)) next.delete(label);
    else next.add(label);
    hidden = next;
  }
  const seriesLabels = $derived((focusData?.series ?? []).map((s) => s.label));
  // show only this series; soloing the one already alone brings all back
  function soloSeries(label: string) {
    const alone = !hidden.has(label) && seriesLabels.every((l) => l === label || hidden.has(l));
    hidden = alone ? new Set() : new Set(seriesLabels.filter((l) => l !== label));
  }
  function chipClick(e: MouseEvent, label: string) {
    if (e.altKey || e.metaKey || e.ctrlKey) soloSeries(label);
    else toggleSeries(label);
  }
  const groupOptions = $derived.by(() => {
    const keys = new Map<string, Set<string>>();
    for (const r of runs)
      for (const [k, v] of Object.entries(r.config)) {
        if (!keys.has(k)) keys.set(k, new Set());
        keys.get(k)!.add(JSON.stringify(v));
      }
    return [...keys.entries()].filter(([, s]) => s.size > 1 && s.size < runs.length).map(([k]) => `config.${k}`);
  });

  // ---- legend: with many series, a filter and only the first few chips until expanded ----
  const LEGEND_MAX = 12;
  const LEGEND_SHOWN = 10;
  let legendFind = $state('');
  let legendOpen = $state(false);
  // A series matches on its label, its runs' names and their config, such as `lr=3e-4`
  const seriesText = $derived.by(() => {
    const byKey = new Map(runs.map((r) => [r.key, r]));
    return new Map(
      (focusData?.series ?? []).map((s) => {
        const parts = [s.label];
        for (const key of s.runs) {
          const r = byKey.get(key);
          if (!r) continue;
          parts.push(r.name);
          for (const [k, v] of Object.entries(r.config))
            parts.push(`${k}=${fmtValue(v)}`, `${k.split('.').slice(-1)[0]}=${fmtValue(v)}`);
        }
        return [s.label, parts.join('\n').toLowerCase()];
      }),
    );
  });
  const legendFilter = $derived(keyFilter(legendFind));
  const legendMatch = (label: string) => legendFilter.test(seriesText.get(label) ?? label);
  const legendItems = $derived.by(() => {
    const all = (focusData?.series ?? []).map((s, i) => ({ s, i }));
    if (all.length <= LEGEND_MAX) return all;
    const shown = all.filter(({ s }) => legendMatch(s.label));
    return legendFind.trim() || legendOpen ? shown : shown.slice(0, LEGEND_SHOWN);
  });
  const legendMatching = $derived(seriesLabels.filter(legendMatch));
  const groupLabel = (g: string | null) => (g ? g.split('.').slice(-1)[0] : '');
  const seriesTitle = (label: string) => (groupBy ? `${groupLabel(groupBy)} ${label}` : label);

  // ---- several small charts picked with Select items, as on the Media page ----
  // They go to one report in the order picked, each drawn live with a PNG copy for exports, or
  // download as PNGs in one .zip. Each is drawn off screen at one size, so a chart on another page
  // or in a folded section comes out the same as one on screen.
  let selecting = $state(false);
  let picked = $state<string[]>([]);
  const pickedSet = $derived(new Set(picked));
  function pick(m: string, on: boolean) {
    picked = on ? [...picked.filter((x) => x !== m), m] : picked.filter((x) => x !== m);
  }
  // in the order the grid shows them, folded sections and other pages too
  const shownCharts = $derived(sections.flatMap(([, list]) => list));
  const allShownPicked = $derived(shownCharts.every((m) => pickedSet.has(m)));
  function selectShown() {
    picked = [...picked, ...shownCharts.filter((m) => !pickedSet.has(m))];
  }
  let busy = $state<{ what: string; done: number; total: number } | null>(null);
  let pickError = $state('');
  let pickAbort: AbortController | null = null;
  function stopSelecting() {
    pickAbort?.abort();
    selecting = false;
    picked = [];
    pickError = '';
  }
  $effect(() => {
    if (!runKeys.length) stopSelecting();
  });
  const chartTitle = (m: string) => m + (groupBy ? `  ·  grouped by ${groupBy}` : '');
  const chartSpec = (m: string) =>
    encodeSpec({
      metric: m,
      runs: runKeys,
      x: xKind,
      group: groupBy,
      agg,
      smooth: smoothing,
      raw: showRaw,
      robust,
      log: false, // as the small charts draw them
      logx: logX,
      base: showBase,
      bands: showBands,
      zoom: null,
      hidden: [...hidden],
    });
  /** PNGs of `metrics`, four fetched at a time, in order; null where a chart has no data. */
  async function pickedPngs(metrics: string[], what: string, signal: AbortSignal): Promise<(string | null)[]> {
    const out: (string | null)[] = new Array(metrics.length).fill(null);
    busy = { what, done: 0, total: metrics.length };
    let next = 0;
    const worker = async () => {
      while (next < metrics.length && !signal.aborted) {
        const i = next++;
        const m = metrics[i];
        const data = await api.chart({
          runs: runKeys,
          metric: m,
          x: xKind,
          group: groupBy,
          agg,
          points: 900,
          logx: logX,
          signal,
        });
        if (signal.aborted) return;
        if (data.series.length)
          out[i] = await chartPng(
            data,
            {
              smoothing,
              showRaw,
              showBands,
              robust,
              logX,
              baselines: showBase,
              hidden,
              colorOf,
              themeVersion: app.themeVersion,
              yFormat: isTiming(m) ? fmtSeconds : undefined,
            },
            chartTitle(m),
          );
        busy = { what, done: busy!.done + 1, total: metrics.length };
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, metrics.length) }, worker));
    return out;
  }
  async function runPicked(
    what: string,
    job: (metrics: string[], pngs: (string | null)[]) => Promise<void>,
    metrics = [...picked],
  ) {
    if (!metrics.length || busy) return;
    pickError = '';
    const abort = (pickAbort = new AbortController());
    try {
      const pngs = await pickedPngs(metrics, what, abort.signal);
      if (abort.signal.aborted) return;
      await job(metrics, pngs);
    } catch (e) {
      if (!abort.signal.aborted) pickError = `Could not ${what.toLowerCase()}: ${e instanceof Error ? e.message : e}`;
    } finally {
      busy = null;
      pickAbort = null;
    }
  }
  const pickedProject = () => app.runByKey(runKeys[0])?.project ?? router.get('project');
  // the picked charts, or with `one` the chart of that scalar (its bookmark), added to a report
  async function savePicked(one?: string) {
    const project = pickedProject();
    const n = one ? 1 : picked.length;
    if (!project || !n || busy) return;
    const res = await askReport(
      project,
      one ? one + (groupBy ? ` by ${groupBy}` : '') : null,
      one
        ? 'The chart as shown in the grid; reports draw it live and keep a PNG copy for exports.'
        : `Add ${n} chart${n === 1 ? '' : 's'} as shown in the grid, each captioned with its scalar. Reports draw them live and keep a PNG copy for exports.`,
    );
    if (!res) return;
    await runPicked(
      'Add to the report',
      async (metrics, pngs) => {
        const lines: string[] = [];
        for (const [i, m] of metrics.entries()) {
          const png = pngs[i];
          if (!png) continue;
          const shot = await api.saveSnapshot(project, res.name, png);
          if (!shot.path) throw new Error(shot.error ?? `no snapshot saved for ${m}`);
          const caption = (m + (groupBy ? ` by ${groupBy}` : '')).replace(/[[\]\n]/g, ' ');
          lines.push(`![${caption}](${shot.path} "chart:${chartSpec(m)}")`);
        }
        if (!lines.length) throw new Error('none of the charts has data');
        await appendToReport(project, res.name, lines.join('\n\n'));
        stopSelecting();
      },
      one ? [one] : undefined,
    );
    // outside Select items there is no bar to show the error in
    if (one && pickError) {
      await notice('Not added', pickError);
      pickError = '';
    }
  }
  async function downloadPicked() {
    await runPicked('Download', async (metrics, pngs) => {
      const kept = metrics.flatMap((m, i) => (pngs[i] ? [{ m, png: pngs[i]! }] : []));
      if (!kept.length) throw new Error('none of the charts has data');
      const names = chartFileNames(kept.map((k) => k.m));
      const zip = waveformKit().zipStored(kept.map((k, i) => [names[i], pngBytes(k.png)]));
      saveFile(new Blob([zip], { type: 'application/zip' }), `${pickedProject() ?? NAME}-charts-${kept.length}.zip`);
    });
  }
</script>

<svelte:window
  bind:innerHeight
  onkeydown={(e) => {
    if (e.key === 'Escape' && full) toggleFull();
  }}
/>

<!-- A series name: when grouped, the (often long) group key shrinks before the value that tells series apart. -->
{#snippet seriesName(label: string, cls: string)}
  <span class="sname {cls}" title={seriesTitle(label)}>
    {#if groupBy}<span class="gkey">{groupLabel(groupBy)}</span>{/if}<span class="gval">{label}</span>
  </span>
{/snippet}

{#if !runs.length}
  <div class="card empty-state">No runs match the query. Pick a project or loosen the query.</div>
{:else}
  <section class="stats">
    <div class="card stat">
      <div class="label lrow">
        <span class="keep">Best</span>
        <span class="trunc tail" title={focus || 'scalar'}><span dir="ltr">{focus || 'scalar'}</span></span>
        <span class="faint keep">(last value)</span>
        <button
          class="btn better"
          aria-label={lower ? 'Lower is better' : 'Higher is better'}
          title="{lower
            ? '↓ Lower is better: shows the run with the lowest last value'
            : '↑ Higher is better: shows the run with the highest last value'}. Click to flip."
          onclick={() => setCardStat(lower ? 'max' : 'min')}>{lower ? '↓' : '↑'}</button
        >
      </div>
      <div class="big mono">{best ? fmtV(best.last) : '—'}</div>
      {#if best}
        <div class="sub nowrap">
          <Marker index={colorIndex.get(best.label) ?? 0} color={colorOf(best.label, 0)} />
          {@render seriesName(best.label, '')}
          {#if best.n}<span class="keep">· mean of {best.n}</span>{/if}
        </div>
      {/if}
    </div>
    <div class="card stat">
      <div class="label">Running</div>
      <div class="big mono">{running.length} <span class="faint">/ {runs.length}</span></div>
      <div class="sub">{running.length ? `Last heartbeat ${fmtAgo(lastBeat)} · updates live` : 'No live runs'}</div>
    </div>
    <div class="card stat">
      <div class="label">Non-finite values</div>
      <div class="big mono" class:errc={nonfinite.length}>{nonfinite.length}</div>
      <div class="sub nowrap">
        {#if nonfinite.length}
          {#each nonfinite.slice(0, 2) as r (r.key)}<span
              class="chip chip-err nf"
              title="{r.name}: {r.nonfinite.join(', ')}"
              ><span class="trunc nfname">{r.name}:</span><span class="trunc tail nfmetric"
                ><span dir="ltr">{r.nonfinite[0]}</span></span
              ></span
            >{/each}
        {:else}No NaN or Inf logged{/if}
      </div>
    </div>
    <div class="card stat">
      <div class="label">Shown</div>
      <div class="big mono">{runKeys.length} <span class="faint">run{runKeys.length === 1 ? '' : 's'}</span></div>
      <div class="sub nowrap">
        {#if groupBy}
          <span class="trunc" title="Grouped by {groupBy}">Grouped by {groupBy}</span>
        {:else}
          {runs.length > MAX_LINES ? `First ${MAX_LINES} of ${runs.length}; group to see all` : 'One line per run'}
        {/if}
      </div>
    </div>
  </section>

  <section class="controls">
    <div class="legend">
      {#if seriesLabels.length > 1}
        <div class="seg showall" role="group" aria-label="Show series">
          <button aria-pressed={hidden.size === 0} title="Show every series" onclick={() => (hidden = new Set())}
            >All</button
          >
          <button
            aria-pressed={seriesLabels.every((l) => hidden.has(l))}
            title="Hide every series, then click chips to add them back"
            onclick={() => (hidden = new Set(seriesLabels))}>None</button
          >
        </div>
      {/if}
      {#if seriesLabels.length > LEGEND_MAX}
        <input
          class="input sm mono legendfind"
          placeholder="Filter series, e.g. lr=3e-4"
          aria-label="Filter series"
          bind:value={legendFind}
          onkeydown={(e) => e.key === 'Escape' && (legendFind = '')}
        />
        {#if legendFind.trim()}
          <span class="faint small legendcount">{legendMatching.length} of {seriesLabels.length}</span>
          <button
            class="btn btn-ghost sm"
            disabled={!legendMatching.length}
            title="Show only the series that match, hide the rest"
            onclick={() => (hidden = new Set(seriesLabels.filter((l) => !legendMatching.includes(l))))}
            >Only these</button
          >
        {/if}
      {/if}
      {#each legendItems as { s, i } (s.label)}
        <button
          class="chip legend-chip"
          class:off={hidden.has(s.label)}
          onclick={(e) => chipClick(e, s.label)}
          ondblclick={() => soloSeries(s.label)}
          onmouseenter={() => (highlight = s.label)}
          onmouseleave={() => (highlight = null)}
          title={`${s.runs.length > 1 ? s.runs.join('\n') : s.runs[0]}\n\nClick to hide · double-click or Alt-click to solo`}
        >
          <Marker index={i} color={colorOf(s.label, i)} />
          {@render seriesName(s.label, 'lab')}
          {#if s.n}<span class="faint">n={s.n}</span>{/if}
          <span class="mono" class:errc={s.nonfinite}>· {s.nonfinite ? 'NaN' : fmtV(s.last)}</span>
        </button>
      {/each}
      {#if seriesLabels.length > LEGEND_MAX && !legendFind.trim()}
        <button class="btn btn-ghost sm legendmore" onclick={() => (legendOpen = !legendOpen)}
          >{legendOpen ? 'Show fewer' : `+${seriesLabels.length - LEGEND_SHOWN} more`}</button
        >
      {/if}
    </div>
    <div class="knobrows">
      <div class="knobs">
        <select
          class="input sm groupsel"
          value={router.get('group') || (groupBy ?? 'none')}
          title={groupBy ? `group by ${groupBy}` : 'no grouping'}
          onchange={(e) => router.set({ group: (e.currentTarget as HTMLSelectElement).value })}
          aria-label="Group by"
        >
          <option value="none">No grouping</option>
          {#each [...new Set([...(groupBy ? [groupBy] : []), ...groupOptions])] as g (g)}<option value={g}
              >Group by {g}</option
            >{/each}
        </select>
        {#if groupBy}
          <select
            class="input sm"
            value={agg}
            onchange={(e) => router.set({ agg: (e.currentTarget as HTMLSelectElement).value })}
            aria-label="Band"
          >
            <option value="std">Mean ± std</option>
            <option value="sem">Mean ± sem</option>
            <option value="minmax">Mean · min–max</option>
            <option value="median">Median · min–max</option>
            <option value="none">Mean only</option>
          </select>
        {/if}
        <div class="seg" role="group" aria-label="X axis">
          {#each [['step', 'Step'], ['time', 'Wall time'], ['relative', 'Relative'], ['active', 'Active time']] as [k, label] (k)}
            <button aria-pressed={xKind === k} onclick={() => router.set({ x: k === 'step' ? null : k, zoom: null })}
              >{label}</button
            >
          {/each}
          <ScalarPicker
            metrics={xCandidates}
            value={xMetric ?? ''}
            label={xMetric ?? 'Scalar…'}
            pressed={xMetric !== null}
            ariaLabel="X axis scalar"
            title="Plot against another scalar, matched by step"
            onpick={(m) => router.set({ x: `metric:${m}`, zoom: null })}
          />
        </div>
        {#if xKind === 'time' && timeZone.pref !== LOCAL}
          <span
            class="faint small axiszone"
            class:mixed={axisZone.note === 'runs from different zones'}
            title={axisZone.note === 'runs from different zones'
              ? "These runs were recorded in different time zones, and one axis has one clock, so it is in UTC. Each run's own machine time is in its run details."
              : 'Wall times on this axis are written in this zone.'}
            >Axis: {axisZone.kit.name}{axisZone.note ? ` · ${axisZone.note}` : ''}</span
          >
        {/if}
      </div>
      <div class="knobs">
        <label class="smooth"
          >Smooth
          <input
            type="range"
            min="0"
            max="0.99"
            step="0.01"
            value={smoothing}
            oninput={(e) => setSmooth(Number((e.currentTarget as HTMLInputElement).value))}
          />
          <span class="mono">{smoothing.toFixed(2)}</span>
        </label>
        <label class="tg"
          ><button
            class="switch"
            role="switch"
            aria-checked={showRaw}
            aria-label="Show raw"
            onclick={() => router.set({ raw: showRaw ? '0' : null })}
          ></button>Raw</label
        >
        {#if hasRanges}
          <label class="tg" title="Shade the range around each curve: the group's band or the logged low/high bounds"
            ><button
              class="switch"
              role="switch"
              aria-checked={showBands}
              aria-label="Ranges"
              onclick={() => router.set({ bands: showBands ? '0' : null })}
            ></button>Ranges</label
          >
        {/if}
        <label class="tg" title="The full metric name under each small chart"
          ><button
            class="switch"
            role="switch"
            aria-checked={showNames}
            aria-label="Full names"
            onclick={() => router.set({ names: showNames ? '0' : null })}
          ></button>Full names</label
        >
        <label class="tg" title="A dot on each curve at the logged point under the cursor (or the pinned one)"
          ><button
            class="switch"
            role="switch"
            aria-checked={showDots}
            aria-label="Points"
            onclick={() => router.set({ dots: showDots ? '0' : null })}
          ></button>Points</label
        >
        {#if hasBaselines}
          <label class="tg" title="Dashed lines at the reference values set with add_scalar_baseline"
            ><button
              class="switch"
              role="switch"
              aria-checked={showBase}
              aria-label="Baseline"
              onclick={() => router.set({ base: showBase ? '0' : null })}
            ></button>Baseline</label
          >
        {/if}
        <label
          class="tg"
          title="Fit the y-axis to the 1st–99th percentile of the values, so a few spikes (such as a huge first loss) don't flatten the curves. Off: the axis fits every point."
          ><button
            class="switch"
            role="switch"
            aria-checked={robust}
            aria-label="Ignore outliers"
            onclick={() => router.set({ robust: robust ? '0' : null })}
          ></button>Ignore outliers</label
        >
        <label class="tg"
          ><button
            class="switch"
            role="switch"
            aria-checked={logY}
            aria-label="Log y"
            onclick={() => router.set({ log: logY ? null : '1' })}
          ></button>Log y</label
        >
        <label
          class="tg"
          class:off={xKind === 'time'}
          title={xKind === 'time'
            ? 'Wall time has no log scale; pick another x-axis'
            : 'Log scale for the x-axis. Points at x ≤ 0 (such as step 0) cannot be drawn and are left out.'}
          ><button
            class="switch"
            role="switch"
            aria-checked={logX}
            aria-label="Log x"
            disabled={xKind === 'time'}
            onclick={() => router.set({ logx: logXSet ? null : '1', zoom: null })}
          ></button>Log x</label
        >
        <label
          class="tg"
          title="Draw new points as runs log them. Off, or while you zoom, pin or hover a chart, an Update button appears instead."
          ><button class="switch" role="switch" aria-checked={live} aria-label="Live" onclick={() => setLive(!live)}
          ></button>Live</label
        >
      </div>
    </div>
  </section>

  <section class="focus" class:full bind:this={focusEl}>
    <div class="card main">
      <div class="tabs">
        <span class="metricpick">
          <ScalarPicker
            {metrics}
            value={focus}
            ariaLabel="Chart scalar"
            title="{focus} · pick any of the {metrics.length} scalars"
            onpick={(m) => router.set({ metric: m, zoom: null, cstat: null })}
          />
        </span>
        <button
          class="btn btn-ghost sm icon-btn prev"
          title="Previous scalar"
          aria-label="Previous scalar"
          disabled={focusIndex <= 0}
          onclick={() => stepMetric(-1)}><Icon name="chevron" size={14} /></button
        >
        <button
          class="btn btn-ghost sm icon-btn next"
          title="Next scalar"
          aria-label="Next scalar"
          disabled={focusIndex < 0 || focusIndex >= metrics.length - 1}
          onclick={() => stepMetric(1)}><Icon name="chevron" size={14} /></button
        >
        {#if focusIndex >= 0}<span class="count faint">{focusIndex + 1} / {metrics.length}</span>{/if}
        {#if lacking.length}<span class="note lacking" title={lackingTitle}
            >{lacking.length} of {runKeys.length}
            {router.list('sel').length ? 'selected' : 'shown'} run{runKeys.length === 1 ? '' : 's'}
            {lacking.length === 1 ? "doesn't" : "don't"} log this scalar</span
          >{:else}<span class="note"
            >{groupBy
              ? agg === 'std'
                ? 'mean ± std'
                : agg
              : 'Drag or Ctrl+wheel to zoom · Shift+drag to pan · double-click to reset'}</span
          >{/if}
        <!-- these take the hint's room in the fixed-height header, so neither the picker nor the plot move -->
        <span class="pills">
          {#if stale}<button
              class="btn sm newdata"
              title="New points were logged; draw them"
              onclick={update}
              transition:fade={{ duration: 150 }}>New data · Update</button
            >{/if}
          {#if zoom}<button
              class="btn sm resetzoom"
              onclick={() => router.set({ zoom: null })}
              transition:fade={{ duration: 150 }}>Reset zoom</button
            >{/if}
        </span>
        <span class="acts">
          <span class="spin" class:on={slow} role="status" aria-label={slow ? 'Loading' : undefined}></span>
          <button
            class="btn btn-ghost sm icon-btn"
            title="Add this chart to a report"
            aria-label="Add chart to a report"
            disabled={savingChart || !focusData}
            onclick={addChartToReport}><Icon name="bookmark" size={15} /></button
          >
          <button
            class="btn btn-ghost sm icon-btn"
            title={full ? 'Exit full screen (Esc)' : 'Full screen'}
            aria-label={full ? 'Exit full screen' : 'Full screen'}
            aria-pressed={full}
            onclick={toggleFull}><Icon name={full ? 'shrink' : 'expand'} size={15} /></button
          >
        </span>
      </div>
      <div class="plotwrap">
        <LineChart
          data={focusData}
          yFormat={focusTiming ? fmtSeconds : undefined}
          {smoothing}
          {showRaw}
          {showBands}
          {robust}
          {logY}
          {logX}
          {zoom}
          {hidden}
          {highlight}
          {colorOf}
          themeVersion={app.themeVersion}
          height={full ? Math.max(320, innerHeight - (alerts.length ? 190 : 120)) : 420}
          onCursor={(x, v) => {
            if (!pinned) {
              cursorX = x;
              cursorValues = v;
            }
          }}
          onPin={() => (pinned = !pinned)}
          onZoom={(r) => router.set({ zoom: r ? `${r[0]}~${r[1]}` : null })}
          {regions}
          markers={showDots}
          {pinned}
          baselines={showBase}
        />
      </div>
      {#if alerts.length}
        <div class="alerts" aria-label="Health alerts">
          <span class="label">Alerts</span>
          {#each shownAlerts.slice(0, 12) as a, i (i)}
            <button
              class="alert"
              class:err={a.alert.severity === 'error'}
              title="{a.name}{a.alert.rank ? ` · rank ${a.alert.rank}` : ''}: {a.alert.message}"
              onclick={() => showAlert(a)}
            >
              <Icon name="alert" size={13} />
              <span class="mono aname">{a.name}</span>
              <span class="amsg">{a.alert.message}</span>
              {#if a.alert.rank}<span class="mono faint keep">Rank {a.alert.rank}</span>{/if}
            </button>
          {/each}
          {#if shownAlerts.length > 12}<span class="faint">+{shownAlerts.length - 12} more</span>{/if}
          {#if hiddenAlerts}
            <button class="hiddenalerts faint" title="Switch these runs back on" onclick={showHiddenAlerts}
              >+{hiddenAlerts} in hidden runs</button
            >
          {/if}
        </div>
      {/if}
    </div>
    <aside class="card inspector">
      <div class="ih">
        <span class="label">Inspector</span><span class="faint"
          >{pinned ? 'Pinned · click chart to release' : 'Hover · click to pin'}</span
        >
      </div>
      <div class="ix mono">
        {#if xRead.prefix}<span class="keep">{xRead.prefix}</span>{/if}
        {#if xRead.name}<span class="trunc tail" title={xRead.name}><span dir="ltr">{xRead.name}</span></span>{/if}
        <span class="keep">{xRead.value}</span>
      </div>
      <div class="im">
        <span class="mono trunc tail" title={focus}><span dir="ltr">{focus}</span></span><span class="faint keep"
          >{lower ? 'Lowest first' : 'Highest first'}</span
        >
      </div>
      {#if leftOut}
        <p class="faint small leftout" role="note">
          {leftOut.toLocaleString()} point{leftOut === 1 ? '' : 's'} at x ≤ 0 not shown on the log x-axis
        </p>
      {/if}
      {#each inspector as v (v.label)}
        <div class="irow" class:hl={highlight === v.label}>
          <div class="itop">
            <Marker index={colorIndex.get(v.label) ?? v.series} color={colorOf(v.label, v.series)} />
            {@render seriesName(v.label, 'ilab')}
            <span class="mono ival keep">{fmtV(v.value)}</span>
            {#if groupBy && v.lo !== null && v.hi !== null && agg === 'std'}<span class="mono faint keep"
                >±{fmtV((v.hi - v.lo) / 2, 2)}</span
              >{:else if !groupBy && focusData?.series[v.series]?.band && v.lo !== null && v.hi !== null && Number.isFinite(v.lo) && Number.isFinite(v.hi)}<span
                class="mono faint keep">{fmtV(v.lo)} to {fmtV(v.hi)}</span
              >{/if}
          </div>
          <div class="bar"><span style="width:{v.frac * 100}%; background:{colorOf(v.label, v.series)}"></span></div>
        </div>
      {:else}
        <p class="faint hint">
          Hover a chart to inspect a step; click to pin it. Hover a legend chip to highlight a series, click it to hide,
          double-click (or Alt-click) to show it alone. All and None show or hide every series.
        </p>
      {/each}
      {#each baseRows as b (b.labels.join('\n'))}
        {@const color = b.series.length === 1 ? colorOf(b.labels[0], b.series[0]) : 'var(--muted)'}
        <div class="irow base" class:hl={highlight !== null && b.labels.includes(highlight)}>
          <div class="itop">
            <span class="dash" style="border-color:{color}"></span>
            <span class="ilab">Baseline</span>
            <span class="mono ival keep">{fmtV(b.value)}</span>
            {#if b.low !== undefined && b.high !== undefined}<span class="mono faint keep"
                >{fmtV(b.low)} to {fmtV(b.high)}</span
              >{/if}
          </div>
          <div class="mono faint trunc runs" title={b.labels.join(', ')}>{b.labels.join(', ')}</div>
        </div>
      {/each}
    </aside>
  </section>

  <section class="all">
    <div class="all-head">
      <h3>All scalars <span class="faint">Click one to bring it into focus</span></h3>
      <input
        class="input sm mono cfind"
        placeholder="Filter scalars (/regex/, !exclude)"
        aria-label="Filter scalars"
        value={metricFind}
        oninput={(e) => (
          (metricFindTyped = e.currentTarget.value),
          router.set({ cfind: e.currentTarget.value || null })
        )}
        onkeydown={(e) => e.key === 'Escape' && router.set({ cfind: null })}
      />
      {#if metricFind}<span class="faint small">{shownMetrics.length} of {metrics.length}</span>{/if}
      <span class="label">Grid</span>
      <label class="opt"
        ><span class="faint">Columns</span>
        <select
          class="input sm"
          aria-label="Chart columns"
          value={String(gridCols)}
          onchange={(e) => setGrid('ccols', e.currentTarget.value)}
        >
          <option value="0">Fit</option>
          {#each [1, 2, 3, 4, 5, 6] as n (n)}<option value={String(n)}>{n}</option>{/each}
        </select></label
      >
      <label class="opt"
        ><span class="faint">Rows</span>
        <select
          class="input sm"
          aria-label="Chart rows per page"
          value={String(gridRows)}
          onchange={(e) => setGrid('crows', e.currentTarget.value)}
        >
          {#each [1, 2, 3, 4, 6] as n (n)}<option value={String(n)}>{n}</option>{/each}
          <option value="0">All</option>
        </select></label
      >
      <button
        class="btn btn-ghost sm toggle"
        aria-pressed={selecting}
        disabled={!shownCharts.length}
        onclick={() => (selecting ? stopSelecting() : (selecting = true))}
        title="Tick charts to add them to a report or download them"
        ><Icon name="check" size={14} /> Select items</button
      >
      {#if sections.length > 1}
        <button
          class="btn btn-ghost sm"
          onclick={() => setFolded(Object.fromEntries(sections.map(([p]) => [p, false])))}>Expand all</button
        >
        <button class="btn btn-ghost sm" onclick={() => setFolded(Object.fromEntries(sections.map(([p]) => [p, true])))}
          >Collapse all</button
        >
      {/if}
    </div>
    {#if metricFind && !shownMetrics.length}<p class="faint">No scalar matches “{metricFind}”.</p>{/if}
    {#each sections as [prefix, list], si (prefix)}
      {@const open = sectionOpen(prefix, si)}
      {@const size = gridRows ? perRow * gridRows : list.length}
      {@const pageCount = Math.max(1, Math.ceil(list.length / size))}
      {@const page = Math.min(gridPages[prefix] ?? 0, pageCount - 1)}
      <div class="sect">
        <div class="sect-head">
          <button
            class="fold"
            aria-expanded={open}
            title={prefix}
            onclick={() => setFolded({ ...folded, [prefix]: open })}
          >
            <span class="chev" class:closed={!open}><Icon name="chevron" size={16} /></span>
            <span class="label trunc tail"><span dir="ltr">{prefix}</span></span>
            <span class="faint nchart">{list.length} chart{list.length === 1 ? '' : 's'}</span>
          </button>
          {#if open && pageCount > 1}
            <span class="pager">
              <button
                class="btn btn-ghost sm"
                aria-label="Previous charts of {prefix}"
                disabled={page === 0}
                onclick={() => (gridPages = { ...gridPages, [prefix]: page - 1 })}>‹</button
              >
              <span class="mono faint">{page + 1} / {pageCount}</span>
              <button
                class="btn btn-ghost sm"
                aria-label="Next charts of {prefix}"
                disabled={page >= pageCount - 1}
                onclick={() => (gridPages = { ...gridPages, [prefix]: page + 1 })}>›</button
              >
            </span>
          {/if}
        </div>
        {#if open}<div
            class="grid"
            bind:clientWidth={gridWidth}
            style={gridCols ? `grid-template-columns: repeat(${gridCols}, minmax(0, 1fr))` : ''}
          >
            {#each list.slice(page * size, page * size + size) as m (m)}
              <SmallChart
                metric={m}
                runs={runKeys}
                x={xKind}
                group={groupBy}
                {agg}
                {smoothing}
                {showRaw}
                {showBands}
                {robust}
                {logX}
                baselines={showBase}
                {hidden}
                {highlight}
                {colorOf}
                themeVersion={app.themeVersion}
                {tick}
                {changed}
                markers={showDots}
                pinX={pinned ? cursorX : null}
                fullName={showNames}
                timing={isTiming(m)}
                {selecting}
                selected={pickedSet.has(m)}
                onPick={(on) => pick(m, on)}
                onReport={() => savePicked(m)}
                onFocus={() => {
                  router.set({ metric: m, zoom: null, cstat: null });
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
              />
            {/each}
          </div>{/if}
      </div>
    {/each}
  </section>
{/if}

{#if selecting}
  <div class="selpad" aria-hidden="true"></div>
  <div class="selbar" role="toolbar" aria-label="Selected charts">
    {#if busy}
      <span class="busynote">{busy.what}: drawing {busy.done} of {busy.total}</span>
      <div
        class="busybar"
        role="progressbar"
        aria-label="Progress"
        aria-valuemin={0}
        aria-valuemax={busy.total}
        aria-valuenow={busy.done}
      >
        <span style="width:{(100 * busy.done) / busy.total}%"></span>
      </div>
      <button class="btn btn-ghost" onclick={() => pickAbort?.abort()}>Cancel</button>
    {:else}
      <span
        class:selcount={!pickError && picked.length}
        class:hint={!pickError && !picked.length}
        class:err={!!pickError}
        >{pickError ||
          (picked.length ? `${picked.length} selected` : 'Tick charts to add them to a report or download them')}</span
      >
      <span class="sep" aria-hidden="true"></span>
      <button
        class="btn btn-ghost"
        onclick={selectShown}
        disabled={allShownPicked}
        title="Tick every chart that matches the filter, in all sections and pages"
        >Select all shown ({shownCharts.length})</button
      >
      <button class="btn btn-ghost" disabled={!picked.length} onclick={downloadPicked}
        ><Icon name="download" size={15} /> Download {picked.length || ''} as .zip</button
      >
      <span class="sep" aria-hidden="true"></span>
      <button class="btn btn-primary" disabled={!picked.length} onclick={() => savePicked()}
        ><Icon name="bookmark" size={15} /> Add {picked.length || ''} to report</button
      >
      <button class="btn btn-ghost" title="Clear the selection and stop selecting" onclick={stopSelecting}>Done</button>
    {/if}
  </div>
{/if}

<style>
  .toggle[aria-pressed='true'] {
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .busybar {
    margin: 0 10px;
  }
  .busynote {
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  /* Long names shrink with an ellipsis (full text in the title attribute); values never do.
     Metric names add the global `.tail`, so they lose their start instead of their end. */
  .trunc {
    display: block;
  }
  .keep {
    flex: none;
    white-space: nowrap;
  }
  .sname {
    display: flex;
    gap: 0.35em;
    min-width: 0;
    flex: 0 1 auto;
  }
  .gkey,
  .gval {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .gkey {
    flex: 0 8 auto;
    min-width: 3.5em;
    max-width: 45%;
    color: var(--muted);
  }
  .gval {
    flex: 0 1 auto;
  }
  .sub .nfname {
    flex: 0 8 auto;
    min-width: 5em;
  }
  .sub .nfmetric {
    flex: 0 1 auto;
  }
  .groupsel {
    max-width: 260px;
  }
  .alerts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 10px 14px 12px;
    border-top: 1px solid var(--border);
  }
  .hiddenalerts {
    border: 0;
    background: none;
    font: inherit;
    font-size: 12px;
    padding: 2px 4px;
    cursor: pointer;
    text-decoration: underline dotted;
  }
  .alerts .label {
    margin-right: 4px;
  }
  .alert {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 0;
    border-radius: 8px;
    padding: 4px 9px;
    font-size: 12.5px;
    color: var(--warn);
    background: var(--warn-bg);
    max-width: 100%;
    min-width: 0;
    text-align: left;
  }
  .alert .aname,
  .alert .amsg {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* the run name gives way before the message does */
  .alert .aname {
    flex: 0 8 auto;
  }
  .alert .amsg {
    flex: 0 1 auto;
  }
  .alert.err {
    color: var(--err);
    background: var(--err-bg);
  }
  .alert .mono {
    font-weight: 600;
  }
  .errc {
    color: var(--err);
  }
  .stats {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 16px;
  }
  .stat {
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .lrow {
    display: flex;
    gap: 6px;
    align-items: baseline;
    min-width: 0;
  }
  .better {
    margin-left: auto;
    align-self: center;
    height: 22px;
    padding: 0 7px;
    font-size: 13px;
    font-weight: 600;
    color: var(--accent);
  }
  .stat .label .faint {
    text-transform: none;
    letter-spacing: 0;
    font-weight: 400;
  }
  .big {
    font-size: 28px;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .big .faint {
    font-size: 18px;
    font-weight: 400;
  }
  .sub {
    color: var(--muted);
    font-size: 13px;
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: wrap;
    min-height: 20px;
    min-width: 0;
  }
  .sub.nowrap {
    flex-wrap: nowrap;
  }
  .sub .nf {
    min-width: 0;
    max-width: 100%;
    flex: 0 1 auto;
  }
  .controls {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    justify-content: space-between;
  }
  .legend {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    min-width: 0;
  }
  .showall {
    align-self: center;
  }
  .legend-chip {
    height: 32px;
    padding: 0 12px;
    background: var(--panel);
    color: var(--text);
    font-size: 13.5px;
    box-shadow: var(--lift);
    max-width: 100%;
  }
  .small {
    font-size: 12px;
  }
  .legendfind {
    width: 220px;
    align-self: center;
  }
  .legendcount {
    align-self: center;
  }
  .legendmore {
    align-self: center;
  }
  .legend-chip.off {
    opacity: 0.4;
  }
  .legend-chip .lab {
    max-width: 220px;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .newdata {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent-soft) 85%, var(--panel));
    border-color: transparent;
    font-weight: 600;
  }
  .knobrows {
    display: flex;
    flex-direction: column;
    gap: 10px;
    width: 100%;
  }
  .knobs {
    display: flex;
    gap: 12px;
    align-items: center;
    flex-wrap: wrap;
  }
  .sm {
    height: 32px;
    font-size: 13px;
  }
  .smooth,
  .tg {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    color: var(--muted);
    font-size: 13.5px;
  }
  .tg.off {
    opacity: 0.5;
  }
  .leftout {
    margin: 0 0 6px;
  }
  .smooth input {
    width: 120px;
    accent-color: var(--accent);
  }
  .focus {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 330px;
    gap: 16px;
  }
  .main {
    padding: 12px 16px 8px;
    min-width: 0;
  }
  .tabs {
    display: flex;
    gap: 6px;
    align-items: center;
    flex-wrap: nowrap;
    margin-bottom: 6px;
  }
  /* the hint takes whatever room the metric picker leaves and truncates; the buttons never shrink */
  .note {
    flex: 1 1 0;
    min-width: 0;
    text-align: right;
    color: var(--faint);
    font-size: 12.5px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .note.lacking {
    color: var(--muted);
    cursor: help;
  }
  .acts {
    flex: none;
    display: inline-flex;
    gap: 8px;
    align-items: center;
  }
  .spin {
    flex: none;
    width: 12px;
    height: 12px;
    border-radius: 50%;
    border: 2px solid var(--border);
    border-top-color: var(--accent);
    visibility: hidden;
  }
  .spin.on {
    visibility: visible;
    animation: spin 0.8s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .metricpick {
    flex: 0 1 auto;
    min-width: 0;
    display: flex;
  }
  .metricpick :global(.picker) {
    min-width: 0;
  }
  .metricpick :global(.trigger) {
    width: auto;
    max-width: 560px;
    font-size: 13.5px;
    font-weight: 600;
  }
  .prev :global(svg) {
    transform: rotate(90deg);
  }
  .next :global(svg) {
    transform: rotate(-90deg);
  }
  .count {
    flex: none;
    font-size: 12px;
    font-variant-numeric: tabular-nums;
  }
  .pills {
    flex: none;
    display: inline-flex;
    gap: 6px;
  }
  .pills .btn {
    height: 28px;
    padding-block: 0;
  }
  .main > .tabs {
    height: 34px; /* fixed, so the pills and spinner coming and going never move the plot */
  }
  .resetzoom {
    background: var(--panel);
  }
  .inspector {
    padding: 14px 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-width: 0;
  }
  .ih {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    font-size: 12px;
  }
  .ix {
    display: flex;
    gap: 8px;
    align-items: baseline;
    min-width: 0;
    font-size: 19px;
    font-weight: 600;
  }
  .im {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    min-width: 0;
    font-size: 12.5px;
  }
  .irow {
    background: var(--panel-2);
    border-radius: 10px;
    padding: 8px 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
    border: 1px solid transparent;
    min-width: 0;
  }
  .irow.hl {
    border-color: var(--accent);
  }
  .irow.base {
    background: transparent;
    border: 1px dashed var(--border);
  }
  .irow.base.hl {
    border-color: var(--accent);
  }
  .dash {
    width: 14px;
    flex: none;
    border-top: 2px dashed;
  }
  .runs {
    font-size: 12px;
  }
  .itop {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13.5px;
    min-width: 0;
  }
  .ilab {
    flex: 1;
  }
  .ival {
    font-weight: 600;
  }
  .bar {
    height: 4px;
    background: var(--border);
    border-radius: 2px;
    overflow: hidden;
  }
  .bar span {
    display: block;
    height: 100%;
    border-radius: 2px;
  }
  .hint {
    font-size: 13px;
    margin-top: auto;
  }
  .all-head {
    display: flex;
    align-items: center;
    gap: 12px;
    flex-wrap: wrap;
    margin: 8px 0 10px;
  }
  .cfind {
    width: 220px;
  }
  .all-head .small {
    font-size: 12px;
  }
  .all-head h3 {
    margin: 0 auto 0 0;
  }
  .all h3 {
    font-size: 16px;
    font-weight: 650;
  }
  .opt {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
  }
  .opt select {
    height: 30px;
  }
  .sect-head {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .sect-head .label {
    min-width: 0;
  }
  .fold {
    display: flex;
    align-items: center;
    gap: 6px;
    border: 0;
    background: none;
    padding: 0;
    min-width: 0;
    text-align: left;
  }
  .fold .label {
    margin: 4px 0;
  }
  .nchart {
    flex: none;
    font-size: 12px;
  }
  .chev {
    display: inline-grid;
    color: var(--muted);
    transition: transform 0.15s;
  }
  .chev.closed {
    transform: rotate(-90deg);
  }
  .pager {
    margin-left: auto;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    flex: none;
  }
  .pager .btn {
    height: 26px;
    padding: 0 8px;
  }
  .icon-btn {
    height: 28px;
    width: 30px;
    padding: 0;
    display: inline-grid;
    place-items: center;
    flex: none;
  }
  .focus.full {
    position: fixed;
    inset: 0;
    z-index: 50;
    background: var(--bg);
    padding: 16px;
    overflow: auto;
    grid-template-columns: minmax(0, 1fr) 330px;
  }
  .all h3 .faint {
    font-size: 13px;
    font-weight: 400;
    margin-left: 8px;
  }
  .sect {
    margin-bottom: 14px;
    min-width: 0;
  }
  .sect .label {
    margin: 4px 2px 8px;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(330px, 1fr));
    gap: 14px;
  }
  @media (max-width: 1200px) {
    .stats {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
    .focus {
      grid-template-columns: minmax(0, 1fr);
    }
  }
  .axiszone {
    white-space: nowrap;
  }
  .axiszone.mixed::before {
    content: '';
    display: inline-block;
    width: 6px;
    height: 6px;
    margin-right: 6px;
    border-radius: 50%;
    background: var(--warn);
    vertical-align: middle;
  }
</style>
