# Using the viewer

```bash
nuboard up ~/exp          # any folder: one run, one project, or many projects
```

The viewer is a single-page app served by a small local Starlette server. All
data stays on your machine. Every piece of view state (query, page, scalar,
x-axis, smoothing, zoom, selection, compared runs) is in the URL, so you can
bookmark a view, send the link to yourself on another machine, or save it as a
view file. Per-viewer preferences (theme, default smoothing) live in your
browser's local storage.

By default the viewer only answers on this machine (`127.0.0.1`). See
[Sharing on a network](#sharing-on-a-network) to open it to other machines.

![Runs page](../assets/runs-light.png#only-light){ .nb-shot }
![Runs page](../assets/runs-dark.png#only-dark){ .nb-shot }

## Header

- **Folder chip**: the served folder; click it to go back to all runs. A long
  path is shortened at its start, so the folder's own name stays visible.
- **Query bar** (<kbd>Ctrl</kbd>/<kbd>⌘</kbd>+<kbd>K</kbd>): filters,
  groups and orders runs everywhere in the app. See the
  [query language](../reference/query.md). As you type, a list suggests
  what can come next at the caret: field names, operators, the values runs
  hold (statuses, tags, config values), keywords and a scalar's statistics.
  <kbd>Tab</kbd> inserts the highlighted one; <kbd>↑</kbd>/<kbd>↓</kbd>
  choose one, and <kbd>Enter</kbd> then inserts it; otherwise <kbd>Enter</kbd>
  runs the query. <kbd>Esc</kbd> closes the list. The suggestions are read
  once when the bar gains focus, so live run updates never change the list
  while you type. The **▾** button at its end opens
  **Saved** queries and the queries **Recent in this browser**; click one to
  apply it. **Save this query…** names the query in the bar and writes it to
  `queries.json` in the served folder, so every browser on the server sees it
  and you can commit it. The **×** on a saved query deletes it, after asking.
  **Manage queries…** opens all of them in one dialog: rename or edit them,
  drag one by its grip to change the order of the menu (or focus the grip
  and press <kbd>↑</kbd>/<kbd>↓</kbd>), remove them, or start from one of
  the **Examples**, shown four at a time (**Use** puts it in the bar, **Add
  to mine** adds it to the list). A link there opens the
  [query language](../reference/query.md) page. **Save** checks every query and refuses one that does not
  parse, naming it; nothing is written until then.
  Recent queries stay in this browser only; **Clear** forgets them.
- **Time zone chip** (the clock button): **Local time** by default, which shows times as they
  always have been, in your computer's zone. Optionally, pick another zone to
  show every date and time in. See [Time zones](#time-zones).
- **Theme toggle**: light and dark themes; the default follows your system.
- **About** (the small ⓘ at the bottom of the side bar): the version, the
  copyright, the license and a link to this documentation.

## Filter boxes

Every box that narrows a list by text follows the same rule, so the same text
means the same thing on every page:

- Plain text matches part of the text, ignoring case: `loss`, `lr3e-4`.
- Words separated by spaces must all match: `val loss`.
- A leading `!` leaves out what matches: `acc !per_class`, `#sweep !crashed`.
- Text in slashes is a regular expression: `/^train\//`, `/(min|max)$/`. Text
  in slashes as a whole is one expression, spaces included.

| Box | Matches | Also |
| --- | --- | --- |
| Runs page filter, Hypotheses run pickers | a run's name, id, status, project, tags (`seeds` or `#seeds`) and notes | |
| Scalar pickers (the scalar menus on Runs, Sweeps, Media, Hypotheses, Shortlist, and the focused chart's scalar menu on Charts) | the scalar's name | ↑ ↓ and Enter pick, Esc closes |
| Charts **Filter scalars** | the scalar's name | |
| Charts legend filter | a series' label, its runs' names and their settings, such as `lr=3e-4` | |
| Media **Filter keys** | the media key | |
| Compare **All settings**, Sweeps **Parameters** | the setting's key | in Compare, **.\*** and **Values** buttons (see [Run details and compare](#run-details-and-compare)) |

**Filter scalars** and **Filter keys** once read each word as a regular expression without slashes. A link or saved view from then (its URL has `cfind` or `mfind`) is converted when opened: each word that uses a regular expression character is put in slashes (`^train/` becomes `/^train//`), so it shows the same scalars or keys.

## Runs page

- **Workspace** (left): every project found under the folder, with run counts,
  its collections and its saved views. **Save current view…** writes the
  current URL state to `<project>/views/<name>.json`, which you can commit.
  Click a view to open it. The **×** that appears on hover deletes a view or
  a collection, after asking; the runs themselves are not touched. The button
  beside **Workspace** (or `[`) folds the list into a thin bar, which is
  remembered in this browser.
- **Table**: status, star, name and folder (with the run's collections and its
  tags as colored pills; a tag keeps its color everywhere), the config keys
  that differ between the listed runs, a result column, start time, duration, reviewed mark and
  notes. Pick the result scalar in the toolbar and switch between **Min**,
  **Max** and **Last** of each run's history (`res` in the URL). The **↑** /
  **↓** button next to the scalar says which way is better (see
  [Which way is better](#which-way-is-better)); sorting by the result starts
  with the best runs, and the header says it in words ("lower is better"). Click a column
  header to sort; the arrow after a header name only marks the sort order. The list is virtualized, so thousands of runs scroll
  smoothly.
- **Filter box**: narrows the runs by name, id, status, project, tags and
  notes, such as `#sweep !crashed` (see [Filter boxes](#filter-boxes); kept in
  the URL as `find`).
- **Selection**: tick runs to **Star**, **Archive**, **Mark reviewed**,
  edit their **Tags**, **Properties** or **Collection**, open them in
  **Charts**, **Media**, **Sweeps**, **Shortlist** or **Timeline**, or
  **Compare** up to eight of them
  (the button reads **Details** with one run ticked, and opens its details).
  These actions sit in a bar that floats at the bottom of the window once a
  run is ticked, so the table never moves; the first six are icons, named
  when you hover them, and the × clears the selection. Those five pages then
  show a **Showing N selected runs** banner with buttons to the other pages,
  which keep the selection, and **Show all**, which goes back to the query
  result; **Clear selection** ends it too.
- **Alerts**: a warning badge next to a run name counts its
  [health alerts](alerts.md). Hover it to read them; click it to open the
  run's chart.
- **Columns**: add columns for any scalar (last value), any config key, or
  a [property](#properties). The chosen columns are part of the URL.
- **Notes**: click a notes cell to edit it in place.
- Stars, notes, review marks, archive flags, tags edited in the viewer and
  property values are written to
  the run's own `annotations.json`, so they move with the run folder.
  Archived runs are hidden unless **Show archived** is on. To delete runs,
  use [`nuboard rm`](../reference/cli.md#rm).

### Tags

Tags start as the ones passed to `nb.init(tags=...)` and can be changed in
the viewer at any time:

- In a run's details, the tag button next to its tags opens an editor: × removes
  a tag, and typing a name and pressing Enter adds one (tags used by other runs
  are suggested). **Done** or Esc closes it.
- To change many runs at once, select them and press **Tags**. **Add** takes
  tags separated by commas or spaces, and **Remove** lists the selected runs'
  tags to pick from. Each run keeps its other tags.

Once a run's tags are edited in the viewer, the edited list replaces the
logged one, so a tag set in `nb.init` can be removed too. The logged tags stay
in `run.json` as they were; the edited list is kept in `annotations.json`.

### Properties

Properties are typed values you set on runs, such as a dataset, a verdict,
an owner or a link to a paper. A property is defined once per project, with a
type: text, number (with an optional unit), choice, tags, yes/no, date or
link. Each run then has its own value, checked against that type.

1. **Define one**: open **Columns** and press **New property…**, or press
   **Add property** in a run's **Properties** tab. Pick the name, the type,
   the options of a choice or tags property, and an optional description.
   From **Columns** the property is shown as a column right away, marked ✎.
2. **Set it on one run**: click a cell in its ✎ column (Enter saves, Esc
   cancels, an empty value clears it), or edit it in the run's
   **Properties** tab.
3. **Set it on many runs**: select them and press **Properties**. Pick the
   property, then its value, with a control that fits the type: buttons for a
   choice or yes/no, pills for tags, a date picker for a date. A name that is
   not defined yet is defined first.

**Columns** lists every property of the listed projects, to show or hide.
Values written without a definition, such as with `Run.set_field` from
Python, are marked **Untyped**; in a run's **Properties** tab, **Untyped ·
define** gives such a property a type.

Properties work in queries (`verdict = "keep"`, `score > 3`,
`topics has "augmentation"`) and as sweep parameters. From Python, read them
as `run.fields` and write them with `run.set_field("verdict", "keep")` in the
[analysis API](analysis.md).

### Collections

A collection is a named, hand-picked set of runs, such as a shortlist or the
runs behind a paper figure. Select runs and press **Collection**;
type an existing name to add to it. Collections are listed under their
project in the workspace; click one to filter to it (the query becomes
`collections has "shortlist"`), or hover it and press × to delete it (the
runs are not touched).

Each collection is a small JSON file, `<project>/collections/<name>.json`,
listing run ids, so it can be committed and survives moving the folder.

### Run details and compare

Click a run name to open its details above the table, with the run's tags
under its name (editable, see [Tags](#tags)): every setting (config,
git commit, host, Python, GPUs, world size, fork origin, artifacts used and
produced, last value of every scalar) and the run's files. A crashed
run shows its traceback.

**Console** shows what the script printed, captured into `files/output.log`
by [`capture_console`](../api/init.md#console-output). It opens at the end,
like a terminal, shows the last 2 MB of a longer log, redraws progress bars
on one line and draws color codes as colors (the 16 terminal colors follow
the light or dark theme; 256-color and true-color codes, bold, dim, italic
and underline are drawn too). **Raw** shows the text as stored, with each
escape character as `␛`. The file itself keeps the codes, so `less -R` in a
terminal shows the same colors.

**Files** lists everything in the run folder as a tree, with how many files
each folder holds and their size; `files/` (what `init` and
[`add_file`](../api/add_file.md) save, such as `config.yaml`, `git.patch`
and `command.txt`) starts open, other folders start folded. The tree is
about 12 rows tall and scrolls on its own; drag its corner to make it
taller. A long name loses its middle, so its end stays readable, and the
full path shows on hover. NuBoard's own data files (`run.json`,
`data.parquet`, event logs) are hidden until **NuBoard data** is switched
on. Pick a file to see it below the tree: text files are shown (diffed side
by side between two runs), images are drawn, and every file has a download
link. A text file with color codes or progress bars, such as a log, is
drawn like **Console**, with the same **Raw** switch, and diffed by its
visible text only.
**Full screen** shows a text file taller than its 520 px box on the whole
screen, scrolling inside; **Exit full screen** or Esc brings it back. A diff
keeps its **Only changes** switch and run menus there. A file that fits has no
button. While a run is running, its
open text file is read again as the run reports in, so a file it is still
writing grows in place: the scroll stays where you left it, and follows new
lines only when you are at the end.
Checkpoints (`.pt`, `.pth`, `.ckpt`, `.bin`, `.safetensors`, `.npy`,
`.npz`) list their keys as a tree with each tensor's shape, dtype and size,
and the total parameter count; with two runs the keys are diffed. Reading a
checkpoint needs no PyTorch and never runs code stored in it, and a file
that is cut off or malformed shows what could be read and why the rest
could not.

**Pins** turn files into tabs of their own, next to **Files**. The pin
button on a file (shown on hover) pins its path. A filter with `*` or `?`
is a pattern over whole paths (`*` within a folder, `**` across folders),
and **Pin pattern** pins it: `checkpoints/*/best_*.pth` shows each run's
own best checkpoint, newest first with a menu for the others, so runs whose
file names differ are still compared side by side. Pins are saved in
`<project>/pins.json`, so everyone viewing that data folder sees the same
tabs, in every run of the project; a pin only shows as a tab where a run has
a file it names. **Unpin** in a pinned tab, or the pin button in the tree,
removes it.

For a single run there are more tabs:

- **Notes**: Markdown notes for the run, with a preview. Notes can use
  headings, lists, tables, links and code, and embed any logged item with
  the same `![caption](media:<run id>/<key>@<step>)` line as a
  [report](reports.md). The runs table shows the first line; a note of more
  than one line opens here when clicked.
- **Properties**: the run's [properties](#properties). **Add property** defines one for
  the whole project, with a type picked from a menu: text, number (with an optional unit),
  choice, tags, yes/no, date or link. A choice is picked from a menu and tags
  are toggled as colored pills; neither accepts a value outside its options,
  which are added on purpose with **New option…** or **+ Option**. Numbers,
  dates and links are checked before saving, and the server rejects values
  that do not fit (from the table, the API or `Run.set_field` too). The bin
  button removes a property: its definition and its value on every run of the
  project. Values are saved in each run's `annotations.json`, so they show up
  as columns and work in queries (`verdict = "keep"`,
  `topics has "augmentation"`). Definitions are kept in
  `<project>/fields.json`.
- **Timing** (only for a run with [timers](../api/timer.md)): where the run's
  time went. A line on top gives the share of the run's wall time that timers
  covered, the steps and the ranks, then a few findings, such as a step that
  took over three times its timer's median, or a rank that was the slowest in
  most steps; click a finding to show that step or every rank. The table lists
  each timer with its **Calls** (`1.04M` for a million), **Mean/step**, **p95**,
  **Total**, **Share** of the run and a line of its duration per step (hover for
  the value, click to show that step below; dashed lines mark resumed
  sessions). A timer whose spans fall inside another's is indented under it;
  `summed` marks an `accumulate=True` timer. Two more rows say how long ranks
  waited for each other and how much time no timer covered. Click a row for a
  full chart of that timer, and **Open in Charts** to compare it across runs.
  **Timeline** draws one step with a lane per rank: each span where it ran,
  summed timers as a thin strip (they have no position in time), and the time a
  rank waited for the others hatched; `‹ ›` moves between steps. **Ranks**
  switches between rank 0 and all ranks (per step the mean, shaded from the
  fastest to the slowest rank) or a single rank. Kept in the URL as `trank`
  and `tstep`.

The first five tabs show in the row; the rest are in the **⋮** menu at its
end (the open tab always shows), so the row and the settings filter stay on
one line on a laptop screen. The same menu has **Charts**, **Media**,
**Sweeps**, **Shortlist** and **Timeline**, which open those pages with only the
run (or the compared runs), as the selection bar does, without ticking checkboxes.

With two to eight runs selected, **Compare** shows the same tabs side by side:
**All settings** has a column per run and highlights rows where any run
differs. **Files** and pinned tabs show a line diff between two of the
runs. With more than two, pick which two from the **Diff … against …** run
pickers, which show the end of each run's id, its status, start time and tags,
so runs with the same name can be told apart, and filter like every
[filter box](#filter-boxes). **Only changes** hides
identical rows and lines.

The filter box above **All settings** narrows its rows by key, together with
**Only changes**, and shows how many keys are left (`12 of 340 keys`). It follows
the [shared rule](#filter-boxes):

- Plain text matches part of a key, ignoring case: `edge.min`, `lr`.
- Text in slashes is a regular expression: `/^config\.generator\..*\.(min|max)$/`.
  The **.\*** button makes every term one. An invalid pattern turns the box
  red and leaves the list as it is.
- A leading `!` excludes keys, and terms separated by spaces must all match:
  `generator !debug`.
- **Values** also matches the values, to find which keys are set to `adamw`.

Matches are highlighted in the keys. `/` focuses the box and `Esc` clears it.
The filter is kept in the URL (`sfind=`), so it survives a reload and can be
shared.

## Charts page

![Charts page](../assets/charts-light.png#only-light){ .nb-shot }
![Charts page](../assets/charts-dark.png#only-dark){ .nb-shot }

The Charts page plots the selected runs (from **Charts** in the selection
bar) or, if none are selected, the newest 60 runs matching the query (group
them to see all).

- **Focused chart**: the menu at the top left shows the scalar it plots.
  Click it and type to search all the scalars (`/regex/` and `!exclude`
  work), or step through them with the ‹ › buttons next to it; the counter
  shows where you are (`30 / 54`). It opens on a scalar the newest run
  logged, preferring a loss that most of the shown runs logged, so the latest
  runs are on the first chart even when older ones used other names.
- **Runs without the scalar**: a run that never logged the focused scalar has
  no line on it. The chart's header then says so ("4 of 10 shown runs don't
  log this scalar", or "selected runs" when you picked them), and hovering that note names them.
- **Summary cards**: the best last value of the focused scalar, **Best**
  with a ↓ / ↑ button for whether lower or higher is better (`cstat` in the
  URL, starting as on the Runs page and remembered per scalar), running runs and last
  heartbeat, runs with NaN/Inf values, and how many runs are shown.
- **Grouping**: `group by config.optim.lr` in the query (or the **Group by**
  menu) draws one line per group with a band: mean ± std (default), mean ± sem,
  mean with min–max, or median with min–max (`agg` in the query, or the band
  menu). Runs are interpolated onto a shared x grid on the server before
  aggregating, so runs with different logging steps combine correctly.
  Without grouping, each run is one line (up to 60; group to see more).
- **Logged ranges**: a scalar logged with `low` and `high` (see
  [`add_scalar`](../api/add_scalar.md)) is drawn with a shaded band around
  each run's line, smoothed along with it, and the inspector shows the range
  after the value. When runs are grouped, the band is the spread across runs
  instead. The **Ranges** switch (shown when a chart has bands) hides every
  band when they clutter the chart; it is kept in the URL as `bands=0`.
- **Baselines**: a scalar with a reference value set with
  [`add_scalar_baseline`](../api/add_scalar_baseline.md) shows it as a dashed
  horizontal line, with a light band for its range. Runs with the same
  baseline (to 6 significant digits) share one gray line; a baseline only one
  run has is dashed in that run's color. Hiding a run hides its baseline, and
  highlighting a run highlights its baseline. Grouped charts draw the mean
  baseline of each group. The inspector lists each baseline with the runs it
  belongs to, the y-axis keeps every baseline in view, and the **Baseline**
  switch (shown when a run has one) turns them off.
- **Legend chips**: hover to highlight a series, click to hide it, and
  double-click (or Alt-click) to show only that series; soloing it again shows
  them all. **All** and **None** before the chips show or hide every series, so
  you can start from None and click the few you want. Each series has a color
  and a marker shape, so series stay distinguishable without color. With more
  than 12 series, the first 10 chips show with **+N more**, and a filter box
  finds series by run name or setting (`lr=3e-4`, `!s3`; see
  [Filter boxes](#filter-boxes)); **Only these** then hides every series that
  does not match.
- **X axis**: step, wall time, relative time since the run started, or active
  time (relative time with pauses longer than five minutes removed).
  **Scalar…**, the last choice of the same group, opens the searchable scalar
  list to plot against any other scalar instead, such as `train/tokens` or
  `epoch`; counter-like scalars are listed first, and the button then shows
  the scalar's name. The x
  scalar is matched to each point by step (interpolated when the two were
  logged at different steps), and zooming works as usual when the x scalar
  only grows. The choice is kept in the URL as `x=metric:<name>`.
- **Display row**: Smooth and the Raw, Ranges, Points, Baseline, Ignore
  outliers, Log y and Log x switches sit on their own row under the grouping
  and x-axis controls.
- **Smoothing**: debiased exponential moving average (as in TensorBoard). With
  **Raw** on, the unsmoothed data is drawn faintly behind the smoothed line.
- **Points**: a dot on each curve at the logged point under the cursor, so
  you can see where the real data points are (as in TensorBoard). When the
  cursor is pinned (click the chart), the dots stay. Kept in the URL as
  `dots=0` when off.
- **Ignore outliers** (TensorBoard's "Ignore outliers in chart scaling"):
  fits the y-axis to the 1st–99th percentile of the values, so a few spikes
  (such as a huge loss at step 0) do not flatten every curve. Off, the axis
  fits every point. **Log y** switches to a log scale.
- **Log x** puts the x-axis on a log scale (`logx=1`), for every x-axis but
  wall time. Points at x ≤ 0, such as step 0, cannot be drawn there and are
  left out; the inspector says how many. The server spreads the points evenly
  in log10(x), filling the first decades from the finer zoom levels, so
  there are about as many points per pixel at step 10 as at step 100,000.
  Zoom, pan, the cursor and pinned points all work in log space.
- **Zoom and pan**: drag across a chart to zoom into a range. Over the
  focused chart, **Ctrl** (**⌘** on a Mac) + scroll, or a trackpad pinch,
  zooms in and out around the cursor, also past the ends of the data, with
  the y-axis fitted to what is in view. **Alt** + scroll zooms both axes, as
  in TensorBoard. **Shift** + drag pans in any direction, and **Shift** +
  scroll pans along x. The server sends a finer resolution for the x range
  (from the precomputed zoom levels in `data.parquet`, or from the raw log
  for live runs) once you stop, with some data on each side so smoothing
  does not restart at the edge; the view stays where you left it while it
  loads. Double-click, or **Reset zoom**, to reset.
- **Inspector**: hover a chart to see every series' value at that step,
  sorted lowest or highest first as the summary card's ↓ / ↑ says, with
  ± std for grouped series. Click to pin the step.
  Without hovering it shows the latest values of the series shown (in the
  zoomed range).
- **Linked crosshair**: hovering any chart moves the crosshair on all of them.
- **Full screen**: the corner button above the focused chart (or Esc to
  leave) fills the screen with the chart and the inspector.
- **Add to a report**: the bookmark button above the focused chart saves it
  into a [report](reports.md), as it is shown: runs, grouping, smoothing,
  zoom and hidden series. The report draws it live and keeps a PNG copy for
  exports.
- **Select items**: the button above All scalars adds a checkbox to every
  small chart. The bar at the bottom then works on what you ticked, as on the
  Media page: **Select all shown** ticks every chart the scalar filter leaves
  (all pages, folded sections too), **Done** clears the selection and removes the checkboxes, **Add N to report** adds them to a
  [report](reports.md) in the order you ticked them, and **Download N as
  .zip** saves each as a PNG named after its scalar (`train/loss` becomes
  `train_loss.png`). Each chart is drawn as the grid shows it: runs,
  grouping, x axis, smoothing and hidden series, without zoom or log y.
- **All scalars**: a small chart per scalar, grouped by prefix (`train/`,
  `eval/`, `perf/`…). Small charts load as you scroll. Click a title to bring
  the scalar into focus. Hovering a small chart shows each run's value at the
  cursor, largest first (up to eight, then "+N more"). While the main chart is
  pinned, every small chart draws a dashed line at that step with a dot on
  each curve, and hovering one shows its values there. The full scalar name
  is written under each chart; **Full names** in the display row turns that
  off (`names=0`). **Grid** sets the charts per row (fit to width, or 1
  to 6) and the rows per section (1 to 6, or all); a section with more charts
  gets a pager. Both are remembered and kept in the URL (`ccols`, `crows`).
  **Filter scalars** matches words, `/regex/` (`/^train\//`, `/loss|acc/`) and `!word` to leave scalars out (`acc !per_class`; see [Filter boxes](#filter-boxes)). It shows only the matching charts and is kept in the URL as `cfilter`. The run's own scalars come last and start
  folded: **system** (system metrics) and then **timing** ([timers](../api/timer.md),
  drawn with durations such as `1.2 s` or `3m 05s` on the y axis and in the
  inspector, lower being better). Runs that renamed these prefixes with
  `init(system_prefix=..., timing_prefix=...)` are handled the same way.
- A run that logged NaN gets a dashed marker at the first NaN with a
  `NaN · run` label.
- **Live**: while runs are running, the server pushes updates over
  Server-Sent Events and the charts redraw at most every two seconds. They
  hold still while you work with them: when the chart is zoomed, the cursor
  is pinned or you hover a chart, or when the **Live** switch is off, new
  points wait behind a **New data · Update** button. Hovering away from an
  unzoomed, unpinned chart draws them by itself.

- **Alerts strip**: under the focused chart, the
  [health alerts](alerts.md) of the runs in view, leaving out runs switched
  off in the legend (a "+N in hidden runs" note counts them; click it to switch
  them back on). Click an alert to jump to it; spikes and drops are shaded on
  the chart.

## Live updates

The server checks the folder every 1.5 s and pushes changes. The **Runs** page
follows them as they come: values change in place, and rows do not move while
the pointer is over the table. Open run details follow the run's status,
duration and summary, and read the run once more when it finishes or crashes.
**Charts** behave as described above. **Media**, **Sweeps**, **Timeline**,
**Artifacts** and **Reports** do not change under you: when runs change, a
**New results · Refresh** button appears next to the page title (changes that
are only heartbeats are ignored). Going back to Runs or Charts catches up by
itself.

## Which way is better

Whether lower or higher is better for a scalar (or a table column) is one
setting per project, shown as an arrow next to it, as papers mark it: **↓**
lower is better, **↑** higher is better. Sweeps, the Shortlist and the Runs result column rank
by it, tables color their changes by it, and hypothesis cards set to Last pick
their top run by it. Hover the arrow to see what it says and where it comes
from.

- **Until one is saved**, Sweeps, Runs and hypothesis cards guess from the
  name (`loss`, `error`, `wer`, `time`, ... are better lower), shown as a faint,
  dashed arrow. Tables do not guess: their changes stay gray.
- **Clicking the arrow changes only your view** (`dir` in the URL, so links and
  saved views keep it). Nothing shared changes by accident.
- **Save for everyone** appears while your view differs from the project, with
  **Reset** to go back. Saving writes `<project>/directions.json`, the one place a
  direction is kept: every screen reads it, and open viewers update as soon as
  it changes, whoever changed it. Logging code never sets it, so runs cannot
  disagree about it.
- **A save never overwrites someone else's.** If the direction changed since
  your view showed it, the save is refused and the new one is shown. Two
  viewers on the same folder take turns writing the file.
- **Several projects shown** that disagree make the arrow **↕**: nothing is
  colored as better or worse, and the hover text says which project says
  what. Clicking it picks a direction for this view; it can only be saved with
  one project shown.
- A table column is kept apart from a scalar with the same name (as
  `<table> › <column>`), so the two never share a direction.
- `nuboard up --read-only-directions` locks directions on a shared viewer: views can
  still flip them, but nothing can be saved.

## Sweeps page

Parallel coordinates over the parameters that vary between runs, with brushing
on every axis, a grid of scatters (one per parameter) and a table of the top
runs. **Min**, **Max** or **Last** picks the value of each run, and the **↑**
/ **↓** next to the objective says which runs rank first (and go on top of the
axis).
The main chart can go full screen, and any plot can be added to a report. See
[Sweeps](sweeps.md).

## Shortlist page

Which run at which step to take forward, when runs win on different scalars.
Choose the scalars that matter and which way is better for each; every run
at every step where all of them were logged is scored, and the candidates
are the steps that no other step beats on every scalar. Compare a few side
by side and pick one with a note, saved in the project's `picks.json`. See
[Choosing a step](selecting.md).

## Timeline page

![Timeline page](../assets/timeline-light.png){ .nb-shot }

Every run as a bar from start to end, grouped by project, colored by status,
project or group. Each row shows the run's name followed by the end of its id,
which tells apart runs with the same name; hover a bar for the full id. **Packed** puts runs that never overlap on the same row, so
the chart shows how many ran at once; the summary line gives the peak and the
total run time. Crashed runs end in ✕, runs with alerts have a dot, and
diamonds mark artifact versions a run produced. Click a bar to open the run.

To move around in time: **Day**, **Week**, **Month** and **Year** show that
much time up to the latest activity, **‹** and **›** step one window back or
forward, and **All** fits every run. Drag across the chart to zoom into a
range, **Ctrl** (**⌘**) + scroll (or a pinch) zooms around the cursor, and
**Shift** + scroll, a sideways scroll or **Shift** + drag moves along time.
Double-click fits every run again. The axis switches to months and years for
long ranges. The corner button
shows the timeline full screen (Esc leaves), and the bookmark button adds it
to a [report](reports.md) as a snapshot.

## Artifacts page

Every artifact version with its files, metadata and a lineage graph of the
runs that produced and used it. Started with `--edit-artifacts`, the page can
also add a version from a path and unlink or restore versions. See
[Artifacts and lineage](artifacts.md#adding-and-unlinking-versions-in-the-viewer).
The disk button at the top of the list opens [Storage](#storage) on its
Artifacts tab.

## Reports page

Lists the Markdown reports of every project, with an editor and a live
preview side by side. See [Reports](reports.md).

## Hypotheses page

A board per study of the hypotheses you tested, the runs that tested them and
which run led to the next idea, drawn as a tree or a timeline. See
[Hypotheses](hypotheses.md).

## Media page

Shows images, audio, video, figures, point clouds, HTML and text logged with
`add_image`, `add_audio`, `add_video`, `add_figure`, `add_pr_curve`, `add_histogram`, `add_table`,
`add_point_cloud`, `add_html` and `add_text`, for the selected runs (or
the query result, up to 48 runs). Each key is a collapsible section with a card
per run; every card has its own step slider, as in TensorBoard, so one run can
be scrolled through its steps while the others stay put.

- **Runs**: a chip per run, as in the Charts legend. Click one to hide or
  show it, double-click (or Alt-click) to show only that run, and **All** or
  **None** to show or hide every run. With more than 12 runs it works like the
  Charts legend: the first 10 chips show with **+N more**, and a filter box
  finds runs by name, id, tag, note or setting (`lr=3e-4`), with **Only these**
  to hide the runs that do not match.
- **Kinds**: the chips below (Images, Audio, Video, Figures, Tables, Point clouds, HTML, Text) show or
  hide a kind of media; double-click one to show only that kind. The number
  on each chip counts its keys.
- **Filter keys**: words or `/regex/` on the keys, such as `eval/` or `/confusion|per_class/`, and `!word` to leave keys out (`eval !pr`; see [Filter boxes](#filter-boxes)). While it is set, the count next to it shows how many
  keys match, and keys that do not match are hidden.
- **By key / by run / by regex**: a section per key with a card per run
  (default), a section per run with a card per key, or a section per text that
  a regex finds in the keys (see [By regex](#by-regex)).
- **Step**: **Latest** shows each run's last item; **Pick step** moves every
  card to the item at or before one step; **At scalar min/max** moves each
  run to the item closest to the step where a scalar of your choice was at
  its **Min** or **Max** (for example the highest `val/acc`). Moving a card's own slider
  overrides the page-wide step for that card only.
- **Grid**: **Columns** sets the cards per row (fit to width, or 1 to 8) and
  **Rows** how many rows each section shows per page (1 to 6, or all); a
  section with more cards gets a pager. Both are remembered.
- **Expand all** and **Collapse all** fold the sections; with many keys only
  the first three start open. **Show runs without the key** adds an empty
  card for runs that never logged it.

Each card can open its item large, download it, **pin** it (see
[Pinned items](#pinned-items)), or **add it to a report** (the bookmark
button). The download button lists the formats the item saves as, with a word
on each: the file as logged (its own format, such as WAV, FLAC or PNG), and
for some kinds a second one: a table also as **CSV**, a PR curve or
distribution also as a **PNG** of the chart.

A text card (`add_text`) also has **Show changes**: the text becomes a diff
against **the step before** or, from the **Changes from** menu, the same key of
another run in the section (its item at the same step). Removed lines are
tinted like in Compare's config diff and added lines in blue, the words that
differ inside a changed line are highlighted, and a `+N −N` count says how many
lines changed. The step slider keeps working while it is on.

**Select items** adds a checkbox to every card, and to every "All runs on one
chart" overlay. The bar at the bottom then works on what you ticked:
**Select all shown** ticks the item every card shows in the sections your
filters leave (all pages, folded sections too; overlays only while their
section is open), **Done** clears the selection and removes the checkboxes, **Download N as .zip** saves them as one zip, with a progress
bar and **Cancel**, and **Add N to report** adds them to a report together
(see [Reports](reports.md)). The zip is built in the browser and holds each
item as logged, named `<run>-<key>-<step>`; a waveform figure goes in as its
WAV and an overlay as a PNG. It stops past 1 GB: select fewer and download them
in parts. The whole view is kept in
the URL (`mkinds`, `mfilter`, `mby`, `mrx`, `mpin`, `mmode`, `mstep`, `mmetric`,
`mdir`, `mcols`, `mrows`), so a shared link shows the same grid.

### By regex

**By regex** puts keys side by side when a regular expression finds the same
text in them. Type the regex in the box that appears next to the button. For
each key, the text it matches (or its first group in parentheses, if it has
one) names the key's section, so keys with the same text share a section. The
sections are sorted in natural order (`sample_2` before `sample_10`), and keys
the regex does not match go in a last **Unmatched** section. The regex ignores
case, like the key filter. An invalid regex turns the box red.

Inside a section, each run gets a row of its own, with that run's keys in key
order. A card's title is only the part of its key that differs from the other
keys in the section; hover it for the full key. With **Columns** on *Fit*,
a row holds all of a run's keys in the section (up to 6), so a row is one
comparison. Pick a number of columns to override that.

For example, with keys such as

```
AudioSamplesProcessing/Input/Audio/sample_3
AudioSamplesProcessing/Processed/Audio/sample_3
AudioSamplesProcessing/Target/Audio/sample_3
```

the regex `[^/]+$` (everything after the last `/`) gives a section per
sample, with the cards **Input**, **Processed** and **Target** next to each
other for every run. Other examples:

| Regex | Groups the keys by |
| --- | --- |
| `[^/]+$` | what follows the last `/` |
| `^[^/]+` | the first part of the path |
| `sample_\d+` | the sample number, wherever it is in the key |
| `epoch_(\d+)` | the epoch number (only the group counts) |

The key filter, the step controls, the players and the grid work as with
By key and By run.

### Pinned items

The pin button on a card puts it in a **Pinned** section above all the
others, so any items can be compared side by side: the same sample in several
versions, different samples, or the same key from different runs. The Pinned
section is shown only while something is pinned, keeps the cards in the order
they were pinned, and has an **Unpin all** button. Click a pin again (on the
pinned card or where the card appears below) to unpin it.

A pin is a run and a key. Pinned cards follow the page's **Step** controls
like every other card, and keep their own step sliders. They stay pinned
whatever the key filter, the kind chips and By key / by run / by regex say;
hiding a run hides its pins too. Their titles leave out the parts of the key
that all the pins share, and add the run name when the pins come from more
than one run. Pins are kept in the URL (`mpin`), so a reload or a shared link
shows them again.

Logged HTML runs in a sandboxed iframe (`sandbox="allow-scripts"`, no
same-origin access) and is served with a matching `Content-Security-Policy`.
**Output / code** above it switches to the HTML source, with line numbers.
Matplotlib figures are stored as SVG and shown as images. Plotly, Vega-Lite
and Bokeh figures are interactive (hover, zoom, pan, export), each in its own
sandboxed iframe, and follow the light or dark theme. Every figure also has a
**Download spec** link for the raw JSON.

| Library | Rendered with | Network |
| --- | --- | --- |
| Plotly | plotly.js 4, bundled with the viewer | none |
| Altair / Vega-Lite | Vega 6, Vega-Lite 6 and vega-embed, bundled | none |
| Bokeh | BokehJS from `cdn.bokeh.org`, for the exact version that wrote the figure | needed when viewing |
| `nb.WaveformFigure` | uPlot, bundled (as on the Charts page) | none |

The bundled renderers load only when a figure of that kind is on screen.
BokehJS has to match the Python Bokeh version, so it cannot be bundled; when
the CDN is unreachable the figure shows a message and the spec stays
downloadable.

### Waveform figures

A waveform logged with `add_figure(key, nb.WaveformFigure(audio, rate,
signals))` is drawn as a plot of the samples with each signal over it, accurate
at every zoom: each pixel column draws the first, smallest, largest and last
sample under it, recomputed as you zoom, so long files stay fast and single
samples show when zoomed in. Hovering shows the time, sample index and exact
values, and the label of each region track logged with the figure (drawn in
lanes under the plot, a row per class where classes overlap). Drag to select a
section, then loop it, zoom to it or add a **Note** from the controls that
appear in the toolbar, as in the audio player (the figure keeps its size); a
click outside the selection clears it. Notes show in a lane above
the plot and are saved like audio notes. − / + / fit, Ctrl/⌘ + wheel and
double-click zoom, Shift + wheel scrolls, and the overview below the plot moves
the view. The full screen button (last in the toolbar) spreads the figure over the
window with a taller plot, in the viewer and in exported reports alike, and Esc
puts it back. Space plays and pauses once you have clicked the plot or the
overview, and in full screen. The play button plays the clip, or the selection, from where you
click. The download button next to it saves the **WAV**, the audio as logged,
or a **ZIP with signals**: the audio, one `.npy` per signal and a
`metadata.json` ([details](../api/add_figure.md#downloading-the-audio-and-signals)). It has no spectrogram; [Audio](#audio) has that. See
[`add_figure`](../api/add_figure.md#waveforms-with-signals).

### Tables

Tables (`add_table`) take the whole width of the section. Each run's card has
its step slider, and every number is compared with the same row at the
**Previous step** or the **First step** (or **Nothing**): the change is
written next to the value, ▲ up or ▼ down, and the cell is tinted gray,
darker for bigger changes (**Color + Δ**, **Color** or **Δ**). The small
**±** button next to a numeric column's name says which way is better, as
papers mark it: **↑** (higher is better) or **↓** (lower is better); then its
changes are tinted green toward it and orange away from it. Tables never guess
a direction from the name. A click changes your view; **Save for everyone**
keeps it in the project (see [Which way is better](#which-way-is-better)), and
HTML exports use it.

- Click a column to sort; rows glide to their new place when the step changes,
  and the arrows next to the rank say how many places a row moved.
- **Filter rows** takes comparisons joined with `and`, such as
  `snr_in < 0 and noise = babble`; other text matches the row id.
- The summary counts the rows that went up or down on the sorted column (or
  the first column that changed), or that improved or got worse when it has a
  direction, with its mean and change.
- **Trend** draws that column for each row across the logged steps.
- Click a row for its values at every step and its media: an audio cell opens
  in the waveform player, with notes.

In an HTML export a table shows its first 200 rows, colored by the change
since the previous step.

### PR curves

PR curves are listed with the figures. Each card draws its run's curve
(precision against recall) in the run's color with its average precision
(AP, the area under the curve, by the trapezoidal rule), and a chart above the
cards overlays every run's curve at the chosen step, as TensorBoard does; its
buttons open it large, download it as a PNG with its legend, or add it to a
report. Hover a curve for the threshold, precision,
recall and the TP, FP, TN and FN counts there.

### Distributions

Distributions (`add_histogram`) are listed with the figures. Each card draws
its run's histogram at the chosen step, filled in the run's color, with the
step logged before it as a dashed outline, so you see how it moved. The y axis
is density, so steps and runs with different ranges or bin counts compare
fairly. Hover for the bin under the pointer and its share of the values.
**Over steps** switches the card to TensorBoard's distributions view: the
median as a line and bands holding 68%, 86% and all of the values at every
logged step (up to 150, sampled evenly), with the chosen step marked. A chart
above the cards overlays every run's histogram at the chosen step; its
buttons open it large, download it as a PNG with its legend, or add it to a
report. In an HTML
export a distribution is drawn as a picture with the step before it.

### Point clouds

Point clouds are drawn in a view you can rotate (drag), pan (shift-drag or
right-drag), zoom (click the view, then scroll) and reset (double-click),
colored by their logged colors or else by height. **Axes** under the view
draws the x, y and z axes from the cloud's lowest corner, with round values
along them; they start shown when the cloud was logged with `axes`, labeled
with its names. Each card has its step
slider, so you can watch a cloud change over training; the zoomed view draws
it larger. The renderer is a few hundred lines of plain canvas code, so it
needs no WebGL and works the same in an HTML export.

### Video

A clip logged from frames ([`add_video`](../api/add_video.md) with an array)
plays in a frame player: play and pause, a slider to step through the frames
one at a time (it pauses playback), and the frame number and frame rate. It
loops, as TensorBoard's does. MP4, WebM, MOV and Ogg files play in the
browser's own video player, muted and looping, with its controls. Moving the
card's step slider shows the clip of another step, so you can watch a policy
or a generator improve over training.

### Audio

Audio has two players, switched with **Audio** above the grid (the choice is
remembered):

- **Waveform** (default): waveform and spectrogram of every channel, with a
  minimap, time ruler, zoom (buttons, slider, `+`/`-`, or Ctrl + wheel),
  drag-to-select with loop (`L`) and zoom-to-selection (`Z`), playback speed,
  and full screen (`F`). The toolbar keeps play and the time on the left and
  the view's controls in one group on the right (speed, − / zoom slider / +,
  fit, full screen). A selection's controls appear in the toolbar, between the
  time and the view's group: its start, end and length and buttons to
  **Loop**, **Zoom** to it, add a **Note** and × to clear it. A frequency
  band's controls sit next to them, and the note form opens in the same
  place. Players narrower than 1,000 pixels give these controls a row of
  their own, always there (with a hint while it is empty), and keep only
  their icons; either way the player keeps its size whatever you click.
  A click outside the selection clears it (and moves the playhead there);
  double-click inside it zooms to it.
  With a selection, Play (and Space) plays just the selection, and a dot on
  the play button says so; a ring instead of a dot means it loops. Space plays and pauses once you have clicked the
  player, and in full screen. The spectrogram is computed in the browser (Hann
  window of 1024 samples, levels in dB relative to a full-scale sine on a
  fixed scale, so clips can be compared by eye). The players of one key
  follow each other's zoom, scroll, cursor and selection, and starting one
  pauses the others, so you can listen to the same passage across runs.
  Space plays and pauses; arrow keys seek. Next to the player switch,
  **Colors** picks the spectrogram colormap (theme, viridis, magma or gray),
  **Frequency** its scale (linear, log or mel), **Window** the FFT size (256
  to 4096 samples; the hop is a quarter of it), and **Spectrogram** hides it
  to show only waveforms. **Frequency axis** (shown with the spectrogram)
  labels its frequencies down the left edge, and **Amplitude axis** labels
  the waveform's amplitude (±1 is full scale). The choices are remembered in
  the browser and kept in the URL (`cmap`, `fscale`, `fft`, `spec`, `fax`,
  `amp`), so a
  shared link shows the
  same view.
- **Simple**: the browser's own audio controls, as in TensorBoard.

**Playing a frequency band**: to hear only part of the spectrum, as with a
spectral selection in an audio editor, turn on the band button (first in the
view's group, or press `B`) and drag over a spectrogram, or hold Alt (Option
on a Mac) and drag without it. Such a drag sets only the band (the box spans
the full width while you drag) and leaves the time selection as it was, so
the band applies to the whole clip, or to the selection when there is one; a
plain drag selects time only. Playback goes through steep
high-pass and low-pass filters at the band's edges (48 dB per octave), and the
spectrogram greys out what is outside it. The band shows in the toolbar
with its bottom and top in Hz: type `300`, `2.5k` or `2,5 kHz` and Enter to
refine either (a bottom typed above the top swaps them), or drag its top or
bottom line on the spectrogram (the pointer turns into a resize arrow over
it). Its first button
(**Band**) plays every frequency again while keeping the band, and pressing it
again goes back to the band; × or Esc clears it. The
players of one key share the band, so every run's clip of that key plays
through it. Only what you hear changes: the files are untouched, and with no
band the audio plays as before.

**Notes**: in the waveform player, select a section and press **Note** (or
`N`), type, and press Enter. Notes show in a lane above the waveform; click
one to select its section again, then **Edit note** changes or deletes it.
Notes are saved in the run's `annotations.json` (keyed by the media key and
step), so they show wherever the clip does, including reports, and an HTML
export lists them under the clip with buttons that play each section. From
Python, `Run.audio_notes` reads them.

Each clip shows its caption, duration, sample rate and channels, and a
download link. The waveform player is a port of the player in
audioviewer, built on
[wavesurfer.js](https://wavesurfer.xyz) (BSD-3), bundled with the viewer
so it works offline.

## Storage

The disk button at the bottom of the left rail shows how much disk the served
folder uses, like a system storage panel. Nothing is measured until you press
**Measure**, and the result stays until you press **Refresh**, with the time
it was measured. It is kept across restarts of the viewer.

- **Runs** shows one bar for the whole folder, split into runs, artifacts and
  other files (reports, views, ...), then every project by size. Open a
  project to see its largest runs, each split into scalars, media, files and
  console output; click a run to open it.
- **Artifacts** lists each artifact with its versions. Only what is stored in
  the folder counts: a copied version counts its files, a referenced version
  only its manifest. The size a reference points to is shown apart, as
  "points to … elsewhere".

Measuring only lists folders and reads file sizes; it never opens a file, and
a symlink counts as the link, not what it points to. On a very large folder it
pauses after 10 s and asks whether to go on; **Stop here** keeps what was
measured so far, marked as partial.

## Time zones

Every time a run records is stored as Unix seconds, an exact moment that does
not depend on any time zone. The viewer writes those moments in one zone.
You never have to choose one: by default the chip in the header reads
**Local time**, and times are shown as they always have been, in your
computer's zone, with nothing converted (hover the chip to see which zone that
is). To see times in another zone, click the chip and pick:

- **Local time** (the default): your computer's zone, no conversion.
- **Machine time**: each run on the clock of the machine that recorded it.
  See [Machine time](#machine-time).
- **UTC**.
- **A named zone**, such as `America/Santiago` or `Europe/Berlin`. Type a city
  to find it. A named zone follows daylight saving at each moment: a run from
  January and one from July both show the clock time of their own season, no
  matter when you look at them.
- **A fixed offset**, such as `UTC-03:00`, which never changes. Type any offset
  between `UTC-14:00` and `UTC+14:00`.

The choice changes how times are written, and nothing else: data, queries
(`started > …` still compares Unix seconds), links and saved views stay the
same. It applies everywhere at once (the run table, run details, chart
tooltips and wall-time axes, the Timeline, artifact and file dates, and
exported reports), so the same moment always reads the same. Hover read-outs
end with the zone's short name, such as `GMT-3`. The choice is kept per
browser, so two people opening the same link each see their own zone. When a
picked zone differs from your computer's, the chip shows its short name and
place (`GMT+1 Berlin`) with a small dot. Pick **Local time** to go back.

Converting needs no network: browsers ship the time zone rules, with each
zone's history, so past times stay right after a country changes its rules.
Only a browser that has not been updated since a new rule took effect shows
times after that change off by the difference; **UTC** and fixed offsets
avoid zone rules altogether.

### Machine time

With **Machine time**, every time that belongs to one run (the run table's
start time on hover, run details, the Timeline's hover card) is written on
the clock of the machine that recorded it, using the offset saved with each
session. A run resumed on another machine switches clock at the resume, such
as `UTC−03:00` before it and `UTC+01:00` after it.

A wall-time chart axis or the Timeline puts several runs on one axis, which
can only have one clock. Where the points sit never changes (they are exact
moments); only the labels do:

- When every run shown was recorded in the same zone, the axis uses it, and
  the caption next to it reads `UTC−03:00 · machine time`.
- When they come from different zones, the axis and its read-out are in UTC,
  and the caption reads `UTC · runs from different zones`. Each run's own time
  is still in its run details and hover card.
- When no run's zone is known, local time is used, captioned
  `local time, machine zone unknown`.

A run whose machine zone is not known shows local time instead, marked
`(local)` after the time.

### The machine's zone

**Run details** show a **machine_zone** row: the UTC offset of the machine
that recorded the run, and its host, such as `UTC−03:00 · lab`. A run
resumed later gets a row per extra session (`machine_zone.s1`, …), so a run
started in Santiago and resumed on a cluster in Europe reads `UTC−03:00 ·
lab` and `UTC+01:00 · cluster`. Each session records its own offset at start
and at finish, so a clock change during a session shows as
`UTC−03:00 → UTC−04:00 (clock change)`. Hover a value for what it means.

Runs recorded before this was saved show the first session's offset worked
out from the run id (whose timestamp is the machine's local time at `init`),
dimmed, as `≈ UTC−03:00 (from run id)`. It is `unknown` when it cannot be
worked out: later sessions of those runs, runs given an explicit `run_id`,
and TensorBoard imports.

The zone setting corrects a machine set to another zone, not a machine whose
clock is wrong: if a clock was off, the times it recorded are off too.

## Sharing on a network

[Sharing from a cloud machine](sharing.md) compares the ways to reach a viewer
on another machine (SSH port forwarding, a token, HTTPS behind a proxy) and
what each means for access and security.

`nuboard up --host 0.0.0.0` (or a specific address) makes the viewer reachable
from other machines, and anyone who reaches it could read your runs and change
notes, tags and reports. So, like Jupyter, it then asks for a token:

```text
$ nuboard up ~/exp --host 0.0.0.0
nuboard serving ~/exp (31 runs) at http://gpu-box:6070/?token=3f9c…e1  (Ctrl+C to stop)
  Open the link above once per browser; it signs the browser in.
```

- Opening the link signs the browser in with a cookie for 30 days and removes
  the token from the address bar. Without it, pages show a sign-in form where
  the token can be pasted, and API calls get a 401.
- A new random token is made each start. `--token VALUE` or the
  `NUBOARD_TOKEN` environment variable sets a fixed one, so bookmarks keep
  working. `--no-token` turns it off, for a network you trust.
- Scripts send `Authorization: token VALUE`.
- On `127.0.0.1` there is no token, as before. You can still ask for one with
  `--token`.

Whatever the host, the viewer refuses changes that a page of another website
tries to make through your browser.

The token travels in plain HTTP. On an untrusted network, keep the default
host and forward the port with `ssh -L 6070:localhost:6070 gpu-box` instead.
Artifacts stay read-only unless you add `--edit-artifacts`. Reports can be
edited and take uploads unless you add `--read-only-reports`, and hypothesis
boards can be edited unless you add `--read-only-hypotheses`.

### Editing from several places

Stars, tags, notes, properties and audio notes are kept in each run's
`annotations.json`, and every save reads that file, changes it and writes it
back atomically. The viewer saves one edit at a time, so people working in
several tabs or browsers on **one viewer** never lose each other's edits, and
a crash mid-save leaves the old file intact.

Some cases are not fully covered:

- **Two viewers (or a viewer and a script calling `set_field`) editing the same
  run in the same instant.** Just before replacing the file, a save checks
  whether someone else changed it meanwhile and, if so, applies its edit on
  top. That makes a lost edit very unlikely, but two saves landing within the
  same few milliseconds can still drop one. For shared editing, run one viewer
  per folder and let everyone use it.
- **Other tools rewriting the file**, such as a hand edit, or a sync tool
  (Dropbox, rsync) restoring an older copy. The last writer wins.

If someone saves a run's notes or a property **after you started editing
it**, your save is not applied over theirs. The viewer shows what they saved
and asks what to keep:

- **Notes**: *Both* puts your text under theirs, in the editor, to tidy up
  before saving again; *Mine* replaces theirs; *Theirs* drops your edit.
- **A property** (in a run's Properties tab, a table cell, or set on several
  selected runs): *Theirs* shows their value; *Mine* saves yours over it. With
  several runs, the ones nobody changed are saved right away.

- **A report**: the editor saves a moment after you stop typing, and each
  save checks that the file is still the one it last read or wrote. If
  someone saved it meanwhile (another tab or viewer, the Media page's bookmark
  button, a hand edit), your text is not written over theirs: autosave
  pauses and **Changed elsewhere** appears in the toolbar, in the place where
  *Saved* is shown, so nothing on the page moves and your text and cursor
  stay as they are. Click it when you are ready to choose: *Merged* keeps both
  changes when they touch different lines; *Both* puts their text above yours
  to tidy up; *Mine* saves yours over theirs; *Theirs* drops your edits since
  the last save.
- **A hypothesis card**: each save sends the card as you loaded it, and
  changes made elsewhere meanwhile are merged field by field, so someone else
  moving the card or editing another field never gets in the way. Moving,
  folding and resizing a card never conflict (your layout is kept). When
  someone changed the same field, such as the note or the runs, the viewer
  asks on save: *Theirs* keeps what they saved; *Mine* saves yours over it. A
  text field you are editing (a conclusion, a reason) that someone saved
  meanwhile asks the same as notes when you press Save.

Nothing is checked or reloaded while you type: live updates and heartbeats of
running runs never change an editor's text, and the question only comes when
you save (or, for a report, when you click the marker).

Only the notes or properties you edit are compared, so changes others make to
other properties, tags or stars never get in the way. Tags and stars are not
checked: tags are added and removed one by one, and a star is a toggle.
Scripts calling the HTTP API, and `Run.set_field` in Python, save without this
check.

When a save is refused for another reason, the viewer says why and the file
is left as it was: an `annotations.json` that is not valid JSON (fix or delete
it by hand), a file locked by another program on Windows, or a file that kept
changing while the save was retried. Try again once the cause is gone.
