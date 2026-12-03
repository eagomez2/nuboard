import json
import os
import shutil
import sys

import pytest

import nuboard as nb
from nuboard import export
from nuboard.cli import main

HAS_RSYNC = shutil.which("rsync") is not None
POSIX = os.name != "nt"
needs_rsync = pytest.mark.skipif(not HAS_RSYNC, reason="rsync not installed")
needs_posix = pytest.mark.skipif(not POSIX, reason="fake ssh is a sh script")


@pytest.fixture
def root(tmp_path):
    """Two projects: `datasets` with a corpus, `proj` with three runs."""
    src = tmp_path / "src"
    data = tmp_path / "corpus"
    data.mkdir()
    (data / "x.txt").write_text("hello")

    with nb.init("datasets", dir=src, run_name="prep", capture_env=False) as r:
        r.add_artifact("corpus", data, type="dataset")

    for name in ("base", "lr2", "lr3"):
        tags = [] if name == "base" else ["sweep"]

        with nb.init(
            "proj", dir=src, run_name=name, tags=tags, capture_env=False
        ) as r:
            r.use_artifact("datasets/corpus:v1")
            r.add_scalar({"loss": 1.0}, step=0)
            ckpt = tmp_path / f"ckpt-{name}"
            ckpt.mkdir()
            (ckpt / "m.pt").write_bytes(b"0" * 1000)
            r.add_artifact("model", ckpt, type="checkpoint")

        # a media pack, as a run with images has
        (r.path / "media.r0.pack").write_bytes(b"m" * 500)

    proj = src / "proj"
    (proj / "views").mkdir()
    (proj / "views" / "a.json").write_text("{}")
    (proj / "picks.json").write_text('{"picks": []}')
    (proj / ".picks.lock").write_text("")
    (src / "queries.json").write_text('{"queries": []}')
    return src


def run_dir(root, name):
    return next(
        p
        for p in (root / "proj" / "runs").iterdir()
        if json.loads((p / "run.json").read_text())["name"] == name
    )


def rels(p):
    return {i.rel for i in p.items}


def test_plan_gathers_the_run_its_artifacts_and_project_files(root):
    p = export.plan(root, runs=["base"])
    run = run_dir(root, "base").name
    got = rels(p)

    assert f"proj/runs/{run}/run.json" in got
    assert f"proj/runs/{run}/media.r0.pack" in got
    assert "proj/artifacts/model/v1/files/m.pt" in got
    assert "proj/artifacts/model/v1/manifest.json" in got
    # used from another project
    assert "datasets/artifacts/corpus/v1/files/x.txt" in got
    assert {"proj/picks.json", "proj/views/a.json", "queries.json"} <= got
    # nothing of the other runs or their checkpoints; no hidden files
    assert not any("model/v2" in r or "model/v3" in r for r in got)
    assert sum(1 for r in got if "/runs/" in r and run not in r) == 0
    assert "proj/.picks.lock" not in got
    assert [r.name for r in p.runs] == ["base"]
    assert sorted(p.artifacts) == ["datasets/corpus:v1", "model:v1"]


def test_query_picks_runs_and_unknown_names_are_reported(root):
    p = export.plan(root, 'tags has "sweep"')
    assert sorted(r.name for r in p.runs) == ["lr2", "lr3"]

    p = export.plan(root, runs=["base", "nope"])
    assert p.unknown == ["nope"]
    assert "? nope: no such run" in export.render(p)

    with pytest.raises(ValueError):
        export.plan(root)


def test_media_and_artifact_files_can_be_left_out(root):
    p = export.plan(root, runs=["base"], media=False, artifacts=False)
    got = rels(p)

    assert not any(r.endswith(".pack") for r in got)
    assert "proj/artifacts/model/v1/manifest.json" in got
    assert "proj/artifacts/model/v1/files/m.pt" not in got
    assert p.media_left == 500 and p.artifact_left > 0
    assert "Left out: media packs" in export.render(p)


def test_split_location_follows_rsync():
    assert export.split_location("gpu:~/exp") == ("gpu", "~/exp")
    assert export.split_location("me@gpu:/data") == ("me@gpu", "/data")
    assert export.split_location("gpu:") == ("gpu", ".")
    assert export.split_location("/tmp/a:b") == (None, "/tmp/a:b")
    assert export.split_location("./a:b") == (None, "./a:b")
    assert export.split_location("C:\\runs") == (None, "C:\\runs")
    assert export.split_location("d:/runs") == (None, "d:/runs")
    assert export.split_location("runs") == (None, "runs")


def test_the_remote_shell_comes_from_the_rsync_options(monkeypatch):
    monkeypatch.delenv("RSYNC_RSH", raising=False)
    rsh = export.rsh_command

    assert rsh([]) == ["ssh"]
    assert rsh(["-e", "ssh -p 2222"]) == ["ssh", "-p", "2222"]
    assert rsh(["--rsh=ssh -i key"]) == ["ssh", "-i", "key"]
    assert rsh(["-avze", "ssh -p 1"]) == ["ssh", "-p", "1"]
    assert rsh(["-vhaz", "--progress"]) == ["ssh"]
    monkeypatch.setenv("RSYNC_RSH", "ssh -4")
    assert rsh([]) == ["ssh", "-4"]


def test_a_remote_list_must_stay_inside_the_folder():
    ok = export.parse_items(b"r:proj/runs/a/run.json\0p:proj/picks.json\0")
    assert [(i.kind, i.rel) for i in ok] == [
        ("r", "proj/runs/a/run.json"),
        ("p", "proj/picks.json"),
    ]

    for bad in (
        b"r:../etc/passwd\0",
        b"r:/etc/passwd\0",
        b"Welcome to gpu!\0",
        b"x:proj/a\0",
        b"r:C:/x\0",
    ):
        with pytest.raises(ValueError):
            export.parse_items(bad)


def test_python_method_copies_then_updates_and_keeps_project_files(
    root, tmp_path, capsys
):
    dest = tmp_path / "dest"
    code = export.main(str(root), str(dest), runs=["base"], method="python")
    out = capsys.readouterr().out
    run = run_dir(root, "base")

    assert code == 0
    assert out.splitlines()[0].startswith("Local copy: ")
    assert out.splitlines()[1].startswith("method: python")
    assert (dest / "proj/runs" / run.name / "run.json").is_file()
    assert (dest / "datasets/artifacts/corpus/v1/files/x.txt").is_file()
    assert not list(dest.rglob(".*export-*"))

    # DEST's own picks are kept; a run that logged more is brought up to
    # date
    (dest / "proj/picks.json").write_text('{"picks": ["mine"]}')
    (run / "media.r0.pack").write_bytes(b"m" * 800)
    code = export.main(str(root), str(dest), runs=["base"], method="python")
    out = capsys.readouterr().out

    assert code == 0
    assert "Keeping 3 file(s) DEST already has" in out
    assert "copied 1 file(s)" in out
    assert (dest / "proj/picks.json").read_text() == '{"picks": ["mine"]}'
    assert (
        dest / "proj/runs" / run.name / "media.r0.pack"
    ).stat().st_size == 800


def test_output_is_short_and_dry_run_writes_nothing(root, tmp_path, capsys):
    dest = tmp_path / "dest"
    code = export.main(
        str(root), str(dest), query="status = finished", dry_run=True
    )
    out = capsys.readouterr().out

    assert code == 0 and not dest.exists()
    assert "Dry run: nothing copied." in out

    export.main(
        str(root), str(dest), query="status = finished", method="python"
    )
    out = capsys.readouterr().out
    # mode, method, summary, result: no line per file
    assert len(out.strip().splitlines()) == 4


def test_list_for_rsync_files_from(root, capsys):
    with pytest.raises(SystemExit) as e:
        main(["export", str(root), "--run", "base", "--list"])

    out, err = capsys.readouterr()
    assert e.value.code == 0
    assert "proj/picks.json" in out.splitlines()
    assert all(not line.startswith("Selected") for line in out.splitlines())
    assert err.startswith("Selected 1 run(s)")


def test_missing_rsync_is_said_and_not_hidden(
    root, tmp_path, capsys, monkeypatch
):
    monkeypatch.setattr(export, "find_rsync", lambda: None)
    dest = tmp_path / "dest"

    # the default falls back to python, and says why
    assert export.main(str(root), str(dest), runs=["base"]) == 0
    assert capsys.readouterr().out.splitlines()[1] == (
        "method: python (rsync not found)"
    )

    # asked for, or needed for a network copy: exit 3
    assert (
        export.main(str(root), str(dest), runs=["base"], method="rsync")
        == export.MISSING
    )
    assert "rsync not found on this machine" in capsys.readouterr().err
    assert export.main("gpu:/x", str(dest), runs=["base"]) == export.MISSING

    # rsync options without rsync are a usage error, not silently dropped
    assert (
        export.main(str(root), str(dest), runs=["base"], rsync_args=["-v"])
        == export.USAGE
    )


@needs_posix
def test_failing_rsync_reports_its_code_and_does_not_fall_back(
    root, tmp_path, capsys, monkeypatch
):
    fake = tmp_path / "bin" / "rsync"
    fake.parent.mkdir()
    fake.write_text(
        "#!/bin/sh\necho 'connection unexpectedly closed' >&2\nexit 12\n"
    )
    fake.chmod(0o755)
    monkeypatch.setattr(export, "find_rsync", lambda: (str(fake), "3.2.7"))
    dest = tmp_path / "dest"

    code = export.main(str(root), str(dest), runs=["base"])
    out, err = capsys.readouterr()

    assert code == export.FAILED
    assert "method: rsync 3.2.7" in out
    assert "exit code 12: error in the rsync protocol data stream" in err
    assert "connection unexpectedly closed" in err
    assert not list(dest.rglob("*.json"))  # no python copy behind its back


def test_python_method_refuses_network_copies(root, tmp_path):
    assert (
        export.main("gpu:/x", str(tmp_path / "d"), runs=["a"], method="python")
        == export.USAGE
    )
    assert export.main("a:/x", "b:/y", runs=["a"]) == export.USAGE


def test_dest_inside_source_is_refused(root):
    assert (
        export.main(
            str(root), str(root / "copy"), runs=["base"], method="python"
        )
        == export.USAGE
    )


def test_rsync_options_after_double_dash_reach_rsync(
    root, tmp_path, monkeypatch
):
    seen = {}

    def fake_main(source, dest, **kw):
        seen.update(kw, source=source, dest=dest)
        return 0

    monkeypatch.setattr(export, "main", fake_main)

    with pytest.raises(SystemExit):
        main(
            [
                "export",
                "gpu:~/exp",
                str(tmp_path),
                "-q",
                "status = finished",
                "--no-media",
                "--",
                "-vhaz",
                "--progress",
                "-e",
                "ssh -p 2222",
            ]
        )

    assert seen["source"] == "gpu:~/exp"
    assert seen["rsync_args"] == ["-vhaz", "--progress", "-e", "ssh -p 2222"]
    assert seen["media"] is False


@needs_rsync
def test_rsync_local_copy_keeps_project_files(root, tmp_path, capsys):
    dest = tmp_path / "dest"
    (dest / "proj").mkdir(parents=True)
    (dest / "proj/picks.json").write_text("mine")

    code = export.main(str(root), str(dest), runs=["base"], method="rsync")
    out = capsys.readouterr().out

    assert code == 0, out
    assert out.splitlines()[1].startswith("method: rsync ")
    assert (dest / "proj/picks.json").read_text() == "mine"
    assert (dest / "proj/artifacts/model/v1/files/m.pt").is_file()
    assert not list(dest.rglob(".rsync-partial"))


def fake_ssh(tmp_path):
    """An ssh stand-in that runs the command here, as ssh runs it there."""
    script = tmp_path / "bin" / "fakessh"
    script.parent.mkdir(exist_ok=True)
    script.write_text(
        '#!/bin/sh\nwhile [ "${1#-}" != "$1" ]; do shift; done\nshift\n'
        'exec sh -c "$*"\n'
    )
    script.chmod(0o755)
    return str(script)


@needs_rsync
@needs_posix
def test_network_copy_over_ssh(root, tmp_path, capsys):
    ssh = fake_ssh(tmp_path)
    dest = tmp_path / "laptop"
    remote = f"{sys.executable} -m nuboard"

    code = export.main(
        f"gpu:{root}",
        str(dest),
        runs=["base"],
        media=False,
        remote_cmd=remote,
        rsync_args=["-e", ssh],
    )
    out, err = capsys.readouterr()
    run = run_dir(root, "base")

    assert code == 0, err
    assert out.splitlines()[0] == f"Network copy over ssh: gpu:{root} → {dest}"
    assert (dest / "proj/runs" / run.name / "run.json").is_file()
    assert not (dest / "proj/runs" / run.name / "media.r0.pack").exists()
    assert (dest / "datasets/artifacts/corpus/v1/files/x.txt").is_file()

    # the remote lacks the program: exit 3, naming the host and the tool
    code = export.main(
        f"gpu:{root}",
        str(dest),
        runs=["base"],
        remote_cmd="no-such-nuboard",
        rsync_args=["-e", ssh],
    )
    assert code == export.MISSING
    assert "gpu: no-such-nuboard not found" in capsys.readouterr().err


@needs_posix
def test_unreachable_host_is_an_ssh_failure(root, tmp_path, capsys):
    if not HAS_RSYNC:
        pytest.skip("rsync not installed")

    bad = tmp_path / "bin" / "badssh"
    bad.parent.mkdir()
    bad.write_text(
        "#!/bin/sh\necho 'Could not resolve hostname' >&2\nexit 255\n"
    )
    bad.chmod(0o755)

    code = export.main(
        f"gpu:{root}",
        str(tmp_path / "d"),
        runs=["base"],
        rsync_args=["-e", str(bad)],
    )
    assert code == export.FAILED
    assert "Could not resolve hostname" in capsys.readouterr().err


def test_notes_added_in_dest_survive_a_second_export(root, tmp_path, capsys):
    dest = tmp_path / "dest"
    run = run_dir(root, "base")
    (run / "annotations.json").write_text('{"note": "from source"}')
    assert (
        export.main(str(root), str(dest), runs=["base"], method="python") == 0
    )
    copy = dest / "proj/runs" / run.name / "annotations.json"
    assert copy.read_text() == '{"note": "from source"}'

    copy.write_text('{"note": "mine"}')
    assert (
        export.main(str(root), str(dest), runs=["base"], method="python") == 0
    )
    assert copy.read_text() == '{"note": "mine"}'


def test_an_artifact_name_with_dots_never_reaches_outside_source(
    root, tmp_path
):
    # a hand-edited run.json naming ../../ must not copy files next to SOURCE
    outside = tmp_path / "evil" / "v1"
    outside.mkdir(parents=True)
    (outside / "manifest.json").write_text("{}")
    (outside / "secret.txt").write_text("x")
    run = run_dir(root, "base")
    meta = json.loads((run / "run.json").read_text())
    meta.setdefault("inputs", []).append(
        {"artifact": "../../../evil", "version": 1}
    )
    (run / "run.json").write_text(json.dumps(meta))

    p = export.plan(root, runs=["base"])

    assert not any("evil" in r or r.startswith("..") for r in rels(p))
    assert any("evil" in n and "not copied" in n for n in p.notes)


def test_an_unknown_run_copies_nothing_and_exits_2(root, tmp_path, capsys):
    dest = tmp_path / "dest"
    code = export.main(
        str(root), str(dest), runs=["base", "typo"], method="python"
    )

    assert code == 2
    assert "? typo: no such run" in capsys.readouterr().out
    assert not dest.exists()
