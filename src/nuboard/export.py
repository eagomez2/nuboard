"""Copy chosen runs and what they need: `NAME export SOURCE DEST`.

Runs are picked by a query or by id or name, as in `NAME rm`. `plan` gathers
the files to copy without writing anything: each run's folder, the artifact
versions it used or produced, and its project's shared files (views,
collections, reports, picks and settings). `render` lists them with their
sizes, and `list_bytes` writes them as a file list for `rsync --files-from`.

SOURCE or DEST may be `host:path`, which makes the copy go over ssh, as with
rsync and scp. Two methods copy the files:

- `rsync`, used when it is installed, for local and network copies. Partly
  copied files wait in a hidden `.rsync-partial/` folder, so a cut copy never
  leaves a truncated file in place and the next run resumes it.
- `python`, for local copies without rsync (Windows, mostly): each file is
  copied to a hidden temporary file next to its place and renamed over it.

Either way, files of runs and artifact versions are brought up to date, while
project files that already exist in DEST (`picks.json`, `views/`, ...) are
kept as they are. Running runs copy safely: readers ignore a torn last frame,
and the next copy brings the rest.
"""

from __future__ import annotations

import os
import re
import shlex
import shutil
import subprocess
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from . import _fs
from ._meta import NAME, printable
from .catalog import find_runs, make_record

# exit codes of `main`
OK, USAGE, MISSING, FAILED = 0, 2, 3, 4

RUN, ARTIFACT, PROJECT = "r", "a", "p"
"""Kinds of files: a run's, an artifact version's, a project's own."""

# what a project shares with all its runs; copied whole
PROJECT_FILES = (
    "picks.json",
    "directions.json",
    "fields.json",
    "sweeps.json",
)
PROJECT_FOLDERS = ("views", "collections", "reports", "hypotheses")
# at the root of the served folder
ROOT_FILES = ("queries.json",)

PARTIAL_DIR = ".rsync-partial"
_MEDIA_RE = re.compile(r"^media\.r\d+(\.s\d+)?\.pack$")
_WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:([\\/]|$)")

# what rsync's exit codes mean (rsync's man page, EXIT VALUES)
RSYNC_CODES = {
    1: "syntax or usage error (check the rsync options after --)",
    2: "protocol incompatibility (the two rsync versions do not agree)",
    3: "errors selecting input/output files or folders",
    4: "requested action not supported by this rsync (on macOS, try "
    "`brew install rsync`)",
    5: "error starting the client-server protocol",
    10: "error in socket I/O",
    11: "error in file I/O (is the disk full or read-only?)",
    12: "error in the rsync protocol data stream, often a dropped "
    "connection or a remote shell that prints text on login",
    13: "errors with program diagnostics",
    14: "error in IPC code",
    20: "interrupted (Ctrl-C or a signal)",
    21: "some error returned by waitpid()",
    22: "error allocating core memory buffers",
    23: "partial transfer due to an error: some files were not copied",
    24: "some files vanished before they could be copied",
    25: "the --max-delete limit stopped deletions",
    30: "timeout in data send/receive",
    35: "timeout waiting for daemon connection",
    127: "the remote shell could not start rsync (is it installed there?)",
    255: "ssh failed: the host could not be reached or refused the login",
}


@dataclass
class Item:
    """One file to copy, relative to SOURCE with `/` separators."""

    rel: str
    size: int
    kind: str


@dataclass
class Picked:
    """One run to copy."""

    project: str
    id: str
    name: str
    status: str
    bytes: int


@dataclass
class Plan:
    """What an export copies, and what it leaves out."""

    source: Path
    runs: list[Picked] = field(default_factory=list)
    items: list[Item] = field(default_factory=list)
    artifacts: list[str] = field(default_factory=list)
    unknown: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    media_left: int = 0
    artifact_left: int = 0

    def total(self, kind: str | None = None) -> int:
        """Bytes of the items, or of the items of one kind."""
        return sum(i.size for i in self.items if kind in (None, i.kind))

    def count(self, kind: str) -> int:
        """Number of items of one kind."""
        return sum(1 for i in self.items if i.kind == kind)


def _human(n: float) -> str:
    """`n` bytes as `12.3 MB`."""

    for unit in ("B", "KB", "MB", "GB"):
        if n < 1000:
            return f"{n:.0f} {unit}" if unit == "B" else f"{n:.1f} {unit}"

        n /= 1000

    return f"{n:.1f} TB"


def _walk(path: Path) -> list[tuple[Path, int]]:
    """Files under `path` (or `path` itself) with their sizes.

    Hidden files and folders (temporary, partial and lock files) are left
    out, and symbolic links are not followed.
    """

    if path.name.startswith("."):
        return []

    try:
        st = os.lstat(path)
    except OSError:
        return []

    if not os.path.isdir(path) or os.path.islink(path):
        return [(path, st.st_size)]

    out = []

    for d, dirs, files in os.walk(path):
        dirs[:] = sorted(x for x in dirs if not x.startswith("."))

        for f in sorted(files):
            if f.startswith("."):
                continue

            p = os.path.join(d, f)

            try:
                out.append((Path(p), os.lstat(p).st_size))
            except OSError:  # deleted meanwhile
                pass

    return out


def _version_dir(project: Path, name: str, version: int) -> Path | None:
    """The folder of `name:v<version>`, linked or unlinked, or None."""
    from .artifacts import UNLINKED

    parts = Path(name).parts

    # a name from run.json or a manifest: never a way out of the project
    if not parts or Path(name).is_absolute() or ".." in parts:
        return None

    for base in (project / "artifacts", project / "artifacts" / UNLINKED):
        v = base / name / f"v{version}"

        if (v / "manifest.json").is_file():
            return v

    return None


def plan(
    source: str | os.PathLike[str],
    query: str = "",
    runs: list[str] | None = None,
    media: bool = True,
    artifacts: bool = True,
) -> Plan:
    """Gather the files that copying the chosen runs needs.

    Args:
        source: A folder of projects or a project. Paths in the plan are
            relative to it.
        query: Query in the language of `ls`; empty matches every run.
        runs: Run ids or names; a run is chosen if it is listed here or
            matches the query (when both are given, it must do both).
        media: Copy the runs' media packs (images, audio, figures, HTML).
        artifacts: Copy the files of artifact versions; when False only
            their `manifest.json` is copied, so lineage still shows.

    Returns:
        The plan. Nothing is written.

    Raises:
        ValueError: If `source` is missing, neither `query` nor `runs` is
            given, or the query is invalid.
    """
    from .jobs import read_meta
    from .query import parse

    base = Path(source).resolve()

    if not base.is_dir():
        raise ValueError(f"{base} is not a folder")

    if not query.strip() and not runs:
        raise ValueError(
            "give a query (-q) or run ids (--run) to choose the runs to copy"
        )

    q = parse(query)
    wanted = set(runs or [])
    seen: set[str] = set()
    p = Plan(base)
    items: dict[str, Item] = {}
    projects: list[Path] = []
    versions: dict[Path, str] = {}
    # each project's versions by the run that made them, read once
    made_by: dict[Path, dict[str, list[tuple[Path, str]]]] = {}

    def made(proj: Path) -> dict[str, list[tuple[Path, str]]]:
        if proj not in made_by:
            by: dict[str, list[tuple[Path, str]]] = {}

            for _, _, v, _ in _version_folders(proj):
                m = _fs.read_json(v / "manifest.json", {}) or {}
                src = m.get("source") or {}
                label = f"{m.get('name')}:v{m.get('version')}"

                for run in {
                    m.get("producer_run"),
                    src.get("run") if isinstance(src, dict) else None,
                }:
                    if isinstance(run, str) and run:
                        by.setdefault(run, []).append((v, label))

            made_by[proj] = by

        return made_by[proj]

    def add(path: Path, size: int, kind: str) -> bool:
        # `..` in a name from a run or manifest must not reach outside SOURCE
        # (normpath, not resolve: a run's own symlink stays a file of the run)
        try:
            rel = Path(os.path.normpath(path)).relative_to(base).as_posix()
        except ValueError:
            return False

        # a run's own copy wins over the same file listed as an artifact's
        if rel not in items:
            items[rel] = Item(rel, size, kind)

        return True

    for project, path in find_runs(base):
        meta = read_meta(path) or {}
        ann = _fs.read_json(path / "annotations.json", {}) or {}
        record = make_record(path.name, project, path.name, meta, ann)

        if wanted:
            hits = wanted & {record["id"], record["name"], path.name}

            if not hits:
                continue

            seen |= hits

        if query.strip() and not q.matches(record):
            continue

        if path == base:
            raise ValueError(
                f"{base} is a run folder: give its project or a folder of "
                "projects, so the copy keeps the project layout"
            )

        size = 0

        for f, n in _walk(path):
            if not media and f.parent == path and _MEDIA_RE.match(f.name):
                p.media_left += n
                continue

            # notes, tags and stars may be edited in DEST's viewer: kept
            # there, as project files are
            add(f, n, PROJECT if f == path / "annotations.json" else RUN)
            size += n

        p.runs.append(
            Picked(
                project,
                str(record["id"]),
                str(record["name"]),
                record["status"],
                size,
            )
        )
        proj = path.parent.parent

        if proj not in projects:
            projects.append(proj)

        entries = [*record["inputs"], *record["outputs"]]

        for e in entries:
            if not isinstance(e, dict) or "artifact" not in e:
                continue

            try:
                version = int(e.get("version"))  # type: ignore[arg-type]
            except (TypeError, ValueError):
                continue

            where = (proj / str(e.get("project_path") or ".")).resolve()
            v = _version_dir(where, str(e["artifact"]), version)
            label = f"{e['artifact']}:v{version}"

            if e.get("project"):
                label = f"{e['project']}/{label}"

            if v is None:
                p.notes.append(
                    f"{record['id']}: {label} is not in {where}, not copied"
                )
            else:
                versions.setdefault(v, label)

        # versions made from this run but not recorded in run.json (made in
        # the viewer from its files)
        for v, label in made(proj).get(str(record["id"]), []):
            versions.setdefault(v, label)

    for v, label in versions.items():
        m = _fs.read_json(v / "manifest.json", {}) or {}

        for f, n in _walk(v):
            if not artifacts and f != v / "manifest.json":
                p.artifact_left += n
                continue

            if not add(f, n, ARTIFACT):
                p.notes.append(f"{label} is outside {base}, not copied")
                break

        ref = m.get("reference")

        if ref and m.get("reference_base") == "project":
            # a reference into its own project (a run's files): bring them
            # along, so the version keeps working in DEST
            target = (_version_project(v) / str(ref)).resolve()

            for f, n in _walk(target):
                if not artifacts:
                    p.artifact_left += n
                elif not add(f, n, ARTIFACT):
                    p.notes.append(
                        f"{label} references {ref}, outside {base}: its "
                        "files are not copied"
                    )
                    break
        elif ref:
            p.notes.append(
                f"{label} references {ref}: only its manifest is copied, "
                "the files stay there"
            )

        p.artifacts.append(label)

    for proj in projects:
        for name in (*PROJECT_FILES, *PROJECT_FOLDERS):
            for f, n in _walk(proj / name):
                add(f, n, PROJECT)

    for name in ROOT_FILES:
        f = base / name

        if f.is_file():
            add(f, f.stat().st_size, PROJECT)

    p.items = sorted(items.values(), key=lambda i: i.rel)
    p.artifacts.sort()
    p.unknown = sorted(wanted - seen)
    return p


def _version_folders(project: Path) -> list[tuple[str, int, Path, bool]]:
    from .artifacts import version_folders

    return version_folders(project)


def _version_project(v: Path) -> Path:
    """The project of a version folder, linked or unlinked."""
    from .artifacts import UNLINKED

    up = v.parent.parent
    return up.parent.parent if up.name == UNLINKED else up.parent


def render(p: Plan, detail: bool = False, limit: int = 20) -> str:
    """Return the plan as a short summary, or with one line per run.

    Args:
        p: The plan.
        detail: Also list the runs (at most `limit`) and the artifact
            versions.
        limit: How many runs `detail` lists.
    """
    statuses: dict[str, int] = {}

    for r in p.runs:
        statuses[r.status] = statuses.get(r.status, 0) + 1

    how = ", ".join(f"{n} {s}" for s, n in sorted(statuses.items()))
    parts = [f"{len(p.runs)} run(s)" + (f" ({how})" if how else "")]

    if p.artifacts:
        parts.append(f"{len(p.artifacts)} artifact version(s)")

    if p.count(PROJECT):
        parts.append(f"{p.count(PROJECT)} project file(s)")

    lines = [
        f"Selected {', '.join(parts)}: {len(p.items)} file(s), "
        f"{_human(p.total())}"
    ]

    if detail:
        for r in p.runs[:limit]:
            lines.append(
                f"  {r.status:<9} {r.project:<20} {r.id}  {r.name}  "
                f"({_human(r.bytes)})"
            )

        if len(p.runs) > limit:
            lines.append(f"  ... and {len(p.runs) - limit} more")

        if p.artifacts:
            lines.append(f"  artifacts: {', '.join(p.artifacts)}")

    left = []

    if p.media_left:
        left.append(f"media packs ({_human(p.media_left)})")

    if p.artifact_left:
        left.append(f"artifact files ({_human(p.artifact_left)})")

    if left:
        lines.append(f"Left out: {', '.join(left)}")

    for name in p.unknown:
        lines.append(f"  ? {name}: no such run")

    for note in p.notes[:5]:
        lines.append(f"  ! {note}")

    if len(p.notes) > 5:
        lines.append(f"  ! ... and {len(p.notes) - 5} more notes")

    return "\n".join(lines)


def list_bytes(p: Plan, *, nul: bool = False, kinds: bool = False) -> bytes:
    """The plan's files, one per line (or NUL-terminated with `nul`).

    With `kinds`, each path starts with its kind and a colon (`r:`, `a:`,
    `p:`), which is how `export` reads a remote plan.
    """
    end = "\0" if nul else "\n"
    return "".join(
        (f"{i.kind}:" if kinds else "") + i.rel + end for i in p.items
    ).encode("utf-8", "surrogateescape")


def parse_items(data: bytes) -> list[Item]:
    """Read a list written by `list_bytes(p, nul=True, kinds=True)`.

    Raises:
        ValueError: If an entry is not `<kind>:<relative path>`, or leaves
            the folder (absolute, or with `..`).
    """
    out = []

    for raw in data.split(b"\0"):
        if not raw:
            continue

        entry = raw.decode("utf-8", "surrogateescape")
        kind, _, rel = entry.partition(":")
        parts = rel.split("/")

        if (
            kind not in (RUN, ARTIFACT, PROJECT)
            or not rel
            or rel.startswith("/")
            or "\\" in rel
            or ".." in parts
            or _WINDOWS_DRIVE_RE.match(rel)
        ):
            raise ValueError(f"unexpected line in the file list: {entry!r}")

        out.append(Item(rel, 0, kind))

    return out


# --- locations and commands ---------------------------------------------


def split_location(arg: str) -> tuple[str | None, str]:
    r"""Split `host:path` the way rsync and scp do.

    A colon before any slash makes a remote location. A Windows drive
    (`C:\runs`, `D:/runs`) is local.

    Returns:
        `(host, path)`, with `host` None for a local path.
    """

    if _WINDOWS_DRIVE_RE.match(arg):
        return None, arg

    head, colon, tail = arg.partition(":")

    if colon and head and "/" not in head and "\\" not in head:
        return head, tail or "."

    return None, arg


def _remote_path(path: str) -> str:
    """Quote `path` for a POSIX remote shell, keeping a leading `~/`."""

    if path == "~":
        return "~"

    if path.startswith("~/"):
        rest = path[2:]
        return "~/" + shlex.quote(rest) if rest else "~/"

    return shlex.quote(path)


def rsh_command(rsync_args: list[str]) -> list[str]:
    """The remote shell rsync would use: `-e`/`--rsh`, `RSYNC_RSH` or ssh."""
    value = None
    i = 0

    while i < len(rsync_args):
        a = rsync_args[i]

        if a in ("-e", "--rsh"):
            value = rsync_args[i + 1] if i + 1 < len(rsync_args) else None
            i += 1
        elif a.startswith("--rsh="):
            value = a[len("--rsh=") :]
        elif a.startswith("-") and not a.startswith("--"):
            # a cluster like -avze: the first option taking a value ends it
            for j, c in enumerate(a[1:], start=1):
                if c in "BfTM":
                    break

                if c == "e":
                    rest = a[j + 1 :]

                    if rest:
                        value = rest
                    elif i + 1 < len(rsync_args):
                        value = rsync_args[i + 1]
                        i += 1

                    break

        i += 1

    value = value or os.environ.get("RSYNC_RSH") or "ssh"
    return shlex.split(value)


def find_rsync() -> tuple[str, str] | None:
    """`(path, version)` of the rsync on PATH, or None."""
    exe = shutil.which("rsync")

    if exe is None:
        return None

    try:
        out = subprocess.run(
            [exe, "--version"],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        ).stdout
    except (OSError, subprocess.SubprocessError):
        return exe, "?"

    m = re.search(r"version\s+v?([\w.]+)", out)
    return exe, m.group(1) if m else "?"


def _tail(text: str, n: int = 8) -> str:
    lines = [x for x in text.strip().splitlines() if x.strip()]
    return "\n".join(f"    {x}" for x in lines[-n:])


def _shell_join(cmd: list[str]) -> str:
    return " ".join(shlex.quote(c) for c in cmd)


# --- the python method ---------------------------------------------------


@dataclass
class Copied:
    """What a copy did."""

    copied: int = 0
    bytes: int = 0
    same: int = 0
    kept: list[str] = field(default_factory=list)
    failed: list[str] = field(default_factory=list)


def copy_python(
    p: Plan,
    dest: Path,
    progress: Callable[[int, int], None] | None = None,
) -> Copied:
    """Copy the plan's files into `dest` with Python.

    A file is copied to a hidden temporary file next to its place, then
    renamed over it, so readers never see half a file. Files of runs and
    artifact versions are skipped when their size and modification time
    match, and copied again otherwise (a run still logging grows); project
    files that exist in `dest` are kept.
    """
    out = Copied()

    for n, i in enumerate(p.items, start=1):
        if progress is not None and (n % 50 == 0 or n == len(p.items)):
            progress(n, len(p.items))

        src = p.source / i.rel
        dst = dest / i.rel

        try:
            st = src.stat()
        except OSError:
            out.failed.append(f"{i.rel}: vanished before it was copied")
            continue

        if dst.exists():
            if i.kind == PROJECT:
                out.kept.append(i.rel)
                continue

            d = dst.stat()

            if d.st_size == st.st_size and int(d.st_mtime) == int(st.st_mtime):
                out.same += 1
                continue

        tmp = dst.parent / f".{dst.name}.export-{os.getpid()}"

        try:
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(src, tmp)
            shutil.copystat(src, tmp)
            os.replace(tmp, dst)
            out.copied += 1
            out.bytes += st.st_size
        except OSError as exc:
            out.failed.append(f"{i.rel}: {exc.strerror or exc}")

            try:
                tmp.unlink()
            except OSError:
                pass

    return out


# --- the command ---------------------------------------------------------


def _say(text: str, err: bool = False) -> None:
    stream = sys.stderr if err else sys.stdout
    print(printable(text, stream.encoding), file=stream, flush=True)


def _select_args(
    query: str, runs: list[str] | None, media: bool, artifacts: bool
) -> list[str]:
    args = []

    if query:
        args += ["-q", query]

    for r in runs or []:
        args += ["--run", r]

    if not media:
        args.append("--no-media")

    if not artifacts:
        args.append("--no-artifacts")

    return args


def _check_remote(
    rsh: list[str], host: str, remote_cmd: str | None
) -> tuple[int, str]:
    """Check that `host` has rsync (and `remote_cmd`, unless None).

    Returns:
        `(exit code, error message)`, `(0, "")` when all is there.
    """
    tool = (
        None if remote_cmd is None else (shlex.split(remote_cmd) or [NAME])[0]
    )
    tools = "rsync" + ("" if tool is None else f" {_remote_path(tool)}")
    probe = (
        f'for t in {tools}; do command -v "$t" '
        '>/dev/null 2>&1 || echo "missing:$t"; done; echo checked'
    )

    try:
        r = subprocess.run(
            [*rsh, host, probe],
            capture_output=True,
            text=True,
            timeout=120,
            check=False,
        )
    except FileNotFoundError:
        return MISSING, (
            f"error: {rsh[0]} not found on this machine. A network copy "
            "needs an ssh client (on Windows: Settings > Optional features "
            "> OpenSSH Client)."
        )
    except subprocess.TimeoutExpired:
        return FAILED, f"error: ssh to {host} timed out after 120 s"

    if r.returncode != 0 or "checked" not in r.stdout:
        return FAILED, (
            f"error: could not run a command on {host} over ssh (exit "
            f"{r.returncode}).\n{_tail(r.stderr)}"
        )

    missing = [
        line.split(":", 1)[1]
        for line in r.stdout.splitlines()
        if line.startswith("missing:")
    ]

    if missing:
        hints = []

        if "rsync" in missing:
            hints.append(
                "install rsync there (apt install rsync, brew install "
                "rsync, conda install -c conda-forge rsync)"
            )

        if tool is not None and tool in missing:
            hints.append(
                f"install {NAME} there, or pass --remote-cmd with the "
                f"full path, such as --remote-cmd ~/venv/bin/{NAME}"
            )

        return MISSING, (
            f"error: {host}: {', '.join(m + ' not found' for m in missing)}"
            f" on the remote shell's PATH. {'; '.join(hints).capitalize()}."
        )

    return OK, ""


def _run_rsync(cmd: list[str], files: list[str]) -> int:
    """Run one rsync with `files` on stdin; returns rsync's exit code.

    rsync's own output goes to the terminal; its error output is kept to
    show the last lines when it fails.
    """
    data = "".join(f + "\0" for f in files).encode("utf-8", "surrogateescape")
    r = subprocess.run(cmd, input=data, stderr=subprocess.PIPE, check=False)
    err = r.stderr.decode("utf-8", "replace")

    if r.returncode not in (0, 24):
        meaning = RSYNC_CODES.get(r.returncode, "unknown error")
        _say(
            f"error: rsync failed with exit code {r.returncode}: {meaning}."
            f"\n  Last lines from rsync:\n{_tail(err) or '    (none)'}",
            err=True,
        )

    return r.returncode


def _chatty(rsync_args: list[str]) -> bool:
    """True when the rsync options already ask for per-file output."""

    for a in rsync_args:
        if a in ("--progress", "--verbose", "-P") or a.startswith(
            ("--info", "--itemize", "--stats", "--quiet")
        ):
            return True

        if (
            a.startswith("-")
            and not a.startswith("--")
            and any(c in "vPiq" for c in a[1:].split("e", 1)[0])
        ):
            return True

    return False


def _progress2(version: str) -> bool:
    """True when this rsync has `--info=progress2` (3.1 and later)."""
    m = re.match(r"(\d+)\.(\d+)", version)
    return bool(m) and (int(m.group(1)), int(m.group(2))) >= (3, 1)


def _short_list(names: list[str], n: int = 3) -> str:
    more = f", ... (+{len(names) - n})" if len(names) > n else ""
    return ", ".join(names[:n]) + more


def main(
    source: str,
    dest: str | None,
    *,
    query: str = "",
    runs: list[str] | None = None,
    media: bool = True,
    artifacts: bool = True,
    dry_run: bool = False,
    as_list: bool = False,
    nul: bool = False,
    kinds: bool = False,
    detail: bool = False,
    method: str | None = None,
    remote_cmd: str = NAME,
    rsync_args: list[str] | None = None,
) -> int:
    """Run `export` from the command line.

    Args:
        source: Local folder or `host:path`.
        dest: Local folder or `host:path`; None with `dry_run` or `as_list`.
        query: As for `plan`.
        runs: As for `plan`.
        media: As for `plan`.
        artifacts: As for `plan`.
        dry_run: Show the plan and the commands; copy nothing.
        as_list: Print the files to copy (for `rsync --files-from`).
        nul: With `as_list`, end each path with NUL instead of a newline.
        kinds: Print the list as a remote `export` reads it (internal).
        detail: With `kinds`, list each run in the summary (internal).
        method: `rsync`, `python`, or None for rsync when installed.
        remote_cmd: How to run this program on the remote.
        rsync_args: Options given after `--`, passed to rsync unchanged.

    Returns:
        The exit code: 0 when done, 2 on a usage error, 3 when a needed
        program (rsync, ssh, the remote `nuboard`) is missing, 4 when rsync,
        ssh or a copy failed.
    """
    rsync_args = list(rsync_args or [])
    src_host, src_path = split_location(source)
    dst_host, dst_path = (None, "") if dest is None else split_location(dest)

    def usage(msg: str) -> int:
        _say(f"error: {msg}", err=True)
        return USAGE

    if src_host and dst_host:
        return usage(
            "SOURCE and DEST are both remote; rsync copies between this "
            "machine and one other"
        )

    # only the list of files goes to stdout; the summary to stderr
    if as_list or kinds:
        if src_host or dest is not None:
            return usage("--list takes a local SOURCE and no DEST")

        try:
            p = plan(source, query, runs, media, artifacts)
        except ValueError as exc:
            return usage(str(exc))

        _say(render(p, detail=detail), err=True)
        sys.stdout.flush()
        sys.stdout.buffer.write(list_bytes(p, nul=nul or kinds, kinds=kinds))
        sys.stdout.buffer.flush()
        return OK

    if dest is None and not dry_run:
        return usage("give DEST, or use --dry-run or --list to only look")

    network = bool(src_host or dst_host)

    if method == "python" and network:
        return usage(
            "--method python copies only between local folders; a network "
            "copy needs rsync"
        )

    if method == "python" and rsync_args:
        return usage("rsync options after -- need the rsync method")

    # 1. the mode and the method, always the first two lines
    left = f"{src_host}:{src_path}" if src_host else str(Path(src_path))
    right = (
        "(dry run)"
        if dest is None
        else f"{dst_host}:{dst_path}"
        if dst_host
        else str(Path(dst_path))
    )
    _say(
        f"{'Network copy over ssh' if network else 'Local copy'}: "
        f"{left} → {right}"
    )
    found = find_rsync()

    if method is None:
        method = "rsync" if found or network else "python"

    if method == "rsync":
        if found is None:
            _say("method: rsync (not found on this machine)")

            if os.name == "nt":
                hint = (
                    "on Windows, run the copy from WSL or install cwRsync"
                    + ("" if network else ", or use --method python")
                )
            else:
                hint = (
                    "install it (apt install rsync, brew install rsync, or "
                    "conda install -c conda-forge rsync)"
                )

            _say(f"error: rsync not found on this machine: {hint}.", err=True)
            return MISSING

        _say(f"method: rsync {found[1]} ({found[0]})")
    else:
        _say("method: python" + (" (rsync not found)" if not found else ""))

        if rsync_args:
            return usage(
                "rsync options were given after --, but rsync is not "
                "installed: install it, or drop them to copy with Python"
            )

    rsh = rsh_command(rsync_args)

    if dst_host and not dry_run:
        code, msg = _check_remote(rsh, dst_host, None)

        if code:
            _say(msg, err=True)
            return code

    # 2. the plan: read here, or on the remote over ssh
    if src_host:
        code, msg = _check_remote(rsh, src_host, remote_cmd)

        if code:
            _say(msg, err=True)
            return code

        cmd = [
            *rsh,
            src_host,
            f"{remote_cmd} export {_remote_path(src_path)} --list-kinds "
            + _shell_join(
                _select_args(query, runs, media, artifacts)
                + (["--detail"] if dry_run else [])
            ),
        ]

        if dry_run:
            _say(f"$ {_shell_join(cmd)}")

        r = subprocess.run(cmd, capture_output=True, check=False)
        err = r.stderr.decode("utf-8", "replace")

        if r.returncode != 0:
            if "invalid choice" in err or "unrecognized" in err:
                _say(
                    f"error: the {NAME} on {src_host} has no export command "
                    f"yet; upgrade it there (pip install -U {NAME})",
                    err=True,
                )
                return MISSING

            _say(
                f"error: listing the runs on {src_host} failed (exit "
                f"{r.returncode}):\n{_tail(err) or '    (no output)'}",
                err=True,
            )
            return USAGE if r.returncode == USAGE else FAILED

        try:
            items = parse_items(r.stdout)
        except ValueError as exc:
            _say(
                f"error: {exc}. Does the remote shell print text on login "
                "(.bashrc)?",
                err=True,
            )
            return FAILED

        # the remote's summary of the runs and sizes
        _say(err.rstrip())
        p = Plan(Path(src_path), items=items)
    else:
        try:
            p = plan(src_path, query, runs, media, artifacts)
        except ValueError as exc:
            return usage(str(exc))

        _say(render(p, detail=dry_run))

        if p.unknown:
            _say(
                "Nothing copied: check the run ids or names marked ?, "
                "or leave them out."
            )
            return USAGE

    target = None

    if dest is not None and dst_host is None:
        target = Path(dst_path).resolve()

        if not src_host and (target == p.source or p.source in target.parents):
            return usage("DEST must not be SOURCE or inside it")

    if not p.items:
        _say("Nothing to copy.")
        return OK

    shared = [i.rel for i in p.items if i.kind == PROJECT]
    kept = (
        [rel for rel in shared if (target / rel).exists()]
        if target is not None
        else []
    )

    if kept:
        _say(
            f"Keeping {len(kept)} file(s) DEST already has (project files, "
            f"run notes): "
            f"{_short_list(kept)}"
        )

    t0 = time.monotonic()

    # 3a. copy with Python
    if method == "python":
        if dry_run or target is None:
            _say("Dry run: nothing copied.")
            return OK

        tty = sys.stdout.isatty()

        def tick(done: int, total: int) -> None:
            if tty:
                print(f"\r  {done}/{total} files", end="", flush=True)

        out = copy_python(p, target, progress=tick)

        if tty:
            print()

        for msg in out.failed[:5]:
            _say(f"  ! not copied: {msg}", err=True)

        if len(out.failed) > 5:
            _say(f"  ! ... and {len(out.failed) - 5} more", err=True)

        if out.failed:
            _say(
                f"error: {len(out.failed)} file(s) could not be copied "
                f"(copied {out.copied}); run the same command again to retry",
                err=True,
            )
            return FAILED

        _say(
            f"Done in {time.monotonic() - t0:.1f} s: copied {out.copied} "
            f"file(s) ({_human(out.bytes)}), {out.same} already up to date."
            f" View them with: {NAME} up {target}"
        )
        return OK

    # 3b. copy with rsync: runs and artifacts up to date, project files only
    # where DEST has none
    assert found is not None
    src_arg = (
        f"{src_host}:{src_path.rstrip('/')}/"
        if src_host
        else str(p.source) + os.sep
    )
    dst_arg = (
        f"{dst_host}:{dst_path.rstrip('/')}/"
        if dst_host
        else str(target) + os.sep
        if target is not None
        else "DEST/"
    )
    quiet = not _chatty(rsync_args)
    show = (
        ["--info=progress2"]
        if quiet and sys.stdout.isatty() and _progress2(found[1])
        else []
    )
    keep = set(kept)
    passes = [
        ([i.rel for i in p.items if i.kind != PROJECT], []),
        ([rel for rel in shared if rel not in keep], ["--ignore-existing"]),
    ]
    vanished = False

    if not dry_run and target is not None:
        target.mkdir(parents=True, exist_ok=True)

    for files, extra in passes:
        if not files:
            continue

        cmd = [
            found[0],
            "-a",
            *extra,
            f"--partial-dir={PARTIAL_DIR}",
            "--from0",
            "--files-from=-",
            *show,
            *rsync_args,
            src_arg,
            dst_arg,
        ]

        if dry_run or dest is None:
            _say(f"$ {_shell_join(cmd)}  < {len(files)} path(s)")
            continue

        code = _run_rsync(cmd, files)

        if code == 24:
            vanished = True
        elif code:
            return FAILED

    if dry_run or dest is None:
        _say("Dry run: nothing copied.")
        return OK

    if vanished:
        _say(
            "Note: some files vanished while copying (a run still "
            "logging?). Run the same command again to catch up."
        )

    view = f" View them with: {NAME} up {target}" if target else ""
    _say(
        f"Done in {time.monotonic() - t0:.1f} s: {len(p.items)} file(s) up "
        f"to date.{view}"
    )
    return OK
