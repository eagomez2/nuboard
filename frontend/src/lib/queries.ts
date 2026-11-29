/**
 * Queries for the query bar: the saved ones (`queries.json` in the workspace folder, shared by
 * every browser on the server), the ones this browser applied last, and examples of useful
 * expressions to start from.
 */

import { prefs } from './router.svelte';

export interface SavedQuery {
  name: string;
  query: string;
}

/** Useful expressions, shown in Manage queries with what they do. */
export const EXAMPLES: (SavedQuery & { does: string })[] = [
  {
    name: 'Not crashed, newest first',
    query: 'where status != crashed order by started desc',
    does: 'Hides crashed runs and puts the last started on top.',
  },
  {
    name: 'Still running',
    query: 'status = running',
    does: 'Runs that are training now.',
  },
  {
    name: 'Need a look',
    query: 'alerts > 0 or status in (crashed, lost)',
    does: 'Runs with a health alert (NaN, a spike, a throughput drop) or that ended badly.',
  },
  {
    name: 'Best ten by loss',
    query: 'train/loss.min < 10 order by train/loss.min limit 10',
    does: 'The lowest minimum loss first. Change train/loss to a scalar you log.',
  },
  {
    name: 'Sweep, grouped by lr',
    query: 'where tags has "sweep" group by config.optim.lr agg mean±std',
    does: 'Tagged runs, one line per learning rate with a ± std band on Charts.',
  },
  {
    name: 'Two learning rates',
    query: 'config.lr in (1e-3, 3e-4)',
    does: 'A config value that is one of several. Use the dotted key from your config.',
  },
  {
    name: 'Name starts with',
    query: 'name ~ "^baseline"',
    does: 'A regular expression on the run name, whatever its case.',
  },
  {
    name: 'Not evaluated yet',
    query: 'not eval/acc exists',
    does: 'Runs that never logged eval/acc.',
  },
  {
    name: 'Shortlisted',
    query: 'collections has "shortlist"',
    does: 'Runs in a collection.',
  },
  {
    name: 'Long runs',
    query: 'duration > 3600 order by duration desc',
    does: 'Longer than an hour, the longest first.',
  },
];

const RECENT_KEY = 'query.recent';
const RECENT_MAX = 8;

/** The queries applied last in this browser, newest first. */
export function recentQueries(): string[] {
  const got = prefs.get<unknown>(RECENT_KEY, []);
  return Array.isArray(got) ? got.filter((q): q is string => typeof q === 'string' && !!q.trim()) : [];
}

/** Remember an applied query (moved to the front if it was there already). */
export function rememberQuery(query: string) {
  const q = query.trim();
  if (!q) return;
  prefs.set(RECENT_KEY, [q, ...recentQueries().filter((x) => x !== q)].slice(0, RECENT_MAX));
}

/** Forget the recent queries of this browser. */
export function forgetRecent() {
  prefs.set(RECENT_KEY, []);
}
