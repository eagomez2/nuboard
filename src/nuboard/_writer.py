"""Background writer: the training thread only appends to a deque.

A daemon thread drains the deque every `flush_interval` seconds (or when
woken), encodes the items into frames, appends them to the event log, and
writes periodic heartbeats. Errors in that thread become one-time warnings
and never break training.
"""

from __future__ import annotations

import collections
import json
import math
import os
import threading
import time
import warnings
from array import array
from collections.abc import Callable, Iterable, Mapping
from pathlib import Path
from typing import Any

from . import _format as fmt
from ._meta import NAME

# _OWN: scalars logged by the run itself
SCALARS, _TEXT, _MEDIA, _OWN, _FLUSH = 0, 1, 2, 3, 4


def _flatten(
    data: Mapping[str, Any], prefix: str = ""
) -> Iterable[tuple[str, Any]]:
    """Yield `(name, value)` pairs, joining nested mapping keys with `/`."""

    for key, value in data.items():
        name = f"{prefix}{key}"

        if isinstance(value, Mapping):
            yield from _flatten(value, name + "/")
        else:
            yield name, value


def snapshot(
    data: Mapping[str, Any],
    prefix: str = "",
    out: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Return `data` flattened, copying values the caller could change.

    Called on the training thread, so it stays cheap: numbers pass through, a
    tensor is detached and cloned (on its device, without waiting for it, so a
    later in-place change such as `acc.add_(x)` does not reach the logged
    value) and a NumPy array is copied. The conversion to float happens later,
    on the writer thread.

    Args:
        data: Scalar names to values, possibly nested.
        prefix: Prepended to every name (used for nested dicts).
        out: Dict to add to (used for nested dicts).

    Returns:
        A flat dict of names to values.
    """

    if out is None:
        out = {}

    for key, value in data.items():
        kind = type(value)

        if kind is float or kind is int:
            out[
                f"{prefix}{key}" if prefix or type(key) is not str else key
            ] = value
        elif isinstance(value, Mapping):
            snapshot(value, f"{prefix}{key}/", out)
        else:
            # torch tensor
            if hasattr(value, "detach") and hasattr(value, "clone"):
                value = value.detach().clone()
            # NumPy array or scalar
            elif hasattr(value, "dtype") and hasattr(value, "copy"):
                value = value.copy()

            out[f"{prefix}{key}"] = value

    return out


def _to_float(value: Any) -> float:
    """Convert a number or a NumPy or torch scalar to a float."""

    if type(value) is float:
        return value

    try:
        return float(value)
    except TypeError:
        if hasattr(value, "item"):
            return float(value.item())

        raise


def json_float(x: float) -> float | str | None:
    """Make a float safe for strict JSON.

    Args:
        x: The value.

    Returns:
        `x` itself if finite, otherwise `"nan"`, `"inf"` or `"-inf"`.
    """

    if math.isfinite(x):
        return x

    if math.isnan(x):
        return "nan"

    return "inf" if x > 0 else "-inf"


class Writer:
    """Owns one `events.r<rank>.s<session>.log` file and its media pack.

    The `put_*` methods only append to `queue` and are cheap enough to call
    from the training loop (`add_scalar` appends `(SCALARS, step, time, data)`
    itself, to save a call); a daemon thread encodes and writes the items.
    Creating a writer opens (or appends to) the log and starts that thread.

    Args:
        run_dir: The run folder.
        rank: Process rank, used in the file names.
        session: Session number, used in the log file name.
        flush_interval: Seconds between writes when nothing wakes the thread.
        heartbeat_interval: Minimum seconds between heartbeat frames.
        on_heartbeat: Called from the writer thread after each heartbeat.
        own_pack: Write media to `media.r<rank>.s<session>.pack` instead of the
            rank's shared pack, for a helper job that runs alongside the main
            one.
        reserved: Name prefixes (such as `"timing/"`) kept for scalars the run
            logs itself; a scalar from `add_scalar` under one of them
            gets a one-time warning, from the writer thread.
    """

    def __init__(
        self,
        run_dir: Path,
        rank: int,
        session: int,
        flush_interval: float = 1.0,
        heartbeat_interval: float = 10.0,
        on_heartbeat: Callable[[], None] | None = None,
        own_pack: bool = False,
        reserved: tuple[str, ...] = (),
    ) -> None:
        self.reserved = reserved
        self.log_path = run_dir / f"events.r{rank}.s{session}.log"
        self.pack_path = run_dir / (
            f"media.r{rank}.s{session}.pack"
            if own_pack
            else f"media.r{rank}.pack"
        )
        self.queue: collections.deque[tuple[Any, ...]] = collections.deque()
        self.flush_interval = flush_interval
        self.heartbeat_interval = heartbeat_interval
        self._on_heartbeat = on_heartbeat
        self._ids: dict[str, int] = {}
        self._pack = None
        # Unbuffered: each `_write` is one batch of whole frames, so a failed
        # one can be cut back off the file without stale bytes left in a
        # buffer.
        self._f = open(self.log_path, "ab", buffering=0)

        if os.fstat(self._f.fileno()).st_size == 0:
            self._write(fmt.MAGIC)

        # name -> [last, last_step, min, max, count, nonfinite]
        self._summary: dict[str, list[float]] = {}
        self.summary_lock = threading.Lock()
        self._warned: set[str] = set()
        self._wake = threading.Event()
        self._stopping = False
        self._closed = False
        self._thread = threading.Thread(
            target=self._loop, name=f"{NAME}-writer", daemon=True
        )
        self._thread.start()

    # -- called from the training thread ------------------------------------
    def put_own_scalars(
        self, step: int, t: float, data: Mapping[str, Any]
    ) -> None:
        """Queue scalars the run logs itself (timers, system metrics).

        Like scalars from `add_scalar`, but names under a reserved prefix are
        expected and not warned about.

        Args:
            step: Training step.
            t: Unix time.
            data: Metric names to numbers.
        """
        self.queue.append((_OWN, step, t, data))

    def put_text(self, key: str, step: int, t: float, text: str) -> None:
        """Queue a text entry.

        Args:
            key: Text key.
            step: Training step.
            t: Unix time.
            text: The text.
        """
        self.queue.append((_TEXT, key, step, t, text))

    def put_media(
        self,
        key: str,
        step: int,
        t: float,
        producer: Callable[[], tuple[Any, ...]],
        meta: dict[str, Any],
    ) -> None:
        """Queue a media entry whose bytes are produced on the writer thread.

        If `producer` raises, the entry is dropped with a one-time warning per
        key.

        Args:
            key: Media key.
            step: Training step.
            t: Unix time.
            producer: Returns `(bytes, mime)` or `(bytes, mime, extra meta)`.
            meta: Metadata stored with the entry; `extra` from the producer is
                merged over it and `mime` is added.
        """
        self.queue.append((_MEDIA, key, step, t, producer, meta))

    def flush(self, timeout: float = 10.0) -> None:
        """Block until everything queued so far is on disk.

        Gives up after `timeout` seconds or if the writer thread has died.

        Args:
            timeout: Maximum seconds to wait.
        """
        # A marker behind everything queued so far: the writer sets it once the
        # batch holding it is written (an empty queue alone is not enough,
        # since the writer takes items off the queue before it writes them).
        done = threading.Event()
        self.queue.append((_FLUSH, done))
        self._wake.set()
        deadline = time.monotonic() + timeout

        while not done.wait(0.05):
            if time.monotonic() >= deadline or not self._thread.is_alive():
                break

    def summary(self) -> dict[str, dict[str, Any]]:
        """Summarize every scalar written so far.

        Returns:
            `{name: {"last", "step", "min", "max", "count", "nonfinite"}}`,
            where `last` is JSON-safe (see `json_float`) and `min`/`max` only
            cover finite values (`None` if there were none).
        """

        with self.summary_lock:
            items = list(self._summary.items())

        out = {}

        for name, (last, step, lo, hi, count, bad) in items:
            out[name] = {
                "last": json_float(last),
                "step": int(step),
                "min": lo if lo != math.inf else None,
                "max": hi if hi != -math.inf else None,
                "count": int(count),
                "nonfinite": int(bad),
            }

        return out

    def write_points(
        self, points: Iterable[tuple[str, int, float, float]]
    ) -> None:
        """Synchronously write already-decoded points (used for forks).

        Args:
            points: `(name, step, time, value)` tuples.
        """
        ids, steps, times, values = (
            array("I"),
            array("q"),
            array("d"),
            array("d"),
        )
        out: list[bytes] = []

        with self.summary_lock:
            for name, step, t, v in points:
                ids.append(self._id(name, out))
                steps.append(step)
                times.append(t)
                values.append(v)

                if "\x1f" not in name:  # band bounds stay out of the summary
                    self._update_summary(name, step, v)

        if ids:
            out.append(fmt.scalars_frame(ids, steps, times, values))

        self._write(b"".join(out))

    def close(self, status: str) -> None:
        """Write everything queued, then an `END` frame, and close the files.

        Waits up to 60 seconds for the writer thread. Calling it again does
        nothing.

        Args:
            status: Final status written into the `END` frame.
        """

        if self._closed:
            return

        self._closed = True
        self._stopping = True
        self._wake.set()
        self._thread.join(timeout=60)

        # stuck encoding a huge item
        if self._thread.is_alive():  # pragma: no cover
            # draining here too would write from two threads at once
            self._warn_once(
                "close",
                f"{NAME}: the writer did not finish in 60 s; "
                f"{len(self.queue)} items lost",
            )
        # queued after the thread's last drain
        elif self.queue:  # pragma: no cover
            self._drain()

        try:
            self._write(fmt.end_frame(time.time(), status))
            os.fsync(self._f.fileno())
        # a full disk at the very end
        except OSError as exc:  # pragma: no cover
            self._warn_once(
                "end", f"{NAME}: could not write the end of the log: {exc!r}"
            )

        self._f.close()

        if self._pack is not None:
            self._pack.close()

    # -- writer thread --------------------------------------------------------
    def _loop(self) -> None:
        """Run the writer thread: drain the queue and write heartbeats."""
        last_hb = time.monotonic()

        while True:
            self._wake.wait(self.flush_interval)
            self._wake.clear()
            self._drain()

            if self._stopping:
                return

            now = time.monotonic()

            if now - last_hb >= self.heartbeat_interval:
                last_hb = now
                self._heartbeat()

    def _heartbeat(self) -> None:
        """Write a heartbeat frame and call `on_heartbeat`; warn once."""

        try:
            self._write(fmt.heartbeat_frame(time.time()))

            if self._on_heartbeat is not None:
                self._on_heartbeat()
        except Exception as exc:  # pragma: no cover - never break training
            self._warn_once("heartbeat", f"{NAME}: heartbeat failed: {exc!r}")

    def _id(self, name: str, out: list[bytes]) -> int:
        """Return the id of `name`, adding a `NAME` frame to `out` if new."""
        mid = self._ids.get(name)

        if mid is None:
            mid = self._ids[name] = len(self._ids)
            out.append(fmt.name_frame(mid, name))

        return mid

    def _update_summary(self, name: str, step: int, v: float) -> None:
        """Fold one value into `name`'s running summary (hold the lock)."""
        s = self._summary.get(name)

        if s is None:
            s = self._summary[name] = [v, step, math.inf, -math.inf, 0, 0]

        s[0] = v
        s[1] = step
        s[4] += 1

        if v - v == 0:  # finite
            if v < s[2]:
                s[2] = v

            if v > s[3]:
                s[3] = v
        else:
            s[5] += 1

    def _drain(self) -> None:
        """Encode everything queued and append it to the log in one write."""
        q = self.queue

        if not q:
            return

        ids, steps, times, values = (
            array("I"),
            array("q"),
            array("d"),
            array("d"),
        )
        out: list[bytes] = []
        known = dict(self._ids)  # restored if the batch cannot be written
        markers: list[threading.Event] = []

        try:
            with self.summary_lock:
                while q:
                    item = q.popleft()
                    kind = item[0]

                    if kind == _FLUSH:
                        markers.append(item[1])
                        continue

                    if kind == SCALARS or kind == _OWN:
                        _, step, t, data = item

                        # add_scalar queues a flat snapshot; the run's own
                        # scalars may nest
                        pairs = (
                            data.items() if kind == SCALARS else _flatten(data)
                        )

                        for name, raw in pairs:
                            if (
                                kind == SCALARS
                                and self.reserved
                                and name not in self._ids
                                and name.startswith(self.reserved)
                            ):
                                self._warn_reserved(name)

                            try:
                                v = _to_float(raw)
                            except (TypeError, ValueError):
                                self._warn_once(
                                    name,
                                    f"{NAME}: skipping {name!r}: cannot "
                                    "convert "
                                    f"{type(raw).__name__} to float (use "
                                    "add_text for strings)",
                                )
                                continue

                            ids.append(self._id(name, out))
                            steps.append(step)
                            times.append(t)
                            values.append(v)

                            # band bounds stay out of the summary
                            if "\x1f" not in name:
                                self._update_summary(name, step, v)
                    elif kind == _TEXT:
                        _, key, step, t, text = item
                        out.append(
                            fmt.text_frame(self._id(key, out), step, t, text)
                        )
                    else:
                        _, key, step, t, producer, meta = item

                        try:
                            produced = producer()
                        except Exception as exc:
                            self._warn_once(
                                key,
                                f"{NAME}: could not encode {key!r}: {exc!r}",
                            )
                            continue

                        # Producers return (bytes, mime) or (bytes, mime, extra
                        # meta)
                        data_bytes, mime = produced[0], produced[1]
                        extra = produced[2] if len(produced) > 2 else {}

                        try:
                            offset = self._append_pack(data_bytes)
                        # only this item is lost, not the batch
                        except OSError as exc:
                            self._warn_once(
                                key,
                                f"{NAME}: could not store {key!r}: {exc!r}",
                            )
                            continue

                        meta = {"mime": mime, **meta, **extra}
                        out.append(
                            fmt.media_frame(
                                self._id(key, out),
                                step,
                                t,
                                offset,
                                len(data_bytes),
                                json.dumps(meta, default=str),
                            )
                        )

            if ids:
                out.append(fmt.scalars_frame(ids, steps, times, values))

            if out:
                self._write(b"".join(out))
        except Exception as exc:  # never break training
            # The batch's NAME frames were not written: forget its new ids, so
            # the next batch declares them again instead of using undeclared
            # ids.
            with self.summary_lock:
                self._ids = known

            self._warn_once(
                "drain", f"{NAME}: failed to write a batch: {exc!r}"
            )
        finally:
            for done in markers:
                done.set()

    def _warn_reserved(self, name: str) -> None:
        """Warn once that a scalar uses a prefix the run keeps for itself."""
        prefix = next(p for p in self.reserved if name.startswith(p))
        self._warn_once(
            name,
            f"{NAME}: {name!r} starts with {prefix!r}, which this run keeps "
            "for its own "
            "scalars (timers and system metrics); it is logged, but the "
            "viewer may treat "
            "it as one of them. Use run.timer() for timings, another name, "
            "or other "
            "prefixes with init(timing_prefix=..., system_prefix=...).",
        )

    def _write(self, data: bytes) -> None:
        """Append whole frames or nothing: a failed write is cut back off.

        A write cut short (a full disk, a network filesystem hiccup) would
        leave a torn frame, and readers stop at the first one, so every later
        frame of the session would be lost. The file is truncated back to its
        size before the write, and the next write starts on a frame boundary.

        Raises:
            OSError: If the write fails (after the file was cut back).
        """
        fd = self._f.fileno()
        start = os.fstat(fd).st_size
        view = memoryview(data)

        try:
            while view:
                n = self._f.write(view)

                # an unbuffered write that wrote nothing
                if not n:  # pragma: no cover
                    raise OSError("short write")

                view = view[n:]
        except BaseException:
            try:
                os.ftruncate(fd, start)
            except OSError:  # pragma: no cover - nothing more to do
                pass

            raise

    def _append_pack(self, data: bytes) -> int:
        """Append `data` to the media pack and return its byte offset."""

        if self._pack is None:
            self._pack = open(self.pack_path, "ab")

        offset = self._pack.seek(0, os.SEEK_END)
        self._pack.write(data)
        # pack bytes land before the index frame that points at them
        self._pack.flush()
        return offset

    def _warn_once(self, key: str, message: str) -> None:
        """Emit `message` as a `RuntimeWarning` the first time `key` comes."""

        if key not in self._warned:
            self._warned.add(key)
            warnings.warn(message, RuntimeWarning, stacklevel=2)
