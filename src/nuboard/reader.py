"""Read run folders: incremental event logs with NumPy, or Parquet.

Requires NumPy (installed with the `viewer` extra). Parquet support needs
PyArrow.
"""

from __future__ import annotations

import json
import os
import re
import threading
from collections import OrderedDict
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from . import _format as fmt
from .jobs import read_meta

_LOG_RE = re.compile(r"^events\.r(\d+)\.s(\d+)\.log$")
# steps (i8), times (f8), values (f8)
Series = tuple[np.ndarray, np.ndarray, np.ndarray]
_PQ_COLUMNS = ("rank", "step", "time", "value", "vmin", "vmax")
_EMPTY: Series = (np.empty(0, "i8"), np.empty(0, "f8"), np.empty(0, "f8"))


@dataclass(frozen=True)
class TextEntry:
    """One logged text value.

    Attributes:
        key: Text key.
        step: Training step.
        time: Unix time it was logged.
        text: The text.
        session: Session of the event log it was read from.
    """

    key: str
    step: int
    time: float
    text: str
    session: int = 0


@dataclass(frozen=True)
class MediaEntry:
    """Index entry of one logged media item; the bytes live in the media pack.

    Attributes:
        key: Media key.
        step: Training step.
        time: Unix time it was logged.
        offset: Byte offset in the media pack.
        length: Length in bytes.
        meta: Metadata, including `mime`.
        rank: Process rank whose pack holds the bytes.
        pack: File name of the pack: `media.r<rank>.pack`, or for a helper
            job's session `media.r<rank>.s<session>.pack`.
        session: Session of the event log that indexes the item.
        seq: Position of the item among the media frames of that log.
    """

    key: str
    step: int
    time: float
    offset: int
    length: int
    meta: dict[str, Any]
    rank: int
    pack: str = ""
    session: int = 0
    seq: int = 0

    @property
    def uid(self) -> int:
        """A number that names this item for good, within its rank.

        It is built from the session and the item's position in that session's
        log, which is append-only, so a later session or helper job never
        changes it (unlike the item's position in the step-sorted list).
        """
        return self.session * MEDIA_UID_SESSION + self.seq


MEDIA_UID_SESSION = 1_000_000_000
"""`MediaEntry.uid` is `session * MEDIA_UID_SESSION + seq`."""


def latest_sessions(entries: list[Any]) -> list[Any]:
    """Apply "the later session wins" to text or media entries, as for scalars.

    For each key, entries of an earlier session at or after the first step a
    later session logged that key at are dropped, so a run resumed from a
    checkpoint does not list both versions of the overlapping steps.

    Args:
        entries: Text or media entries, each with `key`, `step` and `session`.

    Returns:
        The kept entries, in their original order.
    """
    first: dict[tuple[str, int], int] = {}

    for e in entries:
        k = (e.key, e.session)
        first[k] = min(first.get(k, e.step), e.step)

    # (key, session) -> first step of any later session
    cut: dict[tuple[str, int], float] = {}
    by_key: dict[str, list[tuple[int, int]]] = {}

    for (key, session), step in first.items():
        by_key.setdefault(key, []).append((session, step))

    for key, sessions in by_key.items():
        sessions.sort()
        later = float("inf")

        for session, step in reversed(sessions):
            cut[(key, session)] = later
            later = min(later, step)

    return [e for e in entries if e.step < cut[(e.key, e.session)]]


class LogFile:
    """Incremental decoder for one `events.r<rank>.s<session>.log` file.

    `update` reads only bytes appended since the previous call and stops at a
    torn final frame, which is retried once the writer completes it.

    Args:
        path: The log file. Rank and session are parsed from its name (0 if
            it does not match the pattern).
    """

    def __init__(self, path: Path) -> None:
        self.path = path
        m = _LOG_RE.match(path.name)
        self.rank = int(m.group(1)) if m else 0
        self.session = int(m.group(2)) if m else 0
        self.offset = 0
        self.names: dict[int, str] = {}
        self._chunks: list[
            tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]
        ] = []
        self.texts: list[TextEntry] = []
        self.media: list[MediaEntry] = []
        self.heartbeat: float | None = None
        self.end: tuple[float, str] | None = None
        self._series: dict[str, Series] | None = None
        self._pack = ""

    @property
    def size(self) -> int:
        """Number of bytes decoded so far."""
        return self.offset

    def update(self) -> bool:
        """Decode frames appended since the previous call.

        Unknown frame kinds are skipped, so logs from newer writers stay
        readable.

        Returns:
            True if at least one new frame was decoded.

        Raises:
            ValueError: If the file does not start with the event-log magic.
        """

        try:
            size = os.path.getsize(self.path)
        except FileNotFoundError:
            return False

        if size <= self.offset:
            return False

        with open(self.path, "rb") as f:
            f.seek(self.offset)
            data = f.read(size - self.offset)

        pos = 0

        if self.offset == 0:
            if len(data) < len(fmt.MAGIC):
                return False

            if data[: len(fmt.MAGIC) - 2] != fmt.MAGIC[:-2]:
                raise ValueError(f"{self.path} is not an event log")

            pos = len(fmt.MAGIC)

        changed = False

        for kind, payload, end in fmt.iter_frames(data, pos):
            pos = end
            changed = True

            if kind == fmt.SCALARS:
                n = int.from_bytes(payload[:4], "little")
                self._chunks.append(
                    (
                        np.frombuffer(payload, "<u4", n, 4),
                        np.frombuffer(payload, "<i8", n, 4 + 4 * n),
                        np.frombuffer(payload, "<f8", n, 4 + 12 * n),
                        np.frombuffer(payload, "<f8", n, 4 + 20 * n),
                    )
                )
            elif kind == fmt.NAME:
                mid, name = fmt.decode_name(payload)
                self.names[mid] = name
            elif kind == fmt.HEARTBEAT:
                self.heartbeat = fmt.decode_f64(payload)
            elif kind == fmt.TEXT:
                key, step, t, text = fmt.decode_text(payload)
                self.texts.append(
                    TextEntry(
                        self.names.get(key, str(key)),
                        step,
                        t,
                        text,
                        self.session,
                    )
                )
            elif kind == fmt.MEDIA:
                key, step, t, off, length, meta = fmt.decode_media(payload)

                # a helper job's session has a pack of its own
                if not self._pack:
                    own = f"media.r{self.rank}.s{self.session}.pack"
                    has_own = (self.path.parent / own).exists()
                    self._pack = own if has_own else f"media.r{self.rank}.pack"

                self.media.append(
                    MediaEntry(
                        self.names.get(key, str(key)),
                        step,
                        t,
                        off,
                        length,
                        json.loads(meta),
                        self.rank,
                        self._pack,
                        self.session,
                        len(self.media),
                    )
                )
            elif kind == fmt.END:
                t = fmt.decode_f64(payload)
                self.end = (t, bytes(payload[8:]).decode("utf-8"))

            # unknown frame kinds are skipped: newer writers stay readable
        self.offset += pos

        if changed:
            self._series = None

        return changed

    def series(self) -> dict[str, Series]:
        """Return all scalars in this file per metric (cached until new data).

        Returns:
            `{metric: (steps, times, values)}`, each in log order.
        """

        if self._series is None:
            out: dict[str, Series] = {}

            if self._chunks:
                # consolidate so later calls stay cheap
                if len(self._chunks) > 1:
                    cols = zip(*self._chunks)
                    joined = tuple(np.concatenate(c) for c in cols)
                    self._chunks = [joined]  # type: ignore[list-item]

                ids, steps, times, values = self._chunks[0]
                top = int(ids.max()) if len(ids) else 0
                small = (
                    ids.astype("u1" if top < 256 else "u2")
                    if top < 65536
                    else ids
                )
                # radix sort for small dtypes
                order = np.argsort(small, kind="stable")
                ids_sorted = ids[order]
                bounds = np.flatnonzero(np.diff(ids_sorted)) + 1
                starts = np.concatenate(([0], bounds))
                ends = np.concatenate((bounds, [len(ids_sorted)]))

                for a, b in zip(starts, ends):
                    idx = order[a:b]
                    name = self.names.get(
                        int(ids_sorted[a]), str(int(ids_sorted[a]))
                    )
                    out[name] = (steps[idx], times[idx], values[idx])

            self._series = out

        return self._series


def merge_sessions(parts: list[Series]) -> Series:
    """Combine a metric's sessions; a later one wins from its first step.

    Points of earlier sessions at or after a later session's first step are
    dropped (as after resuming from a checkpoint). The result is sorted by
    step if it is not already.

    Args:
        parts: `(steps, times, values)` of each session, oldest first.

    Returns:
        The merged `(steps, times, values)`.
    """
    parts = [p for p in parts if len(p[0])]

    if not parts:
        return _EMPTY

    s, t, v = parts[0]

    for s2, t2, v2 in parts[1:]:
        keep = s < s2.min()
        s, t, v = (
            np.concatenate((s[keep], s2)),
            np.concatenate((t[keep], t2)),
            np.concatenate((v[keep], v2)),
        )

    if len(s) > 1 and np.any(s[1:] < s[:-1]):
        order = np.argsort(s, kind="stable")
        s, t, v = s[order], t[order], v[order]

    return s, t, v


def align(steps: np.ndarray, at: np.ndarray, values: np.ndarray) -> np.ndarray:
    """Pick, for each of `steps`, the value logged at that same step.

    Args:
        steps: Steps to align to.
        at: Steps of `values`, sorted.
        values: Values to pick from.

    Returns:
        One value per step; NaN where `at` has no such step.
    """
    out = np.full(len(steps), np.nan)

    if len(at):
        idx = np.minimum(np.searchsorted(at, steps), len(at) - 1)
        hit = at[idx] == steps
        out[hit] = values[idx[hit]]

    return out


class _LevelCache:
    """A thread-safe LRU of decoded zoom levels, bounded in bytes.

    Charts of a compacted run read the same levels again on every refresh and
    zoom; decoding them once saves the Parquet read and the Arrow conversion.
    Keys carry the file's mtime and size, so a new compaction never hits an old
    entry, which then simply ages out.
    """

    def __init__(self, budget: int) -> None:
        self.budget = budget
        self.size = 0
        self._items: OrderedDict[tuple, tuple[tuple[np.ndarray, ...], int]] = (
            OrderedDict()
        )
        self._lock = threading.Lock()

    def get(self, key: tuple) -> tuple[np.ndarray, ...] | None:
        with self._lock:
            item = self._items.get(key)

            if item is None:
                return None

            self._items.move_to_end(key)
            return item[0]

    def put(
        self, key: tuple, value: tuple[np.ndarray, ...], nbytes: int
    ) -> None:
        # one huge level would flush everything else
        if nbytes > self.budget // 4:
            return

        with self._lock:
            old = self._items.pop(key, None)
            self.size -= old[1] if old else 0
            self._items[key] = (value, nbytes)
            self.size += nbytes

            while self.size > self.budget:
                _, (_, n) = self._items.popitem(last=False)
                self.size -= n

    def clear(self) -> None:
        with self._lock:
            self._items.clear()
            self.size = 0


_LEVELS = _LevelCache(256 * 2**20)


class ParquetData:
    """Reads `data.parquet` written by `nuboard.compact.compact_run`.

    The footer is read once; the file itself is opened for each read and closed
    right after, so no handle stays open between reads (on Windows an open file
    cannot be replaced, which a new compaction of the run needs). Needs
    PyArrow.

    Args:
        path: The `data.parquet` file.
    """

    def __init__(self, path: Path) -> None:
        import pyarrow.parquet as pq

        self.path = path
        st = path.stat()
        self._key = (str(path), st.st_mtime_ns, st.st_size)
        self._footer = pq.read_metadata(path)
        meta = self._footer.schema.to_arrow_schema().metadata or {}
        # {metric: [[row_group, rows], ...] indexed by zoom level}
        self.row_groups: dict[str, list[list[int]]] = json.loads(
            meta[b"row_groups"]
        )
        # {metric: [ranks]}; absent in files written before multi-process runs
        # were compacted
        self.metric_ranks: dict[str, list[int]] | None = (
            json.loads(meta[b"metric_ranks"])
            if b"metric_ranks" in meta
            else None
        )

    def metric_names(self, rank: int | None = None) -> list[str]:
        """Return the names of the metrics in the file, sorted.

        Args:
            rank: Only the metrics this rank logged; None (or a file without
                the per-rank list) returns every metric.
        """

        if rank is None or self.metric_ranks is None:
            return sorted(self.row_groups)

        return sorted(
            m for m in self.row_groups if rank in self.metric_ranks.get(m, ())
        )

    def levels(self, metric: str) -> list[int]:
        """Return the number of rows at each zoom level of a metric.

        Args:
            metric: Metric name.

        Returns:
            Row counts, level 0 first; empty for an unknown metric.
        """
        return [n for _, n in self.row_groups.get(metric, [])]

    def read(
        self, metric: str, level: int = 0, rank: int = 0
    ) -> tuple[np.ndarray, ...]:
        """Read one metric at one zoom level for one rank.

        Args:
            metric: Metric name.
            level: Zoom level; clamped to the coarsest level available.
            rank: Process rank.

        Returns:
            `(steps, times, values, vmin, vmax)`; all empty for an unknown
            metric.
        """
        groups = self.row_groups.get(metric)

        if not groups:
            return (*_EMPTY, np.empty(0, "f8"), np.empty(0, "f8"))

        level = min(level, len(groups) - 1)
        key = (*self._key, metric, level, rank)
        hit = _LEVELS.get(key)

        if hit is not None:
            return hit

        table = self._read(
            lambda f: f.read_row_group(
                groups[level][0], columns=list(_PQ_COLUMNS)
            )
        )

        ranks = table.column("rank").to_numpy()
        mask = ranks == rank
        cols = [
            table.column(c).to_numpy(zero_copy_only=False)
            for c in ("step", "time", "value", "vmin", "vmax")
        ]

        if not mask.all():
            cols = [c[mask] for c in cols]

        for c in cols:  # shared through the cache, so never changed in place
            c.setflags(write=False)

        out = tuple(cols)
        _LEVELS.put(key, out, sum(c.nbytes for c in cols))
        return out

    def ranks(self) -> list[int]:
        """Return the ranks present in the file, sorted."""

        if self.metric_ranks is not None:
            return sorted(
                {r for ranks in self.metric_ranks.values() for r in ranks}
            )

        return sorted(
            set(
                self._read(lambda f: f.read(columns=["rank"]))
                .column("rank")
                .to_pylist()
            )
        )

    def _read(self, read: Any) -> Any:
        """Open the file, call `read` with it, and close it again."""
        import pyarrow.parquet as pq

        with pq.ParquetFile(self.path, metadata=self._footer) as f:
            return read(f)


class RunReader:
    """Everything in one run folder, read lazily, refreshed incrementally.

    Scalars come from `data.parquet` when it covers every log byte, and from
    the event logs otherwise. Text and media always come from the logs.

    Args:
        path: The run folder.
    """

    def __init__(self, path: str | os.PathLike[str]) -> None:
        self.path = Path(path)
        self.logs: dict[str, LogFile] = {}
        self._parquet: ParquetData | None = None
        self._parquet_checked = False
        self._parquet_state: tuple[Any, ...] = ()
        self.lock = threading.RLock()

    # -- metadata -----------------------------------------------------------
    def meta(self) -> dict[str, Any]:
        """Return `run.json` with helper jobs merged in, or `{}` if missing."""
        return read_meta(self.path) or {}

    def _log_paths(self) -> list[Path]:
        """Return the event log files in the run folder, sorted."""

        try:
            names = os.listdir(self.path)
        except FileNotFoundError:
            return []

        return sorted(self.path / n for n in names if _LOG_RE.match(n))

    def log_sizes(self) -> dict[str, int]:
        """Return the size in bytes of each event log, keyed by file name."""
        return {p.name: p.stat().st_size for p in self._log_paths()}

    @property
    def parquet(self) -> ParquetData | None:
        """Compacted data, used only if it covers every byte of every log.

        The check runs once, and `refresh` redoes it whenever no usable file
        was found or a log or `data.parquet` changed since (a resumed run).
        None if there is no usable `data.parquet`.
        """

        if not self._parquet_checked:
            self._parquet_checked = True
            self._parquet = None
            pq_path = self.path / "data.parquet"

            if pq_path.exists():
                done = (self.meta().get("compacted") or {}).get("bytes")
                sizes = self.log_sizes()

                if done is not None and done == sizes:
                    try:
                        self._parquet = ParquetData(pq_path)
                        self._parquet_state = self._state(sizes)
                    except Exception:
                        self._parquet = None

        return self._parquet

    def _state(self, sizes: dict[str, int] | None = None) -> tuple[Any, ...]:
        """Return what a usable `data.parquet` depends on: log sizes, stamp."""

        try:
            st = os.stat(self.path / "data.parquet")
            stamp: tuple[int, int] | None = (st.st_mtime_ns, st.st_size)
        except OSError:
            stamp = None

        return tuple(
            sorted((sizes if sizes is not None else self.log_sizes()).items())
        ), stamp

    def refresh(self) -> bool:
        """Read newly appended bytes of every event log, picking up new logs.

        A compacted run whose logs have not been read yet stays unread (text
        and media are decoded on first use), so this costs one `stat` per log.
        When a log or `data.parquet` changed since the Parquet file was found
        usable, it is dropped and checked again.

        Returns:
            True if anything changed.
        """

        with self.lock:
            changed = False

            if self._parquet_checked:
                if self._parquet is None:
                    # a compaction may have finished since
                    self._parquet_checked = False
                elif self._state() != self._parquet_state:
                    # resumed, or compacted again
                    self._parquet_checked = False
                    self._parquet = None
                    changed = True

            if self.logs or self.parquet is None:
                changed |= self._read_logs()

            return changed

    def _logs_for(self, rank: int) -> list[LogFile]:
        """Return a rank's logs in session order, reading them if needed."""

        if not self.logs:
            self._read_logs()

        return sorted(
            (lf for lf in self.logs.values() if lf.rank == rank),
            key=lambda lf: lf.session,
        )

    def _read_logs(self) -> bool:
        """Decode what is new in every event log; return True if anything was.

        Also used for a compacted run, whose logs still hold its text and
        media.
        """
        changed = False

        with self.lock:
            for p in self._log_paths():
                log = self.logs.get(p.name)

                if log is None:
                    log = self.logs[p.name] = LogFile(p)

                changed |= log.update()

        return changed

    def ranks(self) -> list[int]:
        """Return the ranks that have event logs, sorted."""

        if not self.logs:
            self._read_logs()

        return sorted({lf.rank for lf in self.logs.values()})

    # -- scalars -------------------------------------------------------------
    def scalar_names(self, rank: int = 0, bands: bool = False) -> list[str]:
        """Return the keys of the run's scalars, sorted.

        Args:
            rank: Process rank.
            bands: Also return the companion scalars that hold band bounds
                (see `bounds`).

        Returns:
            The scalar keys.
        """

        if self.parquet is not None:
            names = self.parquet.metric_names(rank)
        else:
            found: set[str] = set()

            for lf in self._logs_for(rank):
                found.update(lf.series())

            names = sorted(found)

        return names if bands else [n for n in names if "\x1f" not in n]

    def metric_names(self, rank: int = 0) -> list[str]:
        """Return the keys of the run's scalars; the same as `scalar_names`."""
        return self.scalar_names(rank)

    def scalars(self, metric: str, rank: int = 0, copy: bool = True) -> Series:
        """Return one metric at full resolution.

        Args:
            metric: Metric name.
            rank: Process rank.
            copy: Return arrays of your own, which you may change. False
                returns the reader's cached arrays without copying: faster, but
                they must not be changed (they are read-only for a compacted
                run).

        Returns:
            `(steps, times, values)`, sorted by step; empty for an unknown
            metric.
        """

        if self.parquet is not None:
            s, t, v, _, _ = self.parquet.read(metric, 0, rank)
        else:
            with self.lock:
                s, t, v = merge_sessions(
                    [
                        lf.series().get(metric, _EMPTY)
                        for lf in self._logs_for(rank)
                    ]
                )

        return (s.copy(), t.copy(), v.copy()) if copy else (s, t, v)

    def all_scalars(
        self, rank: int = 0, bands: bool = False, copy: bool = True
    ) -> dict[str, Series]:
        """Return every metric at full resolution.

        Args:
            rank: Process rank.
            bands: Also return the companion scalars that hold band bounds.
            copy: As for `scalars`.

        Returns:
            `{metric: (steps, times, values)}`.
        """
        return {
            m: self.scalars(m, rank, copy)
            for m in self.scalar_names(rank, bands)
        }

    def bounds(
        self, metric: str, rank: int = 0
    ) -> tuple[np.ndarray, np.ndarray] | None:
        """Return a metric's band logged with `low` and `high`, full detail.

        Args:
            metric: Metric name.
            rank: Process rank.

        Returns:
            `(low, high)` aligned with the steps of `scalars(metric)`, NaN at
            steps without bounds; None if the metric has no band.
        """
        steps = self.scalars(metric, rank, copy=False)[0]
        low = self.scalars(metric + fmt.BAND_LOW, rank, copy=False)
        high = self.scalars(metric + fmt.BAND_HIGH, rank, copy=False)

        if not len(low[0]) and not len(high[0]):
            return None

        return align(steps, low[0], low[2]), align(steps, high[0], high[2])

    # -- text and media
    # ---------------------------------------------------------
    def texts(
        self, key: str | None = None, rank: int = 0, latest: bool = False
    ) -> list[TextEntry]:
        """Return logged text entries, sorted by step.

        Args:
            key: Only return entries with this key; None returns all.
            rank: Process rank.
            latest: Where a later session logged a key again, leave out the
                earlier sessions' entries from that step on (see
                `latest_sessions`), as the viewer shows them. False returns
                every logged entry.

        Returns:
            The text entries.
        """
        out = [
            e
            for lf in self._logs_for(rank)
            for e in lf.texts
            if key is None or e.key == key
        ]
        return sorted(
            latest_sessions(out) if latest else out, key=lambda e: e.step
        )

    def media(
        self, key: str | None = None, rank: int = 0, latest: bool = False
    ) -> list[MediaEntry]:
        """Return logged media entries, sorted by step.

        Args:
            key: Only return entries with this key; None returns all.
            rank: Process rank.
            latest: As for `texts`: only what the later sessions did not log
                again.

        Returns:
            The media entries; use `read_media` to get their bytes.
        """
        out = [
            e
            for lf in self._logs_for(rank)
            for e in lf.media
            if key is None or e.key == key
        ]
        return sorted(
            latest_sessions(out) if latest else out, key=lambda e: e.step
        )

    def media_item(self, uid: int, rank: int = 0) -> MediaEntry | None:
        """Return the media entry whose `MediaEntry.uid` is `uid`, or None.

        A uid says where the entry is (its session, and its position among that
        session's media frames), so this is a lookup, not a search.

        Args:
            uid: The entry's `uid`.
            rank: Process rank.
        """
        session, seq = divmod(uid, MEDIA_UID_SESSION)

        for lf in self._logs_for(rank):
            if lf.session == session:
                return lf.media[seq] if 0 <= seq < len(lf.media) else None

        return None

    def read_media(
        self, entry: MediaEntry, start: int = 0, size: int | None = None
    ) -> bytes:
        """Read the bytes of one media entry from its media pack.

        Args:
            entry: An entry returned by `media`.
            start: Offset of the first byte to read, within the entry.
            size: Number of bytes to read; to the end of the entry when None.

        Returns:
            The stored bytes.
        """
        start = max(0, min(start, entry.length))
        size = (
            entry.length - start
            if size is None
            else max(0, min(size, entry.length - start))
        )

        with open(
            self.path / (entry.pack or f"media.r{entry.rank}.pack"), "rb"
        ) as f:
            f.seek(entry.offset + start)
            return f.read(size)

    def heartbeat(self) -> float | None:
        """Return the latest heartbeat time across the loaded logs, or None."""
        beats = [lf.heartbeat for lf in self.logs.values() if lf.heartbeat]
        return max(beats) if beats else None

    def iter_logs(self) -> Iterator[LogFile]:
        """Iterate over the loaded event logs.

        Yields:
            Each `LogFile` loaded so far.
        """
        yield from self.logs.values()
