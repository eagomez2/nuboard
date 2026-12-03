# Choosing a step

After a round of experiments there are often several models that each win on
something: one has the best accuracy, another the best calibration, a third
is faster. The Shortlist page helps decide which run, at which step, to take
forward. It does not decide for you. It removes the steps that are simply
worse, shows what each of the remaining choices costs, and keeps a note of
what you picked and why.

![Shortlist page with the trade-off plot and the candidates](../assets/select-light.png){ .nb-shot }

Try it on the demo: `nuboard demo demo-runs --up --open`, open **Shortlist** on
`vit-ablations` and add `val/acc` and `val/calibration_error` under **Better
means**. The eight runs trade accuracy against calibration: CutMix is the
most accurate, MixUp the best calibrated, and later epochs gain accuracy
while calibration drifts back. Checkpoints are saved at epochs 60, 80 and
100, and one pick is already made.

## What a candidate is

A candidate is **one run at one step**, scored on the scalars you already log
for Charts. Nothing new needs to be logged.

A step counts only when **every chosen scalar was logged at it**, with a
finite value. If you log `train/loss` every step and `val/acc` every 1,000
steps, the candidates are the steps where both were logged: every 1,000th.
Log the scalars you want to judge by together, at the same step, as an
evaluation usually does.

## Candidates

Add the scalars that matter under **Better means** (type a filter in the picker and choose **Add all N matching** to add every match at once), and check the arrow next
to each: **↑** higher is better, **↓** lower is better. The arrow comes from
the project's saved directions (see
[Which way is better](viewer.md#which-way-is-better)); a dashed arrow is a guess
from the name. Clicking it flips it for this view only; **Save for everyone** then keeps it in the project (when one project is shown), and **Reset** goes back to the project's direction, as on Runs and Sweeps.

In the Candidates table, the words under each scalar's name say which way is better ("higher is better", "lower is better"), and the arrow after a name marks the column the table is sorted by, best first. Click a name to sort by it. The checkbox in the header ticks every step shown, up to the 12 that Compare holds.

The **Candidates** list holds the steps that no other step beats on every scalar at
once (the Pareto front). A step that another step matches or beats everywhere
is left out, since there is no reason to choose it. What remains are real
trade-offs: each step on the list is better than every other one on at least
one scalar. **Best** badges mark the best value of each scalar.

The **trade-off plot** shows two of the scalars at a time, with better to the
right and up. Big dots are the candidates, small dots the other steps, and the
dashed line the edge of what is reachable on those two axes. Steps far behind
(the 10% worst on an axis) are left off so the plot stays on the part where
the choice is made. Click a dot, or tick a row, to compare it.

The plot works like the charts elsewhere:

- **Hover** any dot, big or small, to see its run, step and values: the two
  scalars on the axes first, and up to six in all (candidates have every
  one). The run's other steps stand out, and hovering a run in the legend
  does the same.
- **Drag** a box to zoom in. **Ctrl/⌘ + wheel** (or a pinch) zooms around the
  cursor, **Shift + drag** pans, and **double-click** or **Reset zoom** shows
  it all again.
- The buttons at the top right add the plot to a report and show it full
  screen.

### Runs that are not ranked

A run that never logs one of the chosen scalars cannot be compared fairly, so
it is not ranked rather than judged on fewer numbers. Each scalar shows how
many runs log it (such as "7 of 8 runs"), and **Not ranked** under the table
lists the runs left out and what they miss. Removing that scalar ranks them.

## Comparing and picking

**Compare** puts up to 12 chosen steps side by side: the value of each scalar
(in bold where it is the best of the steps compared), a small curve of the
whole run with the step marked, which shows whether the run was still
improving or already drifting, and the step's place among the steps compared
(such as "2nd of 6") with its difference from the best value, in the
scalar's own units ("+0.013" for a WER, "−0.45" for an SI-SDR in dB).
Hovering the place shows the step's rank among all the candidates instead
(such as "#2 of 15").

![Compare with five steps ordered by rank](../assets/select-compare-light.png){ .nb-shot }

In the demo, add `val/top5` and `val/loss` as well, tick a few candidates and
click **Compare side by side** to see the table above.

**Summary** ranks the steps compared. On each scalar they are placed 1st,
2nd, and so on, following its arrow, and each step's places are averaged:
the lowest average is **#1**, and steps with the same average share a place.
Only the order counts, so scalars of any unit, range or direction weigh the
same, and no threshold or noise estimate is involved. The size of a gap is
not counted, which is why each value also shows its difference from the
best: a 2nd place won by a hair looks the same as one far behind. Places are
among the steps compared, so adding or removing a column can change the
order of the others. **Worst place** shows the scalar each step does worst
on, and **Best on** and **Worst on** list the scalars where it is the best
and the worst. **Order by rank** puts the columns in the order of their
rank; the choice is kept in the URL.

With many steps the table scrolls sideways and the scalar names stay in
view. Drag the edge of the names column to widen it (or use the arrow keys
on it), and double-click the edge to fit the longest name; the width is
remembered by the browser. Below the summary are the config keys that
differ and the artifacts the run logged at that step.

The chosen steps are kept in the URL, so they survive switching tabs and pages and a reload, and the browser also remembers them for the projects shown: opening the Shortlist again from a link or a new tab brings the last comparison back. A chosen step the table cannot show (its run is filtered out, or it does not log a scalar you added) is listed above the table, and comes back when that changes; **Forget them** drops such steps.

**Pick this step** asks why, and which artifact (such as a checkpoint) goes
with it. The pick is
saved in the project's `picks.json`, with the scalars' values and directions
at the time, so it can be committed to git and read later. **Picks** lists
them; each pick can be edited (pencil) or removed (trash can) with the buttons at the end of its row. To unpick a step, remove its pick there. Tick the checkbox of one or more picks to open them together from the bar at the bottom: **Compare side by side** puts the picked steps in Compare, **Charts** shows their runs, and **Media** shows each run's media at its picked step; the × clears the selection. Charts and Media open scoped to those runs; **Show all** in the banner at the top leaves the scope.

## Artifacts at a step

The **Artifacts** column lists the artifact versions a run logged, next to
the step they belong to. A checkpoint file saved to disk without
`add_artifact` is not listed: log it as an artifact, with its step:

```python
run.add_artifact("model", "ckpt/", type="checkpoint", step=step)
```

A version without a step (or with a whole-number `step` in its `metadata`) is
placed at the last step logged before it was made, which is right when the
checkpoint is saved after the evaluation. A step can have several
checkpoints, or none: a pick can be made before any checkpoint exists.
