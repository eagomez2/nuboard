# Command line

Every command, with its options and defaults. `python -m nuboard …` works the
same as `nuboard …`, and `nuboard COMMAND -h` prints the options of a command.

Commands that take a folder default to `$NUBOARD_DIR`, or `./experiments` if
it is not set. A folder can be a tree of projects, one project or one run.
Commands about the folder itself (`up`, `demo`, `ls`, `rm`, `export`, `compact`) take it
as their first argument; commands about something inside it
(`import-tensorboard`, `artifact …`) take it as `--dir`.

| Command | What it does |
| --- | --- |
| [`up`](#up) | start the viewer |
| [`demo`](#demo) | write a demo workspace, optionally with a live run |
| [`ls`](#ls) | list runs, optionally filtered by a query |
| [`rm`](#rm) | delete runs chosen by a query or id |
| [`export`](#export) | copy chosen runs with what they need, locally or over ssh |
| [`compact`](#compact) | write `data.parquet` for ended runs |
| [`merge`](#merge) | merge the projects of one folder into another |
| [`import-tensorboard`](#import-tensorboard) | import TensorBoard logs as runs |
| [`artifact`](#artifact) | add, list, show, unlink and restore artifact versions |
| [`version`](#version) | print the version |

## up

```bash
nuboard up [DIR] [options]
```

Start the viewer on `DIR`. If the port is taken, the next free one (up to 19
further) is used.

`DIR` can be a folder of projects, one project, a project's `runs/` folder or a
single run folder. Whichever it is, what the viewer saves for a project
(properties, views, pins, reports, sweeps) goes to the project folder, the one
that holds `runs/`.

| Option | Default | Meaning |
| --- | --- | --- |
| `--host` | `127.0.0.1` | interface to listen on; off localhost an access token is needed, and on localhost without a token, requests through a proxy or tunnel are refused |
| `--port` | `6070` | port to listen on; the next free one is used if it is taken |
| `--open` | | open a browser tab |
| `--token VALUE` | `$NUBOARD_TOKEN`, or random off localhost | access token; the printed link signs a browser in |
| `--no-token` | | serve a non-local `--host` without a token (anyone who reaches it can use it) |
| `--no-share-warning` | | on a non-local `--host`, don't print the warning about plain HTTP and what others can change (the `--no-token` warning is always printed) |
| `--edit-artifacts` | | allow adding artifact versions (references to paths on the server, or from a run's files by copy or reference) and unlinking them in the viewer |
| `--read-only-reports` | | refuse every change to reports, uploads included (for a shared server) |
| `--read-only-hypotheses` | | refuse every change to hypothesis boards (for a shared server) |
| `--read-only-directions` | | refuse saving which way is better for a scalar or table column (`directions.json`); views can still flip it for themselves |
| `--max-image-mb` | `20` | size limit of an image uploaded into a report |
| `--max-text-mb` | `5` | size limit of a text file uploaded into a report |
| `--max-audio-mb` | `50` | size limit of an audio file uploaded into a report |

See [Using the viewer](../guide/viewer.md),
[Sharing on a network](../guide/viewer.md#sharing-on-a-network) and
[Sharing from a cloud machine](../guide/sharing.md).

## demo

```bash
nuboard demo [DIR] [--up] [--port 6070] [--open] [--edit-artifacts]
```

Write the demo workspace to `DIR` (default `demo-runs`). Run again on the same
folder, it opens the demo already there; delete the folder for a fresh one.
`--up` starts the viewer on it with a run that keeps logging, and the other
options are as for `up`.

## ls

```bash
nuboard ls [DIR] [-q QUERY]
```

Print the status, project and id of every run, or of the runs matching
`QUERY` in the [query language](query.md):

```bash
nuboard ls -q 'status = crashed'
nuboard ls experiments/mnist -q 'config.lr < 1e-3 and tags has "baseline"'
```

## rm

```bash
nuboard rm [DIR] (-q QUERY | --run ID_OR_NAME …) [options]
```

Delete runs. Runs are chosen by a query, by id or name (`--run`, repeatable),
or both, in which case a run must match both. With neither, nothing is
deleted, so the command can never delete every run by accident.

The runs are listed first with their sizes, and nothing is deleted until you
confirm:

```text
$ nuboard rm -q 'tags has "debug"'
Deleting runs under /home/me/experiments

  - crashed   mnist                20261030T1015-3f9a0c21  debug-1  (12.4 MB)
  - finished  mnist                20261030T1022-81cc5e07  debug-2  (11.9 MB)
      produced corpus:v3 (the versions are kept)
  ! running   mnist                20261030T1100-a1b2d9f4  skipped (pass --include-running)

Total: 2 run(s), 24.3 MB
This cannot be undone. Delete these runs? [y/N]
```

| Option | Meaning |
| --- | --- |
| `-q`, `--query` | runs to delete, as in `ls` |
| `--run` | a run id or name; repeat for several. Names that match no run are reported |
| `--dry-run` | list the runs and exit |
| `-y`, `--yes` | delete without asking; without it and without a terminal, nothing is deleted |
| `--include-running` | also delete runs that are still logging (skipped by default) |
| `--force` | also delete runs whose files a linked artifact version references (kept by default); those versions then report their files as missing |

On Windows a file that another program has open (a running viewer, a sync
client) cannot be deleted. Such a run is moved out of `runs/` into the
project's `.rm-tmp/` folder, where no reader looks, and removed by the next
`nuboard rm` or `nuboard up`. A run whose folder cannot even be moved is
reported and left as it is.

Artifact versions a deleted run produced are kept. A run whose files a version
references (made from the run's files without copying) is listed as
`kept`, with the versions, unless `--force`. Each run folder is moved
out of `runs/` before it is removed, so a run is never left half deleted.
Exit codes: 0 when done or nothing to delete, 2 on an error or when not
confirmed.

To hide runs without deleting them, select them on the Runs page and press
**Archive**; **Show archived** brings them back.

## export

```bash
nuboard export SOURCE [DEST] (-q QUERY | --run ID_OR_NAME …) [options] [-- RSYNC_OPTIONS]
```

Copy chosen runs together with everything they need into `DEST`, keeping the folder layout, so `nuboard up DEST` shows them as they were. Runs are chosen as in `rm`: by a query, by id or name, or both.

What is copied, as paths relative to `SOURCE`:

- each chosen run's folder (running runs too);
- the artifact versions each run used or produced (its `inputs` and `outputs`, and versions made from its files), including versions of other projects such as a `datasets` project, and unlinked ones. A version that references files elsewhere on disk keeps only its manifest; the summary says so;
- the shared files of each run's project: `views/`, `collections/`, `reports/`, `hypotheses/`, `picks.json`, `directions.json`, `fields.json`, `sweeps.json`, and `queries.json` at the root of `SOURCE`. Entries about runs that were not copied show as missing in the viewer, as they do after `rm`.

Other runs, other artifact versions and hidden files (locks, temporary and partial files) are left out. `SOURCE` is a folder of projects or a project, not a single run folder.

**Local or network.** As with `rsync` and `scp`, a `host:path` (`gpu:~/exp`, `me@gpu:/data/exp`) makes it a network copy over ssh; anything else is a local folder, including Windows drives such as `D:\runs`. Either `SOURCE` or `DEST` can be remote, not both. The first line of the output always says which:

```text
$ nuboard export gpu:~/exp ~/inspect/exp -q 'name = "baseline"' --no-media
Network copy over ssh: gpu:~/exp → /home/me/inspect/exp
method: rsync 3.2.7 (/usr/bin/rsync)
Selected 1 run(s) (1 finished), 2 artifact version(s), 6 project file(s): 23 file(s), 412.3 MB
Left out: media packs (1.2 GB)
Done in 9.8 s: 23 file(s) up to date. View them with: nuboard up /home/me/inspect/exp
```

**What goes to nuboard and what goes to rsync.** Options before `--` are `export`'s own and choose what to copy. Everything after `--` is passed to `rsync` unchanged, such as `-- -vhz --progress` for per-file output and compression, or `-- -e "ssh -p 2222 -i ~/.ssh/gpu"` for another port or key. The remote shell given with `-e` (or `$RSYNC_RSH`) is also the one `export` uses to read the runs on the remote.

| Option | Meaning |
| --- | --- |
| `-q`, `--query` | runs to copy, as in `ls` |
| `--run` | a run id or name; repeat for several. Names that match no run are reported |
| `--no-media` | leave out media packs (`media.*.pack`: images, audio, video, figures, HTML); scalars, text and tables are still copied |
| `--no-artifacts` | copy only each artifact version's `manifest.json`, so lineage still shows without large checkpoint files |
| `--dry-run` | show the runs, the sizes and the exact `ssh` and `rsync` commands, and copy nothing; `DEST` may be left out |
| `--list` | print the files to copy, one per line relative to `SOURCE`, for `rsync --files-from`; the summary goes to stderr. Takes a local `SOURCE` and no `DEST` |
| `-0`, `--null` | with `--list`, end each path with a NUL byte (for `rsync --from0`) |
| `--method rsync\|python` | how to copy. The default is `rsync` when it is installed, else `python` |
| `--remote-cmd CMD` | how to run nuboard on the remote, when it is not on the remote shell's `PATH`: `--remote-cmd ~/venv/bin/nuboard` or `--remote-cmd "uv run nuboard"` (default: `nuboard`) |

**Methods.** The second line of the output always names the method; `export` never switches silently.

- `rsync` copies only what changed, so running the same command again tops up runs that are still logging. A file cut off part way waits in a hidden `.rsync-partial/` folder and is resumed by the next copy, so DEST never holds a truncated file. It is used for local and network copies, and is required for network copies, on both machines.
- `python` copies between local folders without rsync (on Windows, mostly). Each file is copied to a hidden temporary file and renamed into place, and files whose size and time match are skipped. The output then reads `method: python (rsync not found)`.

Files of runs and artifact versions in `DEST` are brought up to date. Project files that `DEST` already has (`picks.json`, `views/…`), and a run's notes, tags and stars (`annotations.json`), are never overwritten and are reported as kept. To combine a copy with a folder that has its own picks or views, copy into a new folder and [`merge`](#merge) it.

**Before a network copy**, `export` checks over ssh that the remote has `rsync`, and `nuboard` when it reads the runs there, and stops with the name of what is missing on which host.

**Exit codes.**

| Code | Meaning |
| --- | --- |
| 0 | done (or nothing to copy, or a dry run) |
| 2 | usage error: no runs chosen, a `--run` that names no run (nothing is copied), a bad query, `DEST` inside `SOURCE`, two remote paths |
| 3 | a needed program is missing: `rsync` or `ssh` here, or `rsync` or `nuboard` on the remote |
| 4 | a copy failed: rsync failed (its exit code, what it means and its last error lines are shown; there is no fallback to `python`), ssh could not reach the host, or some files could not be copied with `python` |

rsync's exit code 24 (files vanished while copying, usually a run still logging) is not an error: `export` notes it and the next copy catches up.

**Troubleshooting.**

- `rsync not found on this machine`: install it (`apt install rsync`, `brew install rsync`, `conda install -c conda-forge rsync`). On Windows, run the copy from WSL or install cwRsync; a local copy works without it with `--method python`.
- `gpu: rsync not found` or `gpu: nuboard not found`: install the tool on that machine, or point `--remote-cmd` at nuboard. A non-interactive ssh shell may not read the files that set your `PATH`.
- `exit code 12: error in the rsync protocol data stream`: the connection dropped, or the remote shell prints text on login (a `.bashrc` that echoes). Run the same command again to resume.
- `exit code 4: requested action not supported` on macOS: the system rsync is old or openrsync; `brew install rsync`.
- `unexpected line in the file list`: the remote shell prints text on login; make it print nothing for non-interactive shells.

To build the copy yourself, `--list` gives rsync the files directly:

```bash
rsync -av --files-from=<(ssh gpu nuboard export exp -q 'name = "baseline"' --list) gpu:~/exp/ ~/inspect/exp/
```

## compact

```bash
nuboard compact [DIR] [--include-running]
```

Write `data.parquet` and health alerts for ended runs that lack them. Runs are
compacted when they finish, so this is for runs that were killed or logged by
an older version. `--include-running` also compacts runs that look still running.

## merge

```bash
nuboard merge SRC DEST [options]
```

Copy into `DEST` what the projects of `SRC` have and `DEST` lacks: runs,
artifact versions, reports, views, collections and project settings. The full
plan is shown first and nothing is written until you confirm. Nothing is
overwritten or deleted.

| Option | Meaning |
| --- | --- |
| `-p`, `--project PATH` | only this project (its path inside `SRC`) |
| `--dry-run` | show the plan and exit (exit code 1 if it has conflicts) |
| `-y`, `--yes` | apply without asking |
| `-v`, `--verbose` | list every item instead of counting identical ones |
| `--json` | print the plan as JSON |
| `--include-running` | also copy runs still logging in `SRC` |

See [Working on several machines](../guide/machines.md).

## import-tensorboard

```bash
nuboard import-tensorboard LOGDIR [-p PROJECT] [--dir DIR] [--tag TAG …]
```

Import every folder of TensorBoard event files under `LOGDIR` as a run, into
`PROJECT` (default: the name of `LOGDIR`). `--tag` sets the tags of the
imported runs (default `tensorboard`). Runs imported before are skipped. See
[Importing from TensorBoard](../guide/tensorboard.md).

## artifact

```bash
nuboard artifact add [PROJECT/NAME] [PATH] [options]
nuboard artifact ls [PROJECT] [--unlinked]
nuboard artifact show PROJECT/NAME[:latest|:vN]
nuboard artifact unlink PROJECT/NAME:vN        # or PROJECT/NAME --all
nuboard artifact restore PROJECT/NAME:vN
```

Every `artifact` command takes `--dir DIR`, the root folder for projects.

| Option of `add` | Meaning |
| --- | --- |
| `--reference` | record where the files are |
| `--copy` | store a copy of the files |
| `-t`, `--type` | any one word; `dataset`, `model`, `checkpoint`, `report` and `other` are suggested, and a prefix completes them |
| `-d`, `--description` | what this version is |
| `-m`, `--meta KEY=VALUE` | metadata; repeat for several; `KEY:int=VALUE` sets the type |
| `--meta-file` | a JSON object of metadata |
| `--checksum` | with `--reference`, also hash every file |
| `--dry-run` | check and show, but write nothing |
| `--no-input` | never ask; missing values are errors |

`add` asks for what is missing when run in a terminal. `unlink` hides a
version without deleting anything and `restore` brings it back. See
[From the command line](../guide/artifacts.md#from-the-command-line).

## version

```bash
nuboard version
```

Print the installed version and copyright, e.g.
`NuBoard 0.32.1 Copyright © 2026 Esteban Gómez (MIT License)`. From 2027 the
years read as a range (`2026–2027`). A console whose encoding lacks `©` or `ó`
(some Windows code pages) gets `(c)` and `Gomez` instead.
