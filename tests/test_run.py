"""The Python API: init, log, finish, resume, fork, ranks and crash safety."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import textwrap
import time
import warnings
from pathlib import Path

import numpy as np
import pytest

import nuboard as nb
from nuboard._media import histogram_bytes, points_bytes, pr_curve_bytes
from nuboard.catalog import effective_status
from nuboard.jobs import read_meta
from nuboard.reader import RunReader


def test_init_creates_self_contained_folder(tmp_path):
    with nb.init(
        "proj",
        run_name="base line:1",
        config={"lr": 1e-3, "opt": {"b": [0.9, 0.95]}},
    ) as run:
        run.add_scalar({"loss": 1.0, "nested": {"acc": 0.5}}, step=0)

    assert run.path.parent.parent == tmp_path / "exp" / "proj"
    assert re.fullmatch(r"\d{8}T\d{4}-[0-9a-f]{8}", run.id)
    assert ":" not in run.id
    meta = json.loads((run.path / "run.json").read_text("utf-8"))
    assert meta["name"] == "base line:1"
    assert meta["format_version"] == nb.FORMAT_VERSION
    assert meta["status"] == "finished"
    assert meta["config"]["opt"]["b"] == [0.9, 0.95]
    assert meta["summary"]["nested/acc"]["last"] == 0.5
    assert {"requirements.txt", "command.txt"} <= set(
        os.listdir(run.path / "files")
    )
    assert "config.json" not in os.listdir(run.path / "files")

    for f in run.path.rglob("*"):  # nothing points outside the folder
        if f.is_file() and f.suffix in (".json", ".txt"):
            assert str(tmp_path / "exp" / "other") not in f.read_text(
                "utf-8", errors="ignore"
            )


def test_add_file_copies_files_and_folders(tmp_path):
    (tmp_path / "config.yaml").write_text("lr: 0.001\n", "utf-8")
    hydra = tmp_path / ".hydra"
    (hydra / "sub").mkdir(parents=True)
    (hydra / "config.yaml").write_text("model: vit\n", "utf-8")
    (hydra / "sub" / "overrides.yaml").write_text("- lr=0.1\n", "utf-8")
    (hydra / "empty").mkdir()

    with nb.init("files", capture_env=False) as run:
        files = run.path / "files"
        assert run.add_file(tmp_path / "config.yaml") == files / "config.yaml"
        assert (
            run.add_file(tmp_path / "config.yaml", "cfg/train.yaml")
            == files / "cfg/train.yaml"
        )
        assert run.add_file(hydra, "hydra") == files / "hydra"
        assert run.add_file(hydra) == files / ".hydra"
        run.add_file(tmp_path / "config.yaml")  # overwrites in place

    assert (files / "config.yaml").read_text("utf-8") == "lr: 0.001\n"
    assert (files / "cfg" / "train.yaml").read_text("utf-8") == "lr: 0.001\n"
    assert (files / "hydra" / "config.yaml").read_text(
        "utf-8"
    ) == "model: vit\n"
    assert (files / "hydra" / "sub" / "overrides.yaml").read_text(
        "utf-8"
    ) == "- lr=0.1\n"
    assert (files / ".hydra" / "sub" / "overrides.yaml").exists()
    assert not [p for p in files.rglob("*.tmp")]


def test_add_file_rejects_unsafe_names(tmp_path):
    (tmp_path / "a.toml").write_text("x = 1\n", "utf-8")
    run = nb.init("files", capture_env=False)

    for bad in (
        "../x",
        "a/../../x",
        str(tmp_path / "abs.toml"),
        "/abs.toml",
        "C:\\x",
        "",
        ".",
    ):
        with pytest.raises(ValueError):
            run.add_file(tmp_path / "a.toml", bad)

    with pytest.raises(FileNotFoundError):
        run.add_file(tmp_path / "missing.yaml")

    run.finish()
    assert not (run.path.parent / "x").exists()


def test_log_values_and_steps(tmp_path):
    run = nb.init("p", capture_env=False)
    run.add_scalar({"a": 1})  # step 0
    run.add_scalar({"a": 2})  # step 1
    run.add_scalar({"a": 3}, step=10)
    run.add_scalar({"a": 4})  # step 11
    import numpy as np

    run.add_scalar(
        {"np": np.float32(1.5), "flag": True, "nan": float("nan")}, step=12
    )

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        run.add_scalar({"bad": "text"}, step=13)
        run.flush()

    assert any("cannot convert" in str(w.message) for w in caught)
    run.finish()
    r = RunReader(run.path)
    steps, _, values = r.scalars("a")
    assert list(steps) == [0, 1, 10, 11]
    assert list(values) == [1, 2, 3, 4]
    assert r.scalars("np")[2][0] == 1.5
    summary = json.loads((run.path / "run.json").read_text())["summary"]
    assert summary["nan"]["last"] == "nan" and summary["nan"]["nonfinite"] == 1
    assert "bad" not in summary


def test_log_is_fast():
    run = nb.init("p", capture_env=False, compact=False)
    data = {f"metric_{i}": float(i) for i in range(50)}
    n = 5000
    t0 = time.perf_counter()

    for step in range(n):
        run.add_scalar(data, step=step)

    per_call = (time.perf_counter() - t0) / n
    run.finish()
    assert per_call < 50e-6, f"log() took {per_call * 1e6:.1f} µs"


def test_exception_marks_run_crashed():
    with pytest.raises(RuntimeError):
        with nb.init("p", capture_env=False) as run:
            run.add_scalar({"x": 1}, step=0)
            raise RuntimeError("boom")

    meta = json.loads((run.path / "run.json").read_text())
    assert meta["status"] == "crashed"
    assert "boom" in meta["exit"]["error"]


def test_process_killed_without_finish_keeps_flushed_data(tmp_path):
    src = str(os.path.join(os.path.dirname(nb.__file__), ".."))
    script = textwrap.dedent(f"""
        import os, sys, time
        sys.path.insert(0, {src!r})
        import nuboard as nb
        run = nb.init(
            "p",
            dir={str(tmp_path / "crash")!r},
            capture_env=False,
            flush_interval=0.05,
        )
        for i in range(1000):
            run.add_scalar({{"loss": 1.0 / (i + 1)}}, step=i)
        run.flush()
        print(run.path, flush=True)
        os._exit(1)  # no finish(), no atexit: like SIGKILL or a node failure
    """)
    out = subprocess.run(
        [sys.executable, "-c", script],
        capture_output=True,
        text=True,
        timeout=60,
    )
    path = out.stdout.strip().splitlines()[-1]
    reader = RunReader(path)
    steps, _, _ = reader.scalars("loss")
    assert len(steps) == 1000
    meta = json.loads(open(os.path.join(path, "run.json")).read())
    assert meta["status"] == "running"
    meta["heartbeat"] -= 3600
    assert effective_status(meta) == "lost"


def test_resume_new_session_later_wins():
    run = nb.init("p", run_name="r", capture_env=False)

    for s in range(10):
        run.add_scalar({"loss": 10.0 - s}, step=s)

    run.finish()

    with pytest.raises(FileExistsError):
        nb.init("p", run_id=run.id, capture_env=False)

    again = nb.init("p", run_id=run.id, resume="must", capture_env=False)
    assert again.session == 1

    for s in range(5, 8):  # restarted from a checkpoint at step 5
        again.add_scalar({"loss": 100.0 + s}, step=s)

    again.finish()
    steps, _, values = RunReader(run.path).scalars("loss")
    assert list(steps) == [0, 1, 2, 3, 4, 5, 6, 7]
    assert list(values[5:]) == [105.0, 106.0, 107.0]
    meta = json.loads((run.path / "run.json").read_text())
    assert len(meta["sessions"]) == 2

    with pytest.raises(FileNotFoundError):
        nb.init("p", run_id="nope", resume="must", capture_env=False)

    created = nb.init(
        "p", run_id="20250101T0000-c61e17cd", resume="auto", capture_env=False
    )
    created.finish()
    assert created.path.name == "20250101T0000-c61e17cd"


def test_fork_copies_history_up_to_step():
    parent = nb.init("p", capture_env=False)

    for s in range(10):
        parent.add_scalar({"loss": float(s)}, step=s)

    parent.finish()
    child = nb.init("p", fork_from=(parent.id, 4), capture_env=False)
    child.add_scalar({"loss": 40.0}, step=5)
    child.finish()
    steps, _, values = RunReader(child.path).scalars("loss")
    assert list(steps) == [0, 1, 2, 3, 4, 5]
    assert values[-1] == 40.0
    meta = json.loads((child.path / "run.json").read_text())
    assert meta["fork"] == {"run_id": parent.id, "step": 4}


def test_fork_of_a_resumed_run_takes_the_later_session_and_bands():
    parent = nb.init("p", capture_env=False)

    for s in range(6):
        parent.add_scalar("loss", float(s), step=s, low=s - 1.0, high=s + 1.0)

    parent.finish()
    resumed = nb.init("p", run_id=parent.id, resume="must", capture_env=False)
    # restarted from the step 3 checkpoint
    resumed.add_scalar("loss", 30.0, step=3)
    resumed.finish()
    child = nb.init("p", fork_from=(parent.id, 4), capture_env=False)
    child.finish()
    reader = RunReader(child.path)
    steps, _, values = reader.scalars("loss")
    assert list(steps) == [0, 1, 2, 3] and list(values) == [
        0.0,
        1.0,
        2.0,
        30.0,
    ]
    bounds = reader.bounds("loss")
    assert bounds is not None and list(bounds[0][:3]) == [-1.0, 0.0, 1.0]


def test_only_rank_zero_logs(monkeypatch, tmp_path):
    monkeypatch.setenv("WORLD_SIZE", "2")
    monkeypatch.setenv("TORCHELASTIC_RUN_ID", "job-42")
    monkeypatch.setenv("RANK", "0")
    r0 = nb.init("dist", run_name="ddp", capture_env=False)
    monkeypatch.setenv("RANK", "1")
    r1 = nb.init("dist", run_name="ddp", capture_env=False)
    assert r0.path == r1.path
    r0.add_scalar({"loss": 1.0}, step=0)
    r1.add_scalar({"loss": 2.0}, step=0)  # ignored: rank 1
    r1.add_text("samples", "hello", step=0)  # ignored too
    (tmp_path / "config.yaml").write_text("lr: 0.001\n", "utf-8")
    assert r1.add_file(tmp_path / "config.yaml") is None  # only rank 0 copies
    assert not (r1.path / "files" / "config.yaml").exists()
    r1.finish()
    r0.finish()
    reader = RunReader(r0.path)
    assert reader.scalar_names(rank=0) == ["loss"]
    assert reader.scalar_names(rank=1) == []
    assert reader.texts(rank=1) == []


def test_nonzero_rank_without_shared_id_is_a_quiet_no_op(monkeypatch):
    monkeypatch.setenv("WORLD_SIZE", "2")
    monkeypatch.setenv("RANK", "1")

    with pytest.warns(RuntimeWarning, match="will not log"):
        run = nb.init("dist2", capture_env=False)

    run.add_scalar({"x": 1.0}, step=0)
    run.finish()
    assert not (run.project_dir / "runs").exists()


def test_rank_detection_fallbacks(monkeypatch):
    from nuboard._env import detect_dist

    monkeypatch.setenv("SLURM_PROCID", "3")
    monkeypatch.setenv("SLURM_NTASKS", "8")
    monkeypatch.setenv("SLURM_JOB_ID", "1234")
    d = detect_dist()
    assert (d.rank, d.world_size, d.shared_id) == (3, 8, "1234")
    monkeypatch.setenv("RANK", "5")
    assert detect_dist().rank == 5


def test_text_and_media(tmp_path):
    import numpy as np

    run = nb.init("p", capture_env=False)
    run.add_text("gen", "once upon a time", step=1)
    run.add_image(
        "img", np.zeros((4, 5, 3), dtype=np.uint8), step=2, caption="black"
    )
    run.add_html("page", "<b>hi</b>", step=3)
    run.finish()
    r = RunReader(run.path)
    assert r.texts()[0].text == "once upon a time"
    media = r.media()
    assert [m.key for m in media] == ["img", "page"]
    png = r.read_media(media[0])
    import io

    from PIL import Image

    assert Image.open(io.BytesIO(png)).size == (5, 4)
    assert r.read_media(media[1]) == b"<b>hi</b>"


def test_point_clouds(tmp_path):
    import numpy as np

    run = nb.init("p", capture_env=False)
    xyz = np.arange(12, dtype="float64").reshape(4, 3)
    run.add_point_cloud(
        "scan", xyz, step=1, colors=np.full((4, 3), 0.5), caption="toy"
    )
    run.add_point_cloud("plain", [(0, 0, 0), (1, 2, 3)], step=1)
    run.add_point_cloud("named", xyz, step=1, axes=("x (m)", "y (m)", "z (m)"))
    run.add_point_cloud("shown", xyz, step=1, axes=True)

    with pytest.raises(ValueError, match="three names"):
        run.add_point_cloud("bad", xyz, axes=("x", "y"))

    with pytest.raises(ValueError, match="shape"):
        points_bytes(np.zeros((3, 2)))

    with pytest.raises(ValueError, match="rows"):
        points_bytes(xyz, colors=[(1, 2, 3)])

    run.finish()
    r = RunReader(run.path)
    scan, plain, named, shown = r.media()
    assert scan.meta["mime"] == "application/x-nuboard-points"
    assert (
        scan.meta["points"] == 4
        and scan.meta["colors"]
        and scan.meta["caption"] == "toy"
    )
    data = r.read_media(scan)
    assert np.frombuffer(data[:48], "<f4").tolist() == list(range(12))
    assert data[48:] == bytes([128] * 12)
    assert np.frombuffer(r.read_media(plain), "<f4").tolist() == [
        0,
        0,
        0,
        1,
        2,
        3,
    ]
    assert plain.meta["colors"] is False and "axes" not in plain.meta
    assert named.meta["axes"] == ["x (m)", "y (m)", "z (m)"]
    assert shown.meta["axes"] == ["x", "y", "z"]


def test_waveforms():
    rate = 8000
    wav = np.linspace(-0.5, 0.5, 800)
    vad = np.linspace(0, 1, 800)
    run = nb.init("w", capture_env=False)
    figure = nb.WaveformFigure(
        wav, rate, {"vad": vad, "gain": -vad}, caption="c"
    )
    run.add_figure("vad", figure, step=2)
    vad[:] = 7  # the call copied its input
    run.add_figure(
        "one", nb.WaveformFigure(wav[None], rate, wav, range=(0, 0.5)), step=2
    )

    with pytest.raises(ValueError, match="one value per sample"):
        run.add_figure("bad", nb.WaveformFigure(wav, rate, vad[:-1]))

    with pytest.raises(ValueError, match="low to high"):
        run.add_figure("bad", nb.WaveformFigure(wav, rate, vad, range=(1, 0)))

    run.finish()
    r = RunReader(run.path)
    two, one = r.media()
    assert (
        two.meta["mime"] == "application/x-nuboard-waveform"
        and two.meta["kind"] == "figure"
    )
    assert two.meta["signals"] == ["vad", "gain"] and two.meta["range"] == [
        -1.0,
        1.0,
    ]
    assert two.meta["samples"] == 800 and two.meta["sample_rate"] == rate
    assert two.meta["caption"] == "c"
    data = r.read_media(two)
    n = two.meta["audio_bytes"]
    assert data[:4] == b"RIFF" and len(data) == n + 2 * 800 * 4
    signals = np.frombuffer(data[n:], "<f4").reshape(2, 800)
    assert np.allclose(signals[0], np.linspace(0, 1, 800)) and np.allclose(
        signals[1], -signals[0]
    )
    assert one.meta["signals"] == ["signal"] and one.meta["range"] == [
        0.0,
        0.5,
    ]
    assert two.meta["regions"] is None


def test_waveform_regions():
    rate = 8000
    wav = np.zeros(800)
    run = nb.init("w", capture_env=False)
    classes = np.array([0, 0, 1, 1, 1, 0, 2, 2, 2, 2])  # one per 10 ms frame
    regions = {
        "target": [(0.05, 0.08, "speech"), (0.0, 0.02, "music")],
        "predicted": (classes, ["silence", "speech", "music"], 0.01),
        # labels that can be on at once: a multi-hot row per frame
        "events": ([[1, 0], [1, 1], [0, 1], [0, 0]], ["dog", "bark"], 0.1),
    }
    run.add_figure(
        "vad", nb.WaveformFigure(wav, rate, wav, regions=regions), step=0
    )
    classes[:] = 0  # converted when logged

    with pytest.raises(ValueError, match="ends before it starts"):
        run.add_figure(
            "bad",
            nb.WaveformFigure(
                wav, rate, wav, regions={"t": [(0.5, 0.2, "x")]}
            ),
        )

    with pytest.raises(ValueError, match="class id 3 has no name"):
        bad = {"t": (np.array([0, 3]), ["a", "b"], 0.01)}
        run.add_figure("bad", nb.WaveformFigure(wav, rate, wav, regions=bad))

    with pytest.raises(ValueError, match="one value per name"):
        bad = {"t": ([[1, 0, 1]], ["a", "b"], 0.01)}
        run.add_figure("bad", nb.WaveformFigure(wav, rate, wav, regions=bad))

    with pytest.raises(ValueError, match="frame length must be positive"):
        bad = {"t": ([0, 1], ["a", "b"], 0)}
        run.add_figure("bad", nb.WaveformFigure(wav, rate, wav, regions=bad))

    with pytest.raises(TypeError, match="positional"):
        nb.WaveformFigure(wav, rate, wav, (0, 1))  # type: ignore[misc]  # range is keyword-only

    run.finish()
    [item] = RunReader(run.path).media()
    # in time order, and the frames of one class merged into one segment
    assert item.meta["regions"] == {
        "target": [[0.0, 0.02, "music"], [0.05, 0.08, "speech"]],
        "predicted": [
            [0.0, 0.02, "silence"],
            [0.02, 0.05, "speech"],
            [0.05, 0.06, "silence"],
            [0.06, 0.1, "music"],
        ],
        "events": [[0.0, 0.2, "dog"], [0.1, 0.3, "bark"]],
    }


def test_histograms():
    import numpy as np

    run = nb.init("h", capture_env=False)
    weights = np.array([[0.0, 1.0], [1.0, 3.0], [np.nan, 2.0]])
    run.add_histogram("w", weights, step=3, bins=3)
    weights[:] = 0  # the call copied its input
    run.add_histogram(
        "plain",
        [1, 2, 2, 3, 10],
        step=3,
        bins=[0, 2, 4],
        weights=[1, 1, 1, 2, 5],
    )

    with pytest.raises(ValueError, match="increasing"):
        histogram_bytes([1.0], bins=[1, 1])

    run.finish()
    r = RunReader(run.path)
    w, plain = r.media()
    assert (
        w.meta["kind"] == "histogram"
        and w.meta["bins"] == 3
        and w.meta["count"] == 5
    )
    data = json.loads(r.read_media(w))
    assert data["edges"] == [0, 1, 2, 3] and data["counts"] == [1, 2, 2]
    assert data["nonfinite"] == 1 and data["min"] == 0 and data["max"] == 3
    assert data["mean"] == pytest.approx(1.4)
    assert data["std"] == pytest.approx(np.std([0, 1, 1, 3, 2]))

    # pure Python, with weights: 10 lies outside the edges
    data = json.loads(r.read_media(plain))
    assert (
        data["counts"] == [1, 4]
        and data["outside"] == 5
        and data["count"] == 10
    )
    assert data["mean"] == pytest.approx((1 + 2 + 2 + 6 + 50) / 10)


def test_pr_curves():
    import numpy as np

    run = nb.init("p", capture_env=False)
    labels = np.array([1, 0, 1, 1, 0])
    scores = np.array([0.9, 0.8, 0.4, 0.1, 0.05])
    run.add_pr_curve("pr/cat", labels, scores, step=2, num_thresholds=5)
    labels[:] = 0  # the call copied its inputs

    with pytest.raises(ValueError, match="same"):
        pr_curve_bytes([1, 0], [0.5])

    run.finish()
    r = RunReader(run.path)
    (item,) = r.media()
    assert item.meta["kind"] == "pr" and item.meta["positives"] == 3
    data = json.loads(r.read_media(item))
    assert data["tp"] == [3, 2, 1, 1, 0] and data["fp"] == [2, 1, 1, 1, 0]
    assert data["fn"] == [0, 1, 2, 2, 3] and data["tn"] == [0, 1, 1, 1, 2]
    assert data["precision"][2] == 0.5 and data["recall"][1] == pytest.approx(
        2 / 3, abs=1e-6
    )
    assert data["precision"][-1] == 1.0  # nothing predicted positive


def test_tables_with_media_cells(tmp_path):
    import numpy as np

    run = nb.init("t", capture_env=False)
    wav = np.zeros(800)
    rows = [
        {
            "file": "a",
            "pesq": np.float32(2.5),
            "ok": True,
            "clip": nb.Audio(wav, sample_rate=8000),
        },
        {"file": "b", "pesq": float("nan"), "ok": False, "note": "loud"},
    ]
    run.add_table("eval/samples", rows, step=3)
    run.add_table(
        "eval/samples", {"file": ["a", "b"], "pesq": [2.7, 1.9]}, step=4
    )

    with pytest.raises(ValueError, match="row_id"):
        run.add_table("eval/samples", rows, row_id="nope")

    run.finish()
    r = RunReader(run.path)
    cell, first, _ = r.media()
    assert cell.key == "eval/samples#0/clip" and cell.meta["kind"] == "cell"
    assert cell.meta["mime"] == "audio/wav" and cell.step == 3
    data = json.loads(r.read_media(first))
    types = {c["name"]: c["type"] for c in data["columns"]}
    assert types == {
        "file": "text",
        "pesq": "number",
        "ok": "bool",
        "clip": "audio",
        "note": "text",
    }
    assert data["id"] == "file" and first.meta["rows"] == 2
    assert data["rows"][1] == ["b", None, False, None, "loud"]
    assert data["rows"][0][3] == {"$cell": "eval/samples#0/clip"}
    handle = nb.load("t").runs()[0]
    assert handle.table("eval/samples") == [
        {"file": "a", "pesq": 2.7},
        {"file": "b", "pesq": 1.9},
    ]
    assert handle.table("eval/samples", step=3)[0]["pesq"] == pytest.approx(
        2.5
    )
    assert handle.table("nothing") == []


def test_matplotlib_figure():
    import matplotlib

    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    fig, ax = plt.subplots()
    ax.plot([1, 2, 3])
    run = nb.init("p", capture_env=False)
    run.add_figure("fig", fig, step=0)
    run.finish()
    r = RunReader(run.path)
    assert r.media()[0].meta["mime"] == "image/svg+xml"
    assert b"<svg" in r.read_media(r.media()[0])


def test_audio_arrays_files_and_bytes(tmp_path):
    import io
    import wave

    import numpy as np

    t = np.arange(8000) / 16000
    mono = np.sin(2 * np.pi * 440 * t).astype("float32")
    stereo = np.stack([mono, -mono])  # (channels, samples)
    run = nb.init("p", capture_env=False)
    run.add_audio("mono", mono, step=0, sample_rate=16000, caption="a440")
    run.add_audio("stereo", stereo, step=0, sample_rate=16000)
    path = tmp_path / "clip.flac"
    path.write_bytes(b"fLaC" + b"\0" * 64)
    run.add_audio("file", path, step=1)
    run.finish()
    r = RunReader(run.path)
    m, st, f = r.media()
    assert m.meta == {
        "mime": "audio/wav",
        "kind": "audio",
        "caption": "a440",
        "sample_rate": 16000,
        "channels": 1,
        "duration": 0.5,
    }

    with wave.open(io.BytesIO(r.read_media(m))) as w:
        frames = np.frombuffer(w.readframes(8000), "<i2")
        assert (w.getsampwidth(), w.getnframes()) == (2, 8000)

    assert abs(frames.max() - 32767) <= 1
    assert st.meta["channels"] == 2 and st.meta["duration"] == 0.5
    assert f.meta["mime"] == "audio/flac" and r.read_media(f).startswith(
        b"fLaC"
    )


def test_audio_needs_a_sample_rate_for_arrays():
    import numpy as np

    from nuboard._media import audio_bytes

    with pytest.raises(ValueError, match="sample_rate"):
        audio_bytes(np.zeros(10), None)

    with pytest.raises(ValueError, match="unrecognized"):
        audio_bytes(b"not audio", None)


def test_figure_spec_dicts():
    from nuboard._media import figure_bytes

    vega = {
        "$schema": "https://vega.github.io/schema/vega-lite/v6.json",
        "mark": "bar",
    }
    plotly = {"data": [{"type": "bar", "y": [1, 2]}], "layout": {}}
    assert figure_bytes(vega)[1] == "application/vnd.vegalite+json"
    assert figure_bytes(plotly)[1] == "application/vnd.plotly.v1+json"

    with pytest.raises(TypeError):
        figure_bytes({"mark": "bar"})


def test_artifacts():
    src_dir = os.path.join(os.environ["NUBOARD_DIR"], "..", "data")
    os.makedirs(src_dir)

    with open(os.path.join(src_dir, "a.txt"), "w") as f:
        f.write("hello")

    run = nb.init("p", capture_env=False)
    a1 = run.add_artifact("ds", src_dir, type="dataset", metadata={"rows": 1})
    a2 = run.add_artifact("ds", src_dir, type="dataset")
    assert (a1.version, a2.version) == (1, 2)
    assert a1.manifest["files"][0]["sha256"].startswith("2cf24dba")
    used = run.use_artifact("ds:v1")
    latest = run.use_artifact("ds")
    run.finish()
    assert used.version == 1 and latest.version == 2
    assert (used.files / "a.txt").read_text() == "hello"
    meta = json.loads((run.path / "run.json").read_text())
    assert meta["inputs"] == [
        {"artifact": "ds", "version": 1},
        {"artifact": "ds", "version": 2},
    ]
    assert len(meta["outputs"]) == 2


def test_reference_artifacts_across_projects(tmp_path):
    data = tmp_path / "store" / "fineweb"
    data.mkdir(parents=True)
    (data / "a.txt").write_text("hello")
    shared = nb.add_artifact(
        "datasets", "fineweb", data, type="dataset", reference=True
    )
    assert shared.manifest["producer_run"] is None
    assert shared.manifest["reference"] == str(data.resolve())
    assert "sha256" not in shared.manifest["files"][0]
    assert not (shared.path / "files").exists()  # nothing copied
    hashed = nb.add_artifact(
        "datasets", "fineweb", data / "a.txt", reference=True, checksum=True
    )
    assert hashed.manifest["files"][0]["sha256"].startswith("2cf24dba")
    assert hashed.files == data.resolve()  # a file's folder, as for copies

    with nb.init("llm", capture_env=False) as run:
        used = run.use_artifact("datasets/fineweb:v1")
        run.add_artifact("registry/model", data / "a.txt", type="checkpoint")

    assert (used.files / "a.txt").read_text() == "hello"
    meta = json.loads((run.path / "run.json").read_text())
    entry = {"artifact": "fineweb", "version": 1, "project": "datasets"}
    assert meta["inputs"] == [{**entry, "project_path": "../datasets"}]
    assert meta["outputs"][0]["project"] == "registry"
    assert nb.get_artifact("registry/model").manifest["producer_run"] == run.id

    (data / "a.txt").write_text("changed!")

    with pytest.warns(UserWarning, match=r"fineweb:v1: changed: a\.txt"):
        nb.get_artifact("datasets/fineweb:v1")

    (data / "a.txt").unlink()
    assert nb.get_artifact("datasets/fineweb:v1").verify() == [
        "missing: a.txt"
    ]


def test_reference_relative_to_each_machines_data_folder(
    tmp_path, monkeypatch
):
    for machine in ("laptop", "cluster"):
        (tmp_path / machine / "fw").mkdir(parents=True)
        (tmp_path / machine / "fw" / "a.txt").write_text("hello")

    monkeypatch.setenv("NUBOARD_DATA_DIR", str(tmp_path / "laptop"))
    art = nb.add_artifact(
        "datasets", "fw", tmp_path / "laptop" / "fw", reference=True
    )
    assert art.manifest["reference"] == "${NUBOARD_DATA_DIR}/fw"
    one = nb.add_artifact(
        "datasets", "fw", tmp_path / "laptop" / "fw" / "a.txt", reference=True
    )
    assert one.manifest["reference"] == "${NUBOARD_DATA_DIR}/fw/a.txt"
    monkeypatch.setenv("NUBOARD_DATA_DIR", str(tmp_path / "cluster"))
    assert (
        nb.get_artifact("datasets/fw:v2").files == tmp_path / "cluster" / "fw"
    )
    # another copy, other mtimes
    assert nb.get_artifact("datasets/fw:v1").verify() == []
    monkeypatch.setenv("HOME", str(tmp_path / "laptop"))
    # as a shell profile may leave it
    monkeypatch.setenv("NUBOARD_DATA_DIR", "~")
    home = nb.add_artifact("datasets", "fw", "~/fw", reference=True)
    assert home.manifest["reference"] == "${NUBOARD_DATA_DIR}/fw"
    assert home.files == tmp_path / "laptop" / "fw"
    # any variable works when written in the path
    monkeypatch.setenv("DATA", str(tmp_path / "laptop"))
    own = nb.add_artifact("datasets", "fw", "${DATA}/fw", reference=True)
    assert own.manifest["reference"] == "${DATA}/fw"
    monkeypatch.delenv("DATA")

    with pytest.warns(UserWarning, match="DATA is not set"):
        nb.get_artifact("datasets/fw:v4")


def test_add_scalar_takes_one_value_or_several(tmp_path):
    run = nb.init("p", dir=tmp_path, capture_env=False)
    run.add_scalar("loss", 1.0, step=0)
    run.add_scalar({"loss": 0.5, "train": {"acc": 0.7}}, step=1)
    run.add_scalar({"loss": 0.25}, 2)  # a positional value is the step
    run.add_scalar("loss", 0.2)  # the next step
    run.add_scalar({"loss": 0.1})  # the same, under its old name

    with pytest.raises(TypeError, match="needs a value"):
        run.add_scalar("loss")

    # removed in 0.13; add_scalar is the one way
    assert not hasattr(run, "log")

    run.finish()
    reader = RunReader(run.path)
    steps, _, values = reader.scalars("loss")
    assert steps.tolist() == [0, 1, 2, 3, 4]
    assert values.tolist() == [1.0, 0.5, 0.25, 0.2, 0.1]
    assert reader.scalar_names() == ["loss", "train/acc"]


def test_video_arrays_batches_and_files(tmp_path):
    import io

    import numpy as np
    from PIL import Image

    from nuboard._media import video_bytes, video_frames

    run = nb.init("p", capture_env=False)
    clip = np.zeros((6, 8, 10, 3), dtype=np.uint8)
    clip[:, :, :, 0] = np.arange(6)[:, None, None] * 40
    run.add_video("clip", clip, step=1, fps=12, caption="red ramp")
    # N,T,C,H,W
    run.add_video("batch", np.ones((3, 4, 3, 8, 10), dtype="float32"), step=1)
    mp4 = tmp_path / "x.mp4"
    mp4.write_bytes(b"\x00\x00\x00\x18ftypisom" + bytes(16))
    run.add_video("file", mp4, step=1)

    with pytest.raises(ValueError, match="unrecognized video"):
        video_bytes(b"hello")

    run.finish()
    r = RunReader(run.path)
    clip_m, batch_m, file_m = r.media()
    assert (
        clip_m.meta["mime"] == "image/apng" and clip_m.meta["kind"] == "video"
    )
    assert clip_m.meta["frames"] == 6 and clip_m.meta["fps"] == 12
    assert clip_m.meta["caption"] == "red ramp"
    img = Image.open(io.BytesIO(r.read_media(clip_m)))
    assert img.n_frames == 6 and img.size == (10, 8)
    img.seek(5)
    assert img.convert("RGB").getpixel((0, 0)) == (200, 0, 0)
    # a 2x2 grid
    assert (batch_m.meta["width"], batch_m.meta["height"]) == (20, 16)
    assert file_m.meta["mime"] == "video/mp4"
    # T,C,H,W
    assert video_frames(np.zeros((2, 3, 5, 6))).shape == (2, 5, 6, 3)


def test_torch_tensors_are_copied_on_the_calling_thread():
    torch = pytest.importorskip("torch")
    import numpy as np

    run = nb.init("p", capture_env=False)
    img = torch.zeros(3, 4, 5)
    run.add_image("img", img, step=0)
    # changing the buffer after the call must not change what was logged
    img.fill_(1.0)
    run.add_scalar("loss", torch.tensor(0.5), step=0)
    run.add_scalar({"lr": torch.tensor(1e-3, dtype=torch.bfloat16)}, step=0)
    run.add_histogram("w", torch.randn(100, dtype=torch.bfloat16), step=0)
    run.add_point_cloud("pc", torch.arange(12.0).reshape(4, 3), step=0)
    run.add_audio("a", torch.zeros(800), step=0, sample_rate=8000)
    run.add_video("v", torch.rand(2, 4, 3, 6, 6), step=0)  # N,T,C,H,W
    run.finish()

    import io

    from PIL import Image

    r = RunReader(run.path)
    assert r.scalars("loss")[2].tolist() == [0.5]
    assert abs(r.scalars("lr")[2][0] - 1e-3) < 1e-5
    by_key = {m.key: m for m in r.media()}
    assert set(by_key) == {"img", "w", "pc", "a", "v"}
    pixels = np.asarray(Image.open(io.BytesIO(r.read_media(by_key["img"]))))
    assert pixels.max() == 0
    assert np.frombuffer(r.read_media(by_key["pc"]), "<f4").tolist() == list(
        range(12)
    )
    assert by_key["v"].meta["frames"] == 4


def test_add_scalar_band_needs_both_bounds_and_a_single_name():
    import numpy as np

    run = nb.init("p", capture_env=False)

    with pytest.raises(TypeError):
        run.add_scalar("loss", 1.0, low=0.5)

    with pytest.raises(TypeError):
        run.add_scalar({"loss": 1.0}, low=0.5, high=2.0)

    run.add_scalar("loss", 1.0, step=0, low=0.5, high=2.0)
    run.add_scalar("loss", 0.8, step=1)  # a point without a band
    run.finish()
    reader = RunReader(run.path)
    assert reader.scalar_names() == ["loss"]
    assert len(reader.scalar_names(bands=True)) == 3
    low, high = reader.bounds("loss")
    np.testing.assert_array_equal(low, [0.5, np.nan])
    np.testing.assert_array_equal(high, [2.0, np.nan])
    assert set(reader.meta()["summary"]) == {"loss"}


def test_add_scalar_baseline_is_saved_and_replaced():
    run = nb.init("p", capture_env=False)

    with pytest.raises(TypeError):
        run.add_scalar_baseline("val/pesq", 2.3, high=2.5)

    with pytest.raises(TypeError):
        run.add_scalar_baseline({"val/pesq": 2.3}, low=2.1, high=2.5)

    with pytest.raises(ValueError):
        run.add_scalar_baseline("val/pesq", float("nan"))

    run.add_scalar_baseline("val/pesq", 2.3, low=2.1, high=2.5)
    run.add_scalar_baseline({"val/stoi": 0.8, "val/pesq": 2.4})
    saved = json.loads((run.path / "run.json").read_text())["baselines"]
    assert saved == {"val/pesq": {"value": 2.4}, "val/stoi": {"value": 0.8}}
    run.finish()


def test_a_helper_job_logs_into_the_run_without_touching_its_state():
    train = nb.init(
        "p", run_name="big", capture_env=False, system_metrics=False
    )
    train.add_scalar({"train/loss": 1.0}, step=0)
    train.flush()
    train._on_heartbeat()  # puts the summary in run.json

    with pytest.raises(FileNotFoundError, match="leave out job"):
        nb.init("p", run_id="20250101T0000-0dd62557", job="eval")

    ev = nb.init(
        "p",
        run_id=train.id,
        job="eval",
        capture_env=False,
        system_metrics=False,
    )
    assert ev.job == "eval" and ev.path == train.path

    with pytest.raises(RuntimeError, match="already running"):
        nb.init("p", run_id=train.id, job="eval", capture_env=False)

    with pytest.warns(
        UserWarning, match="train/loss is also logged by the main job"
    ):
        ev.add_scalar({"train/loss": 5.0}, step=99)

    for epoch in range(3):
        train.add_scalar({"train/loss": 1.0 / (epoch + 1)}, step=epoch * 10)
        ev.add_scalar({"eval/score": float(epoch)}, step=epoch * 10)

    ev.add_image("eval/sample", np.zeros((4, 4, 3), np.uint8), step=0)
    ev.add_scalar_baseline("eval/score", 0.5)
    ev.finish()  # the main job still runs: its status is untouched
    main = json.loads((train.path / "run.json").read_text())
    assert main["status"] == "running" and "eval/score" not in main["summary"]
    assert "baselines" not in main
    job = json.loads((train.path / "jobs" / "eval.json").read_text())
    assert job["status"] == "finished" and "eval/score" in job["summary"]
    # the main job compacts when it ends
    assert not (train.path / "data.parquet").exists()

    train.flush()
    train._on_heartbeat()
    meta = read_meta(train.path)
    assert meta is not None and meta["status"] == "running"
    assert [j["job"] for j in meta["jobs"]] == ["eval"]
    assert meta["summary"]["eval/score"]["last"] == 2.0
    # the main job wins
    assert meta["summary"]["train/loss"]["last"] == pytest.approx(1 / 3)
    assert meta["baselines"]["eval/score"]["value"] == 0.5

    reader = RunReader(train.path)
    assert list(reader.scalars("eval/score")[0]) == [0, 10, 20]
    (img,) = reader.media("eval/sample")
    assert img.pack.endswith(f".s{ev.session}.pack")
    assert reader.read_media(img)[:4] == b"\x89PNG"

    again = nb.init(
        "p",
        run_id=train.id,
        job="eval",
        capture_env=False,
        system_metrics=False,
    )
    assert again.session > ev.session  # a restart continues the job
    again.finish()
    train.finish()
    assert (
        len(
            json.loads((train.path / "jobs" / "eval.json").read_text())[
                "sessions"
            ]
        )
        == 2
    )
    # the last job to end compacts
    assert (train.path / "data.parquet").exists()
    after = RunReader(train.path)
    assert after.parquet is not None
    assert list(after.scalars("eval/score")[0]) == [0, 10, 20]


@pytest.fixture
def machine_zone(monkeypatch):
    """Set this process's local time zone, as in another country."""

    if not hasattr(time, "tzset"):
        pytest.skip("time.tzset is not available on Windows")

    def use(zone: str) -> None:
        monkeypatch.setenv("TZ", zone)
        time.tzset()

    yield use
    monkeypatch.undo()
    time.tzset()


def test_sessions_record_the_machine_offset_and_host(machine_zone):
    import datetime as dt
    import socket

    # a run started in Santiago in July (UTC-04:00) and resumed in Berlin
    # (UTC+02:00)
    july = dt.datetime(2026, 7, 15, 12, tzinfo=dt.timezone.utc).timestamp()
    machine_zone("America/Santiago")
    run = nb.init("p", system_metrics=False, _started=july)
    run.add_scalar({"loss": 1.0}, step=0)
    run.finish(_ended=july + 60)

    machine_zone("Europe/Berlin")
    again = nb.init(
        "p",
        run_id=run.id,
        resume="must",
        capture_env=False,
        system_metrics=False,
    )
    again.finish()

    sessions = json.loads((run.path / "run.json").read_text())["sessions"]
    assert (
        sessions[0]["utc_offset"] == sessions[0]["utc_offset_end"] == -4 * 3600
    )
    assert sessions[0]["host"] == socket.gethostname()
    assert "host" not in sessions[1]  # capture_env=False leaves the host out
    expected = (
        dt.datetime.fromtimestamp(sessions[1]["started"])
        .astimezone()
        .utcoffset()
    )
    assert expected is not None
    assert sessions[1]["utc_offset"] == int(expected.total_seconds())
    # Berlin, winter or summer
    assert sessions[1]["utc_offset"] in (3600, 7200)

    # the run id holds the same offset: local 08:00 at 12:00 UTC
    assert run.id.startswith("20260715T0800-")


def test_session_offset_follows_daylight_saving(machine_zone):
    import datetime as dt

    machine_zone("America/Santiago")
    january = dt.datetime(2026, 1, 15, 12, tzinfo=dt.timezone.utc).timestamp()
    run = nb.init(
        "p", capture_env=False, system_metrics=False, _started=january
    )
    # ended in August, after the clocks went back
    run.finish(_ended=january + 200 * 86400)

    session = json.loads((run.path / "run.json").read_text())["sessions"][0]
    assert session["utc_offset"] == -3 * 3600
    assert session["utc_offset_end"] == -4 * 3600


def test_runs_without_session_offsets_still_load(tmp_path):
    run = nb.init("p", capture_env=False, system_metrics=False)
    run.add_scalar({"loss": 1.0}, step=0)
    run.finish()
    path = run.path / "run.json"
    meta = json.loads(path.read_text())

    # as written by versions before the offset was recorded
    for s in meta["sessions"]:
        s.pop("utc_offset", None)
        s.pop("utc_offset_end", None)
        s.pop("host", None)

    path.write_text(json.dumps(meta))
    again = nb.init(
        "p",
        run_id=run.id,
        resume="must",
        capture_env=False,
        system_metrics=False,
    )
    again.finish()
    sessions = json.loads(path.read_text())["sessions"]
    assert "utc_offset" not in sessions[0]
    assert "utc_offset" in sessions[1]
    assert list(RunReader(run.path).scalars("loss")[0]) == [0]


def test_second_run_in_one_distributed_job_gets_its_own_id(monkeypatch):
    import nuboard.run as nbrun

    monkeypatch.setattr(nbrun, "_shared_inits", {})
    monkeypatch.setenv("WORLD_SIZE", "2")
    monkeypatch.setenv("RANK", "0")
    monkeypatch.setenv("SLURM_JOB_ID", "4242")
    quiet = {
        "capture_env": False,
        "system_metrics": False,
        "capture_console": False,
    }
    train = nb.init("dist3", **quiet)
    train.finish()
    # same job, same minute: used to raise FileExistsError
    evaluate = nb.init("dist3", **quiet)
    evaluate.finish()
    # the first run keeps today's id
    assert train.id.endswith(nbrun._hash_from("4242"))
    assert train.id != evaluate.id


def test_rank_skips_an_old_folder_with_the_same_suffix(monkeypatch, tmp_path):
    import nuboard.run as nbrun

    runs = tmp_path / "exp" / "dist4" / "runs"
    old = runs / f"20200101T0000-{nbrun._hash_from('77')}"
    old.mkdir(parents=True)
    # a requeued job's old run
    (old / "run.json").write_text('{"started": 1577836800}', "utf-8")
    monkeypatch.setattr(nbrun, "_shared_inits", {})
    monkeypatch.setenv("WORLD_SIZE", "2")
    monkeypatch.setenv("RANK", "1")
    monkeypatch.setenv("SLURM_JOB_ID", "77")
    run = nbrun.Run.__new__(nbrun.Run)
    run.dist = nbrun._env.detect_dist()
    run.started = time.time()
    run.id = f"20990101T0000-{nbrun._hash_from('77')}"
    run.path = runs / run.id

    with pytest.raises(TimeoutError):
        run._wait_for_folder(timeout=1.0)


def test_standalone_env_makes_srun_tasks_separate_runs(monkeypatch):
    from nuboard._env import detect_dist

    monkeypatch.setenv("SLURM_PROCID", "3")
    monkeypatch.setenv("SLURM_NTASKS", "4")
    monkeypatch.setenv("NUBOARD_STANDALONE", "1")
    d = detect_dist()
    assert (d.rank, d.world_size) == (0, 1)


def test_sigterm_finishes_the_run_as_killed(tmp_path):
    import signal
    import subprocess
    import sys

    # Windows has no POSIX SIGTERM delivery
    if not hasattr(signal, "SIGKILL"):  # pragma: no cover
        pytest.skip("POSIX signals only")

    script = (
        "import nuboard as nb, sys, time\n"
        "run = nb.init('sig', capture_env=False, system_metrics=False)\n"
        "run.add_scalar('loss', 1.0, step=0)\n"
        "print(run.path, flush=True)\n"
        "time.sleep(60)\n"
    )
    proc = subprocess.Popen(
        [sys.executable, "-c", script], stdout=subprocess.PIPE, text=True
    )
    path = proc.stdout.readline().strip()  # type: ignore[union-attr]
    proc.send_signal(signal.SIGTERM)
    assert proc.wait(timeout=30) == -signal.SIGTERM
    meta = json.loads((Path(path) / "run.json").read_text("utf-8"))
    assert meta["status"] == "killed" and meta["exit"]["code"] == 143
    assert RunReader(path).scalars("loss")[2].tolist() == [1.0]


def test_sigterm_during_finish_lets_it_complete(tmp_path):
    import signal
    import subprocess
    import sys

    if not hasattr(signal, "SIGKILL"):  # pragma: no cover
        pytest.skip("POSIX signals only")

    script = (
        "import nuboard as nb, time\n"
        "from nuboard._writer import Writer\n"
        "close = Writer.close\n"
        # a finish still busy writing when SIGTERM comes
        "def slow(self, status):\n"
        "    print('closing', flush=True); time.sleep(1.0); close(self, "
        "status)\n"
        "Writer.close = slow\n"
        "run = nb.init('sig', capture_env=False, system_metrics=False)\n"
        "run.add_scalar('loss', 1.0, step=0)\n"
        "print(run.path, flush=True)\n"
        "run.finish()\n"
        "time.sleep(60)\n"
    )
    proc = subprocess.Popen(
        [sys.executable, "-c", script], stdout=subprocess.PIPE, text=True
    )
    path = proc.stdout.readline().strip()  # type: ignore[union-attr]
    assert proc.stdout.readline().strip() == "closing"  # type: ignore[union-attr]
    proc.send_signal(signal.SIGTERM)
    # ended right after the finish, not at 60 s
    assert proc.wait(timeout=30) == -signal.SIGTERM
    meta = json.loads((Path(path) / "run.json").read_text("utf-8"))
    assert meta["status"] == "finished"
    assert RunReader(path).scalars("loss")[2].tolist() == [1.0]


def test_multi_gpu_run_is_compacted_when_only_rank_0_logged(monkeypatch):
    monkeypatch.setenv("WORLD_SIZE", "2")
    monkeypatch.setenv("RANK", "0")
    monkeypatch.setenv("SLURM_JOB_ID", "999")
    run = nb.init(
        "dist5", capture_env=False, system_metrics=False, capture_console=False
    )
    run.add_scalar("loss", 1.0, step=0)
    run.finish()
    assert (run.path / "data.parquet").exists()


def test_resume_keeps_the_summary_of_scalars_from_earlier_sessions():
    first = nb.init("p", capture_env=False)
    first.add_scalar({"a": 1.0, "b": 1.0}, step=0)
    first.finish()
    again = nb.init("p", run_id=first.id, resume="must", capture_env=False)
    again.add_scalar("b", 2.0, step=5)
    again.finish()
    summary = json.loads((again.path / "run.json").read_text("utf-8"))[
        "summary"
    ]
    assert summary["a"]["last"] == 1.0
    assert summary["b"]["last"] == 2.0 and summary["b"]["step"] == 5


def test_a_scalar_logged_again_after_a_resume_is_summarized_over_both():
    first = nb.init("p", capture_env=False)

    for s in range(10):
        first.add_scalar("loss", 0.1 if s == 5 else 1.0 + s, step=s)

    first.finish()
    again = nb.init("p", run_id=first.id, resume="must", capture_env=False)

    for s in range(8, 13):
        again.add_scalar("loss", 2.0, step=s)

    again.finish()
    loss = json.loads((again.path / "run.json").read_text("utf-8"))["summary"][
        "loss"
    ]
    # steps 0-7 of the first session, then 8-12 of the second, as charted
    assert (loss["min"], loss["max"], loss["count"]) == (0.1, 8.0, 13)
    assert (loss["last"], loss["step"]) == (2.0, 12)


def test_update_config_merges_into_run_json():
    run = nb.init(
        "p", config={"optim": {"lr": 0.1, "name": "sgd"}}, capture_env=False
    )
    run.update_config({"optim": {"lr": 0.01}, "seed": 3})
    meta = json.loads((run.path / "run.json").read_text("utf-8"))
    assert meta["config"] == {"optim": {"lr": 0.01, "name": "sgd"}, "seed": 3}
    run.finish()
    assert run.finished
    run.update_config({"late": True})  # after finish: only Run.config changes
    assert (
        "late"
        not in json.loads((run.path / "run.json").read_text("utf-8"))["config"]
    )


def test_a_run_killed_before_its_summary_is_summarized_over_both_on_resume(
    tmp_path,
):
    code = (
        "import os, nuboard as nb\n"
        f"run = nb.init('p', dir={str(tmp_path)!r}, capture_env=False,"
        " system_metrics=False, heartbeat_interval=60)\n"
        "for s in range(10):\n"
        "    run.add_scalar('loss', 0.1 if s == 5 else 1.0 + s, step=s)\n"
        "run.flush()\n"
        # flushed: os._exit skips it, and a pipe's stdout is buffered
        "print(run.id, flush=True)\n"
        "os._exit(1)\n"  # killed: run.json never gets the summary
    )
    killed = subprocess.run(
        [sys.executable, "-c", code], capture_output=True, text=True
    )
    run_id = killed.stdout.strip()
    assert run_id, killed.stderr
    again = nb.init(
        "p",
        dir=tmp_path,
        run_id=run_id,
        resume="must",
        capture_env=False,
        system_metrics=False,
    )

    for s in range(8, 13):
        again.add_scalar("loss", 2.0, step=s)

    again.finish()
    loss = json.loads((again.path / "run.json").read_text("utf-8"))["summary"][
        "loss"
    ]
    assert (loss["min"], loss["count"]) == (0.1, 13)
