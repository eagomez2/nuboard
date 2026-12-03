import type { Baseline } from './baselines';
import type { SavedQuery } from './queries';
import type { QueryField } from './querycomplete';
import { tableFromIPC } from 'apache-arrow';
import type { Board, BoardData, BoardListItem, Hypothesis } from './hypotheses';

export type Num = number | 'nan' | 'inf' | '-inf' | null;

export interface MetricSummary {
  last: Num;
  step: number;
  min: number | null;
  max: number | null;
  count: number;
  nonfinite: number;
}

export interface Alert {
  kind: 'nonfinite' | 'spike' | 'drop' | string;
  metric: string;
  rank: number;
  step: number;
  end_step?: number;
  severity: 'error' | 'warning' | string;
  message: string;
  value?: number;
  baseline?: number;
  count?: number;
}

export type FieldValue = string | number | boolean | string[];

export type FieldType = 'text' | 'number' | 'choice' | 'tags' | 'bool' | 'date' | 'link';

/** A typed property, defined per project in `<project>/fields.json`. */
export interface FieldDef {
  name: string;
  type: FieldType;
  options?: string[];
  unit?: string;
  description?: string;
}

export interface ReportInfo {
  project: string;
  name: string;
  title: string;
  updated: number;
}

export interface Collection {
  name: string;
  project: string;
  runs: string[];
  description?: string;
  created?: number;
  updated?: number;
}

export interface ArtifactFile {
  path: string;
  size: number;
  sha256?: string;
  mtime_ns?: number;
}

export interface ArtifactVersion {
  project: string;
  name: string;
  version: number;
  /** Total size of the files the manifest lists. */
  size: number;
  /** Number of files; the list itself comes page by page from `api.artifactFiles`. */
  file_count: number;
  producers: string[];
  consumers: string[];
  /** Hidden with Unlink; its folder is in `artifacts/.unlinked/` and can be restored. */
  unlinked?: boolean;
  /** Why the manifest could not be read, such as a half-written file; '' when it was. */
  problem?: string;
  manifest: {
    type?: string | null;
    metadata?: Record<string, unknown>;
    created?: number;
    producer_run?: string | null;
    reference?: string;
    root?: string;
    description?: string;
    created_by?: { user?: string | null; host?: string | null; command?: string | null };
  };
}

export interface RunBrief {
  key: string;
  id: string;
  project: string;
  path: string;
  name: string;
  status: 'running' | 'finished' | 'crashed' | 'killed' | 'lost' | string;
  created: number | null;
  started: number | null;
  ended: number | null;
  heartbeat: number | null;
  duration: number | null;
  config: Record<string, unknown>;
  tags: string[];
  notes: string;
  starred: boolean;
  archived: boolean;
  reviewed: boolean;
  group: string | null;
  summary: Record<string, MetricSummary>;
  metric_count: number;
  /** Media and text items logged; absent from catalogs built by older versions. */
  media_count?: number;
  /** Scalars that have a baseline set with `add_scalar_baseline`. */
  baselines?: string[];
  nonfinite: string[];
  commit: string | null;
  dirty: boolean;
  host: string | null;
  world_size: number;
  /** First segment of the system metric and timer names; absent from older catalogs. */
  prefixes?: { system: string; timing: string };
  fork: { run_id: string; step: number } | null;
  fields: Record<string, FieldValue>;
  collections: string[];
  alerts: Alert[];
  /** Helper jobs that log into the run, such as an evaluator (`init(..., job="eval")`). */
  jobs?: Job[];
  /** Each session's start, end and machine zone (`utc_offset`, `utc_offset_end`, `host`); absent from older catalogs. */
  sessions?: Record<string, any>[];
}

export interface Job {
  job: string;
  status: string;
  started: number | null;
  ended: number | null;
  heartbeat: number | null;
  error: string | null;
  host: string | null;
}

export interface QueryInfo {
  group_by: string | null;
  agg: string;
  order_by: string | null;
  descending: boolean;
  limit: number | null;
}

export interface RunsResponse {
  runs: RunBrief[];
  total: number;
  query: QueryInfo;
  error: string | null;
  metrics: string[];
  version: number;
  elapsed_ms: number;
}

export interface ProjectInfo {
  name: string;
  runs: number;
  views: string[];
}

export interface Info {
  name: string;
  version: string;
  root: string;
  root_display: string;
  projects: ProjectInfo[];
  /** Started with `--edit-artifacts`: versions can be added, unlinked and restored. */
  edit_artifacts?: boolean;
  /** Started with `--read-only-reports`: reports cannot be changed and nothing can be uploaded. */
  read_only_reports?: boolean;
  /** Started with `--read-only-hypotheses`: hypothesis boards cannot be changed. */
  read_only_hypotheses?: boolean;
  /** Started with `--read-only-directions`: directions (which way is better) cannot be saved. */
  lock_directions?: boolean;
  /** Size limits, in bytes, of files uploaded into a report. */
  upload_limits?: { image: number; text: number; audio?: number };
}

/** A file uploaded into a report, stored in `<project>/reports/files/`. */
export interface ReportUpload {
  /** Report-relative, such as `files/3f2a9c0d1e2b4a5f.png`. */
  path: string;
  kind: 'image' | 'text' | 'audio';
  size: number;
  name: string;
}

export interface RunDetail {
  run: RunBrief & { error: string | null; inputs: unknown[]; outputs: unknown[] };
  meta: Record<string, any>;
  files: string[];
  ranks: number[];
  media: Record<string, { kind: string; count: number }>;
  /** The run logged timers (`run.timer`): its details show a Timing tab. */
  timing?: boolean;
}

/** A per-step series of the Timing tab, downsampled; `lo`/`hi` span the ranks (or a bucket). */
export interface TimingSeries {
  x: number[];
  y: (number | null)[];
  lo: (number | null)[];
  hi: (number | null)[];
}

export interface TimingStats {
  calls: number;
  /** Mean duration per step, in seconds. */
  mean: number;
  p95: number;
  total: number;
  /** Share of the run's wall time (null when unknown). */
  share: number | null;
  steps: number;
}

export interface TimingRow extends TimingStats {
  name: string;
  key: string;
  parent: string | null;
  depth: number;
  /** Logged with `accumulate=True`: one summed point per step. */
  accumulated: boolean;
  series: TimingSeries;
}

export interface TimingSummary {
  prefix: string;
  ranks: number[];
  rank: number | null;
  wall: number;
  steps: number;
  sessions: { session: number; step: number; host?: string | null }[];
  timers: TimingRow[];
  untimed: { total: number; share: number | null; mean: number } | null;
  waiting: (TimingStats & { series: TimingSeries }) | null;
  findings: { kind: 'spike' | 'slow_rank'; message: string; step?: number; rank?: number; timer?: string }[];
}

export interface TimingSpan {
  name: string;
  /** Seconds from the step's first span start. */
  start: number;
  end: number;
  seconds: number;
  depth: number;
  accumulated: boolean;
  count: number;
}

export interface TimingSpans {
  step: number | null;
  prev: number | null;
  next: number | null;
  start: number | null;
  ranks: { rank: number; spans: TimingSpan[] }[];
}

export interface RunFile {
  path: string;
  size: number;
  mtime: number;
  kind: 'text' | 'image' | 'tensors' | 'other';
  internal: boolean;
}

export interface RunTree {
  files: RunFile[];
  count: number;
  bytes: number;
  truncated: boolean;
}

export type TensorEntry =
  | { path: string[]; kind: 'tensor'; shape: number[]; dtype: string; bytes: number | null }
  | { path: string[]; kind: 'value'; type: string; value: string | null };

export interface TensorInfo {
  format: string;
  entries: TensorEntry[];
  tensors: number;
  params: number;
  bytes: number;
  truncated: boolean;
  error: string | null;
}

export interface MediaItem {
  key: string;
  step: number;
  time: number;
  index?: number;
  kind: string;
  mime: string;
  caption?: string | null;
  sample_rate?: number;
  channels?: number;
  duration?: number | null;
  /** Point clouds: the number of points and whether they carry colors. */
  points?: number;
  colors?: boolean;
  /** Point clouds: axis names, when logged with `axes`. */
  axes?: string[];
  /** Distributions: the number of bins and of values. */
  bins?: number;
  count?: number;
  /** Waveforms: the WAV's length in the item's bytes, then `samples` float32 values per signal. */
  audio_bytes?: number;
  samples?: number;
  signals?: string[];
  range?: [number, number];
  /** Waveforms: labelled regions logged with the figure, `[start, end, label]` in seconds, by track. */
  regions?: Record<string, [number, number, string][]> | null;
  text?: string;
  /** Notes on sections of an audio item, added in the viewer. */
  notes?: AudioNote[];
}

export interface AudioNote {
  id: string;
  start: number;
  end: number;
  text: string;
}

export interface SeriesMeta {
  label: string;
  runs: string[];
  group: unknown;
  n?: number;
  /** Logged with `low` and `high`: `lo` and `hi` are those bounds, drawn as a band. */
  band?: boolean;
  /** Set with `add_scalar_baseline`; for a group, the mean over its runs that have one. */
  baseline?: Baseline | null;
  last: number | null;
  nonfinite: boolean;
  /** On a log x-axis: how many points at x <= 0 were left out (they cannot be drawn). */
  nonpositive?: number;
}

export interface Series extends SeriesMeta {
  x: Float64Array;
  y: Float64Array;
  lo: Float64Array;
  hi: Float64Array;
}

export interface ChartData {
  metric: string;
  xKind: string;
  series: Series[];
}

/** Disk use of one run folder, split by kind (bytes). */
export interface StorageRun {
  key: string;
  name: string;
  id: string;
  bytes: number;
  scalars: number;
  media: number;
  console: number;
  files: number;
  other: number;
}

export interface StorageProject {
  name: string;
  runs_bytes: number;
  artifacts_bytes: number;
  other_bytes: number;
  run_count: number;
  /** The largest runs; `rest` sums the others. */
  runs: StorageRun[];
  rest: { count: number; bytes: number };
}

export interface StorageArtifact {
  project: string;
  name: string;
  version: number;
  /** Bytes stored in the served folder (only the manifest for a reference). */
  bytes: number;
  reference: boolean;
  /** Size of the files a reference points to, stored elsewhere. */
  referenced: number;
  unlinked: boolean;
}

export interface StorageStatus {
  state: 'idle' | 'measuring' | 'paused';
  progress: { done?: number; total?: number; bytes?: number; seconds?: number };
  result: {
    measured_at: number;
    seconds: number;
    partial: boolean;
    projects: StorageProject[];
    artifacts: StorageArtifact[];
  } | null;
}

/** A save refused because the hypothesis changed elsewhere in the same fields (or was deleted). */
export class HypothesisConflict extends Error {
  constructor(
    message: string,
    /** The fields changed both here and elsewhere. */
    readonly fields: string[],
    /** The hypothesis as saved now, or null if it was deleted. */
    readonly current: Hypothesis | null,
  ) {
    super(message);
  }
}

/** POST to `/api/hypotheses`; a refusal throws an Error with the server's message. */
async function hypothesisPost<T>(body: Record<string, unknown>): Promise<T> {
  const res = await fetch('/api/hypotheses', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 401) location.reload();
  const out = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    conflict?: string[];
    current?: Hypothesis | null;
  };
  if (res.status === 409 && out.conflict)
    throw new HypothesisConflict(out.error ?? 'changed elsewhere', out.conflict, out.current ?? null);
  if (!res.ok) throw new Error(out.error ?? `${res.status}`);
  return out;
}

/** What `/api/reports` answers to a save: the new revision, or the report as it is now. */
export interface ReportSaved {
  saved?: string;
  deleted?: string | boolean;
  error?: string;
  rev?: string | null;
  /** True when the report changed (or was deleted) since `base_rev`; nothing was written. */
  conflict?: boolean;
  /** With `conflict`: the report's text now. */
  text?: string;
}

/** One column of rows from `/api/steps`: a run (index into `runs`) at a step, with its values. */
export interface StepRows {
  run: number;
  step: number;
  values: number[];
}

export interface StepCheckpoint {
  artifact: string;
  version: number | null;
  project: string;
  type: string | null;
  /** The step the version belongs to, or null when it cannot be told. */
  step: number | null;
  /** True when the version said its step; false when it was guessed from when it was made. */
  exact: boolean;
  /** The row step it goes with, or null. */
  row: number | null;
}

export interface StepsResult {
  metrics: string[];
  directions: ('min' | 'max')[];
  runs: { key: string; id: string; name: string; project: string; checkpoints: StepCheckpoint[] }[];
  /** How many runs log each scalar. */
  coverage: Record<string, number>;
  /** Runs left out: the scalars they never log, or none when the scalars never share a step. */
  unranked: { run: string; name: string; project: string; missing: string[] }[];
  /** Rows: run steps where every scalar was logged. */
  complete: number;
  /** Rows no other row beats on every scalar (at most 500 are sent). */
  front: StepRows[];
  front_count: number;
  /** A sample of the other rows, for the scatter plot. */
  others: StepRows[];
  others_count: number;
}

export interface SavedPick {
  id: string;
  project: string;
  /** The run's id, and its catalog key (null when the run is gone). */
  run: string;
  key: string | null;
  run_name: string;
  step: number;
  note: string;
  metrics: Record<string, number>;
  directions: Record<string, 'min' | 'max'>;
  /** `project_path`: where the artifact's project is, from the pick's own, when another; `project` its name here */
  checkpoint: { artifact: string; version: number | null; project?: string | null; project_path?: string } | null;
  created: number;
  edited?: number;
}

/** The columns of `/api/steps` as one object per row. */
function stepRows(cols: { run: number[]; step: number[]; values: number[][] }): StepRows[] {
  return cols.run.map((run, i) => ({ run, step: cols.step[i], values: cols.values.map((c) => c[i]) }));
}

async function picksPost(body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch('/api/picks', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const got = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(got.error ?? `${res.status}`);
  return got;
}

async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (res.status === 401) location.reload(); // signed out: the page asks for the token
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

const qs = (params: Record<string, string | number | null | undefined>) =>
  new URLSearchParams(
    Object.entries(params).filter(([, v]) => v !== null && v !== undefined && v !== '') as [string, string][],
  ).toString();

const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

/** POST to `/api/queries`; a refusal throws an Error with the server's message. */
async function queriesPost(body: Record<string, unknown>): Promise<SavedQuery[]> {
  const res = await fetch('/api/queries', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 401) location.reload();
  const out = (await res.json().catch(() => ({}))) as { queries?: SavedQuery[]; error?: string };
  if (!res.ok) throw new Error(out.error ?? `${res.status}`);
  return out.queries ?? [];
}

export const api = {
  info: () => json<Info>('/api/info'),
  /** Saved queries of the workspace (`queries.json` in its folder). */
  queries: async () => (await json<{ queries: SavedQuery[] }>('/api/queries')).queries,
  /** Save a query under a name (renaming it when it is saved already); returns the saved queries. */
  saveQuery: (name: string, query: string) => queriesPost({ add: { name, query } }),
  /** Delete a saved query; returns the saved queries. */
  deleteQuery: (query: string) => queriesPost({ delete: query }),
  /** Replace the saved queries with this list, in its order; returns them as saved. */
  replaceQueries: (queries: SavedQuery[]) => queriesPost({ replace: queries }),
  storage: (action?: 'start' | 'resume' | 'stop') =>
    json<StorageStatus>(
      '/api/storage',
      action
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) }
        : undefined,
    ),
  /** `rescan: false` skips the server's folder scan (a live update follows one that was just made). */
  runs: (q: string, project?: string | null, metrics?: string[] | null, rescan = true) =>
    json<RunsResponse>(
      `/api/runs?${qs({ q, project, metrics: metrics?.join(','), refresh: rescan ? undefined : '0' })}`,
    ),
  run: (key: string) => json<RunDetail>(`/api/runs/${encodeURIComponent(key)}`),
  /** A file of the run's `files/` folder as text: its first 2 MB, or its last with `tail`. */
  file: async (key: string, path: string, tail = false) => {
    const res = await fetch(`/api/runs/${encodeURIComponent(key)}/files/${path}${tail ? '?tail=1' : ''}`);
    return res.ok ? res.text() : null;
  },
  /** Every file of a run folder, with size, date and kind. */
  tree: (key: string) => json<RunTree>(`/api/runs/${encodeURIComponent(key)}/tree`),
  /** Any file of a run folder as text (first 2 MB); `truncated` when it is longer. */
  text: async (key: string, path: string): Promise<{ text: string; truncated: boolean } | null> => {
    const res = await fetch(`/api/runs/${encodeURIComponent(key)}/text/${encodePath(path)}`);
    return res.ok ? { text: await res.text(), truncated: res.headers.get('X-Truncated') === '1' } : null;
  },
  /** URL of a run file as is; with `download`, saved instead of shown. */
  rawUrl: (key: string, path: string, download = false) =>
    `/api/runs/${encodeURIComponent(key)}/raw/${encodePath(path)}${download ? '?download=1' : ''}`,
  /** The tensors in a checkpoint or array file, read from its headers. */
  inspect: (key: string, path: string) =>
    json<TensorInfo>(`/api/runs/${encodeURIComponent(key)}/inspect/${encodePath(path)}`),
  /**
   * Save annotations of runs. With `expect` (the values each run's editor started from), a run
   * whose values changed since is not saved and an `EditConflict` is thrown.
   */
  annotate: async (
    keys: string[],
    patch: Partial<Pick<RunBrief, 'starred' | 'archived' | 'reviewed' | 'notes' | 'tags'>> & {
      fields?: Record<string, FieldValue | null>;
    },
    expect?: Record<string, Expected>,
  ): Promise<{ updated: string[] }> => {
    const res = await fetch('/api/runs/annotate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(expect ? { keys, patch, expect } : { keys, patch }),
    });
    if (res.status === 401) location.reload();
    const text = await res.text();
    if (res.ok) return JSON.parse(text) as { updated: string[] };
    let body: { conflicts?: Record<string, Expected>; updated?: string[] } = {};
    try {
      body = JSON.parse(text) as typeof body;
    } catch {
      /* a plain-text refusal */
    }
    if (body.conflicts) throw new EditConflict(body.conflicts, body.updated ?? []);
    throw new Error(`${res.status} ${text}`);
  },
  /** Config keys whose value differs between the runs, with each run's value; unlike `RunBrief.config`, not cut to 64 values. */
  /** Which way is better per scalar or column, per project (`<project>/directions.json`). */
  directions: () => json<{ directions: Record<string, Record<string, 'min' | 'max'>> }>('/api/directions'),
  /**
   * Save one direction. `expect` is what the viewer last saw for it; when the project says
   * otherwise (someone changed it meanwhile) nothing is saved and a `DirectionConflict` is thrown.
   */
  saveDirection: async (
    project: string,
    name: string,
    direction: 'min' | 'max' | null,
    expect: 'min' | 'max' | null,
  ) => {
    const res = await fetch('/api/directions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project, name, direction, expect }),
    });
    const body = (await res.json().catch(() => ({}))) as {
      directions?: Record<string, 'min' | 'max'>;
      error?: string;
      current?: 'min' | 'max' | null;
    };
    if (res.status === 409 && body.current !== undefined) throw new DirectionConflict(body.current);
    if (!res.ok || !body.directions) throw new Error(body.error ?? `${res.status}`);
    return body.directions;
  },
  /** A project's Sweeps settings, shared by everyone in `<project>/sweeps.json`. */
  sweepSettings: (project: string) => json<{ hide: string }>(`/api/sweep-settings?${qs({ project })}`),
  saveSweepSettings: async (project: string, hide: string) => {
    const res = await fetch('/api/sweep-settings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ project, hide }),
    });
    const body = (await res.json().catch(() => ({}))) as { hide?: string; error?: string };
    if (!res.ok || body.hide === undefined) throw new Error(body.error ?? `${res.status}`);
    return body.hide;
  },
  /**
   * Score every step of `runs` where all of `metrics` were logged; `dirs` says which way is better.
   * `keep` (`key@step` rows) are always sent, even when the sample of other rows leaves them out.
   */
  async steps(
    runs: string[],
    metrics: string[],
    dirs: ('min' | 'max')[],
    signal?: AbortSignal,
    keep: string[] = [],
  ): Promise<StepsResult> {
    const q = new URLSearchParams({ runs: runs.join(',') });
    if (keep.length) q.set('keep', keep.join(','));
    metrics.forEach((m, i) => {
      q.append('m', m);
      q.append('d', dirs[i]);
    });
    type Cols = { run: number[]; step: number[]; values: number[][] };
    const raw = await json<Omit<StepsResult, 'front' | 'others'> & { front: Cols; others: Cols }>(`/api/steps?${q}`, {
      signal,
    });
    return { ...raw, front: stepRows(raw.front), others: stepRows(raw.others) };
  },
  /** The steps picked in every project, or in one. */
  picks: async (project?: string) =>
    (await json<{ picks: SavedPick[] }>(`/api/picks${project ? `?${qs({ project })}` : ''}`)).picks,
  /** Save a pick (with `id`: replace that one); returns it as saved. */
  savePick: async (project: string, pick: Partial<SavedPick> & { run: string; step: number }) =>
    (await picksPost({ project, pick })).pick as SavedPick,
  deletePick: (project: string, id: string) => picksPost({ project, delete: id }),
  /** Fields, config keys, custom fields and metrics for the query bar's suggestions (cached by the server). */
  queryFields: (project: string | null) =>
    json<{ version: number; fields: QueryField[] }>(`/api/query-fields?${qs({ project })}`),
  sweepKeys: (keys: string[]) =>
    json<{ keys: string[]; values: Record<string, Record<string, unknown>> }>(
      `/api/sweep-keys?runs=${keys.map(encodeURIComponent).join(',')}`,
    ),
  metrics: (keys: string[]) =>
    json<{ metrics: { name: string; runs: number }[] }>(`/api/metrics?runs=${keys.map(encodeURIComponent).join(',')}`),
  setAudioNotes: (key: string, item: string, notes: AudioNote[]) =>
    json<{ notes: AudioNote[] }>(`/api/runs/${encodeURIComponent(key)}/audio-notes`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item, notes }),
    }),
  media: (key: string) => json<{ items: MediaItem[] }>(`/api/runs/${encodeURIComponent(key)}/media`),
  timing: (key: string, rank: number | 'all') =>
    json<TimingSummary>(`/api/runs/${encodeURIComponent(key)}/timing?${qs({ rank: String(rank) })}`),
  timingSpans: (key: string, step: number | null) =>
    json<TimingSpans>(
      `/api/runs/${encodeURIComponent(key)}/timing/spans?${qs({ step: step === null ? null : String(step) })}`,
    ),
  alerts: (keys: string[]) =>
    json<{ alerts: Record<string, Alert[]> }>(`/api/alerts?runs=${keys.map(encodeURIComponent).join(',')}`),
  artifacts: (project?: string | null) => json<{ artifacts: ArtifactVersion[] }>(`/api/artifacts?${qs({ project })}`),
  /** URL of one file of an artifact version as is; with `download`, saved instead of shown. */
  artifactRawUrl: (a: ArtifactVersion, path: string, download = false) =>
    `/api/artifacts/raw?${qs({
      project: a.project,
      name: a.name,
      version: a.version,
      unlinked: a.unlinked ? '1' : null,
      path,
      download: download ? '1' : null,
    })}`,
  /** A page of a version's files; `find` keeps the paths that contain it, ignoring case. */
  artifactFiles: (a: ArtifactVersion, find: string, offset: number, limit = 1000) =>
    json<{ files: ArtifactFile[]; total: number; matched: number }>(
      `/api/artifacts/files?${qs({
        project: a.project,
        name: a.name,
        version: a.version,
        unlinked: a.unlinked ? '1' : null,
        find: find || null,
        offset,
        limit,
      })}`,
    ),
  /**
   * Check a path, add a version (from a path, or from a run's files with `promote`), or unlink
   * or restore versions (needs `--edit-artifacts`).
   */
  editArtifacts: <T>(op: 'check' | 'add' | 'promote' | 'unlink', body: Record<string, unknown>) =>
    fetch(`/api/artifacts/${op}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).then(async (res) => {
      const text = await res.text();
      try {
        return JSON.parse(text) as T & { error?: string };
      } catch {
        return { error: text || `${res.status}` } as T & { error?: string };
      }
    }),
  collections: (project?: string | null) => json<{ collections: Collection[] }>(`/api/collections?${qs({ project })}`),
  saveCollection: (body: { name: string; add?: string[]; remove?: string[]; project?: string; delete?: boolean }) =>
    json<{ collections: Collection[] }>('/api/collections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  /** The hypothesis boards of every project, or of one. */
  hypothesisBoards: (project?: string | null) =>
    json<{ boards: BoardListItem[] }>(`/api/hypothesis-boards?${qs({ project })}`),
  /** One hypothesis board of a project (the first one without `board`), with the runs and reports it refers to. */
  hypotheses: (project: string, board = '') => json<BoardData>(`/api/hypotheses?${qs({ project, board })}`),
  /**
   * Create or replace a hypothesis (a new one without `id`); errors carry the server's reason. With
   * `base` (the hypothesis as loaded), changes made elsewhere meanwhile are merged, and a change to
   * the same field throws a `HypothesisConflict` unless `force` is set.
   */
  saveHypothesis: (project: string, board: string, hypothesis: Hypothesis, base?: Hypothesis, force = false) =>
    hypothesisPost<{ hypothesis: Hypothesis }>({ project, board, hypothesis, base, force: force || undefined }),
  deleteHypothesis: (project: string, board: string, id: string) =>
    hypothesisPost<{ deleted: string }>({ project, board, delete: id }),
  /** Change a board's settings; a new board name creates the board. */
  saveBoard: (project: string, board: string, settings: Partial<Board>) =>
    hypothesisPost<{ board: Board }>({ project, board, settings }),
  deleteBoard: (project: string, board: string) =>
    hypothesisPost<{ existed: boolean }>({ project, board, delete_board: true }),
  mediaUrl: (key: string, index: number) => `/api/runs/${encodeURIComponent(key)}/media/${index}`,
  best: (keys: string[], metric: string, mode: 'min' | 'max') =>
    json<{ best: Record<string, { step: number; value: number }> }>(
      `/api/best?${qs({ runs: keys.join(','), metric, mode })}`,
    ),
  mediaRef: (project: string, ref: string) =>
    json<{ run: string; run_name: string; item: MediaItem }>(`/api/media/ref?${qs({ project, ref })}`),
  reports: (project?: string | null) => json<{ reports: ReportInfo[] }>(`/api/reports?${qs({ project })}`),
  report: (project: string, name: string) =>
    json<{ project: string; name: string; text: string; rev: string | null }>(
      `/api/reports/${project.split('/').map(encodeURIComponent).join('/')}/${encodeURIComponent(name)}`,
    ),
  reportExportUrl: (project: string, name: string) =>
    `/api/reports/${project.split('/').map(encodeURIComponent).join('/')}/${encodeURIComponent(name)}/export`,
  /** Save, append to, rename or delete a report. A save with `base_rev` is refused (`conflict`) if
   * the report changed since that revision; a 409 is answered, not thrown. */
  saveReport: async (body: {
    project: string;
    name: string;
    text?: string;
    append?: string;
    rename?: string;
    delete?: boolean;
    base_rev?: string | null;
  }): Promise<ReportSaved> => {
    const res = await fetch('/api/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 401) location.reload();
    if (res.status === 409) return (await res.json()) as ReportSaved;
    if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
    return (await res.json()) as ReportSaved;
  },
  saveSnapshot: (project: string, report: string, png: string) =>
    json<{ path?: string; error?: string }>('/api/reports/snapshot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, report, png }),
    }),
  /** URL of a report-local file such as `files/chart.png`. */
  /** Upload an image or text file into a report; the server checks its type from the bytes. */
  uploadReportFile: async (project: string, file: Blob, name: string, kind: 'image' | 'text' | 'audio') => {
    const res = await fetch(`/api/reports/upload?${qs({ project, name, kind })}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
    if (res.status === 401) location.reload();
    const body = await res.json().catch(() => ({ error: `${res.status} ${res.statusText}` }));
    if (!res.ok) throw new Error(body.error ?? `upload failed (${res.status})`);
    return body as ReportUpload;
  },
  reportFileUrl: (project: string, path: string) =>
    `/api/reports/${project.split('/').map(encodeURIComponent).join('/')}/${path}`,
  fields: (project: string) => json<{ fields: FieldDef[] }>(`/api/fields?${qs({ project })}`),
  saveFields: (project: string, fields: FieldDef[]) =>
    json<{ fields: FieldDef[] }>('/api/fields', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, fields }),
    }),
  /** Files pinned as tabs in run details, shared by everyone in `<project>/pins.json`. */
  pins: (project: string) => json<{ pins: string[] }>(`/api/pins?${qs({ project })}`),
  pin: (project: string, change: { add?: string; remove?: string }) =>
    fetch('/api/pins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project, ...change }),
    }).then(async (res) => {
      const body = (await res.json().catch(() => ({}))) as { pins?: string[]; error?: string };
      if (!res.ok || !body.pins) throw new Error(body.error ?? `${res.status}`);
      return body.pins;
    }),

  async chart(p: {
    runs: string[];
    metric: string;
    x: string;
    group?: string | null;
    agg?: string;
    points: number;
    xmin?: number | null;
    xmax?: number | null;
    /** A log x-axis: points spread evenly in log10(x), and x <= 0 left out. */
    logx?: boolean;
    signal?: AbortSignal;
  }): Promise<ChartData> {
    const url = `/api/scalars?${qs({
      runs: p.runs.join(','),
      metric: p.metric,
      x: p.x,
      group: p.group,
      agg: p.agg,
      points: p.points,
      xmin: p.xmin,
      xmax: p.xmax,
      logx: p.logx ? 1 : null,
    })}`;
    const res = await fetch(url, { signal: p.signal });
    if (!res.ok) throw new Error(await res.text());
    return decodeChart(new Uint8Array(await res.arrayBuffer()));
  },
};

/** Decode the Arrow IPC stream from /api/scalars into per-series typed arrays. */
export function decodeChart(bytes: Uint8Array): ChartData {
  const table = tableFromIPC(bytes);
  const meta = table.schema.metadata;
  const metas: SeriesMeta[] = JSON.parse(meta.get('series') ?? '[]');
  const col = (name: string) => table.getChild(name)?.toArray() as Float64Array;
  const sid = (table.getChild('series')?.toArray() as Int32Array) ?? new Int32Array();
  const [x, y, lo, hi] = [col('x'), col('y'), col('lo'), col('hi')];
  const series: Series[] = metas.map((m) => ({
    ...m,
    x: new Float64Array(),
    y: new Float64Array(),
    lo: new Float64Array(),
    hi: new Float64Array(),
  }));
  let start = 0;
  for (let i = 1; i <= sid.length; i++) {
    if (i === sid.length || sid[i] !== sid[start]) {
      const s = series[sid[start]];
      if (s) {
        s.x = x.slice(start, i);
        s.y = y.slice(start, i);
        s.lo = lo.slice(start, i);
        s.hi = hi.slice(start, i);
      }
      start = i;
    }
  }
  return { metric: meta.get('metric') ?? '', xKind: meta.get('x') ?? 'step', series };
}

export function num(v: Num | undefined): number | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  return v === 'nan' ? NaN : v === 'inf' ? Infinity : -Infinity;
}

/** What an edit started from: the notes text, and properties by name (null when unset). */
export interface Expected {
  notes?: string;
  fields?: Record<string, FieldValue | null>;
}

/** Runs whose values changed since an edit began; `current` holds them as they are now, by run key. */
export class EditConflict extends Error {
  constructor(
    public current: Record<string, Expected>,
    public updated: string[],
  ) {
    const n = Object.keys(current).length;
    super(`${n === 1 ? 'it was' : `${n} runs were`} changed by someone else since you started editing`);
  }
}

/** A direction changed in the project since the viewer read it; `current` is what it is now. */
export class DirectionConflict extends Error {
  constructor(public current: 'min' | 'max' | null) {
    super(
      `someone changed it meanwhile; it is now ${current === 'min' ? '↓ lower' : current === 'max' ? '↑ higher' : 'unset'}`,
    );
  }
}
