from __future__ import annotations

import asyncio
import io
import json
import os
import socket
import zipfile

import numpy as np
import pyarrow as pa
import pytest
from starlette.testclient import TestClient

import nuboard as nb
from nuboard.server import create_app
from nuboard.server.app import Hub
from nuboard.server.common import _input_versions


@pytest.fixture
def client(tmp_path):
    (tmp_path / "config.yaml").write_text("lr: 0.001\n", "utf-8")

    for lr in (1e-3, 1e-4):
        for seed in (1, 2):
            with nb.init(
                "sweep",
                run_name=f"lr{lr}-s{seed}",
                config={"lr": lr, "seed": seed},
                tags=["sweep"],
                capture_env=False,
            ) as run:
                for s in range(500):
                    run.add_scalar({"loss": 1 / (s + 1) + lr * seed}, step=s)

                run.add_text("note", "hi", step=1)
                run.add_file(tmp_path / "config.yaml")
                # captured into files/output.log
                print(f"seed {seed}: " + "x" * 3_000_000)

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        yield c


def test_runs_and_query(client):
    info = client.get("/api/info").json()
    assert info["projects"][0]["name"] == "sweep"
    res = client.get(
        "/api/runs", params={"q": "where config.lr = 1e-3 group by config.lr"}
    ).json()
    assert len(res["runs"]) == 2 and res["query"]["group_by"] == "config.lr"
    assert res["metrics"] == ["loss"]
    bad = client.get("/api/runs", params={"q": "where ("}).json()
    assert bad["error"] and len(bad["runs"]) == 4


def test_runs_of_the_same_name_are_labelled_by_their_id_suffix(tmp_path):
    for _ in range(2):
        with nb.init("twins", run_name="base", capture_env=False) as run:
            run.add_scalar("loss", 1.0, step=0)

    with TestClient(
        create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")
    ) as c:
        keys = [r["key"] for r in c.get("/api/runs").json()["runs"]]
        res = c.get(
            "/api/scalars", params={"runs": ",".join(keys), "metric": "loss"}
        )
        series = json.loads(
            pa.ipc.open_stream(res.content)
            .read_all()
            .schema.metadata[b"series"]
        )
        suffixes = {k: k.rsplit("-", 1)[-1] for k in keys}
        assert sorted(s["label"] for s in series) == sorted(
            f"base ({x})" for x in suffixes.values()
        )


def test_scalars_arrow_grouped(client):
    keys = [r["key"] for r in client.get("/api/runs").json()["runs"]]
    res = client.get(
        "/api/scalars",
        params={
            "runs": ",".join(keys),
            "metric": "loss",
            "group": "config.lr",
            "points": 100,
        },
    )
    assert res.headers["content-type"] == "application/vnd.apache.arrow.stream"
    table = pa.ipc.open_stream(res.content).read_all()
    series = json.loads(table.schema.metadata[b"series"])
    assert [s["label"] for s in series] == ["1e-4", "1e-3"]
    assert all(s["n"] == 2 for s in series)
    assert set(table.column_names) == {"series", "x", "y", "lo", "hi"}
    zoomed = client.get(
        "/api/scalars",
        params={"runs": keys[0], "metric": "loss", "xmin": 100, "xmax": 200},
    )
    xs = pa.ipc.open_stream(zoomed.content).read_all().column("x").to_pylist()
    assert 99 <= xs[0] <= 100 and 200 <= xs[-1] <= 201


def test_tags_edited_in_the_viewer_replace_the_logged_ones(client):
    keys = [r["key"] for r in client.get("/api/runs").json()["runs"]]
    assert client.get(f"/api/runs/{keys[0]}").json()["run"]["tags"] == [
        "sweep"
    ]
    client.post(
        "/api/runs/annotate",
        json={"keys": keys[:1], "patch": {"tags": ["best", "keep"]}},
    )
    assert client.get(f"/api/runs/{keys[0]}").json()["run"]["tags"] == [
        "best",
        "keep",
    ]
    assert client.get(f"/api/runs/{keys[1]}").json()["run"]["tags"] == [
        "sweep"
    ]
    client.post(
        "/api/runs/annotate", json={"keys": keys[:1], "patch": {"tags": []}}
    )
    assert client.get(f"/api/runs/{keys[0]}").json()["run"]["tags"] == []


def test_annotations_and_files(client):
    key = client.get("/api/runs").json()["runs"][0]["key"]
    r = client.post(
        "/api/runs/annotate",
        json={"keys": [key], "patch": {"starred": True, "notes": "best"}},
    )
    assert r.json()["updated"] == [key]
    assert client.get(f"/api/runs/{key}").json()["run"]["notes"] == "best"
    assert (
        client.post(
            "/api/runs/annotate",
            content="x",
            headers={"content-type": "text/plain"},
        ).status_code
        == 415
    )
    assert "lr: 0.001" in client.get(f"/api/runs/{key}/files/config.yaml").text
    assert (
        "format_version"
        not in client.get(f"/api/runs/{key}/files/%2E%2E/run.json").text
    )
    head = client.get(f"/api/runs/{key}/files/output.log").text
    tail = client.get(
        f"/api/runs/{key}/files/output.log", params={"tail": 1}
    ).text
    assert head.startswith("[nuboard: session 0") and len(head) == 2_000_000
    assert not tail.startswith("[nuboard") and tail.endswith("xxx\n")
    import pathlib

    from nuboard.server.data import path_inside

    assert path_inside(pathlib.Path("/a/b"), "../c") is None
    media = client.get(f"/api/runs/{key}/media").json()["items"]
    assert media[0]["text"] == "hi"


def test_run_files_are_read_only_as_far_as_they_are_sent(client, monkeypatch):
    key = client.get("/api/runs").json()["runs"][0]["key"]
    reads: list[int] = []
    real_open = __import__("pathlib").Path.open

    def counting_open(self, *args, **kwargs):
        f = real_open(self, *args, **kwargs)

        if self.name == "output.log":
            read = f.read
            f.read = lambda n=-1: reads.append(n) or read(n)  # type: ignore[method-assign]

        return f

    monkeypatch.setattr("pathlib.Path.open", counting_open)
    monkeypatch.setattr(
        "pathlib.Path.read_bytes", lambda self: pytest.fail("read in full")
    )

    for tail in (0, 1):
        r = client.get(
            f"/api/runs/{key}/files/output.log", params={"tail": tail}
        )
        assert len(r.text) == 2_000_000 and r.headers["x-truncated"] == "1"

    assert reads == [2_000_000, 2_000_000]


def test_views_round_trip(client):
    r = client.post(
        "/api/views",
        json={
            "project": "sweep",
            "name": "lr bands",
            "state": {"page": "charts", "params": {"q": "group by lr"}},
        },
    )
    assert r.json()["saved"] == "lr-bands.json"
    view = client.get("/api/views/sweep/lr-bands.json").json()
    assert view == {"page": "charts", "params": {"q": "group by lr"}}
    assert (
        "lr-bands.json"
        in client.get("/api/info").json()["projects"][0]["views"]
    )
    assert client.delete("/api/views/sweep/lr-bands.json").json() == {
        "deleted": "lr-bands.json"
    }
    assert client.get("/api/views/sweep/lr-bands.json").status_code == 404
    assert client.delete("/api/views/sweep/lr-bands.json").status_code == 404
    assert client.get("/api/info").json()["projects"][0]["views"] == []
    # stays in views/
    assert client.delete("/api/views/sweep/%2E%2E%2Fruns").status_code == 404


def test_saved_queries(client):
    assert client.get("/api/queries").json() == {"queries": []}
    r = client.post(
        "/api/queries",
        json={"add": {"name": "Good lr", "query": "where lr < 0.01"}},
    )
    assert r.json() == {
        "queries": [{"name": "Good lr", "query": "where lr < 0.01"}]
    }
    # no name: the query is its name; the same query again renames it
    client.post("/api/queries", json={"add": {"query": "group by lr"}})
    r = client.post(
        "/api/queries", json={"add": {"name": "By lr", "query": "group by lr"}}
    )
    assert [q["name"] for q in r.json()["queries"]] == ["Good lr", "By lr"]
    assert client.get("/api/queries").json() == r.json()
    bad = client.post(
        "/api/queries", json={"add": {"name": "x", "query": "where = 1"}}
    )
    assert (
        bad.status_code == 400 and "not a valid query" in bad.json()["error"]
    )
    assert (
        client.post("/api/queries", json={"add": {"query": " "}}).status_code
        == 400
    )
    assert client.post("/api/queries", json={"nothing": 1}).status_code == 400
    r = client.post("/api/queries", json={"delete": "where lr < 0.01"})
    assert r.json() == {"queries": [{"name": "By lr", "query": "group by lr"}]}
    assert (
        client.post(
            "/api/queries", content="x", headers={"content-type": "text/plain"}
        ).status_code
        == 415
    )


def test_saved_queries_replace_renames_and_orders(client):
    client.post("/api/queries", json={"add": {"name": "A", "query": "lr < 1"}})
    client.post(
        "/api/queries", json={"add": {"name": "B", "query": "group by lr"}}
    )
    # the whole list in a new order, one renamed, one edited, a repeat dropped
    r = client.post(
        "/api/queries",
        json={
            "replace": [
                {"name": " By lr ", "query": "group by lr"},
                {"name": "", "query": " lr < 0.5 "},
                {"name": "again", "query": "group by lr"},
            ]
        },
    )
    assert r.json() == {
        "queries": [
            {"name": "By lr", "query": "group by lr"},
            {"name": "lr < 0.5", "query": "lr < 0.5"},
        ]
    }
    assert client.get("/api/queries").json() == r.json()
    # one bad entry refuses the whole list, naming it, and keeps what was saved
    bad = client.post(
        "/api/queries",
        json={"replace": [{"name": "Broken", "query": "where = 1"}]},
    )
    assert bad.status_code == 400
    assert bad.json()["error"].startswith('"Broken": not a valid query')
    assert (
        client.post("/api/queries", json={"replace": [1]}).status_code == 400
    )
    assert client.get("/api/queries").json() == r.json()
    # an empty list deletes them all
    r = client.post("/api/queries", json={"replace": []})
    assert r.json() == {"queries": []}


def test_saved_queries_skip_a_malformed_file(tmp_path):
    from nuboard.server.routes.projects import QUERIES_FILE

    (tmp_path / QUERIES_FILE).write_text(
        '{"queries": [1, {"query": ""}, {"query": "group by lr"}]}'
    )
    client = TestClient(create_app(str(tmp_path)))
    assert client.get("/api/queries").json() == {
        "queries": [{"name": "group by lr", "query": "group by lr"}]
    }


def test_custom_fields_and_query(client):
    keys = [r["key"] for r in client.get("/api/runs").json()["runs"]]
    res = client.post(
        "/api/runs/annotate",
        json={
            "keys": keys[:2],
            "patch": {"fields": {"verdict": "keep", "score": 7}},
        },
    )
    assert res.json()["updated"] == keys[:2]
    found = client.get("/api/runs", params={"q": "verdict = keep"}).json()[
        "runs"
    ]
    assert {r["key"] for r in found} == set(keys[:2])
    assert found[0]["fields"] == {"verdict": "keep", "score": 7}
    client.post(
        "/api/runs/annotate",
        json={"keys": keys[:1], "patch": {"fields": {"score": None}}},
    )
    assert client.get(f"/api/runs/{keys[0]}").json()["run"]["fields"] == {
        "verdict": "keep"
    }
    assert (
        client.get("/api/runs", params={"q": "fields.score > 5"}).json()[
            "runs"
        ][0]["key"]
        == keys[1]
    )


def test_field_values_follow_definitions(client):
    keys = [r["key"] for r in client.get("/api/runs").json()["runs"]]
    project = client.get(f"/api/runs/{keys[0]}").json()["run"]["project"]
    defs = [{"name": "verdict", "type": "choice", "options": ["keep", "drop"]}]
    client.post("/api/fields", json={"project": project, "fields": defs})
    bad = {"keys": keys[:1], "patch": {"fields": {"verdict": "maybe"}}}
    res = client.post("/api/runs/annotate", json=bad)
    assert res.status_code == 400 and "keep, drop" in res.text
    good = {"keys": keys[:1], "patch": {"fields": {"verdict": "drop"}}}
    assert (
        client.post("/api/runs/annotate", json=good).json()["updated"]
        == keys[:1]
    )


def test_collections(client, tmp_path):
    runs = client.get("/api/runs").json()["runs"]
    keys = [r["key"] for r in runs]
    res = client.post(
        "/api/collections", json={"name": "best", "add": keys[:3]}
    ).json()
    assert len(res["collections"][0]["runs"]) == 3
    client.post("/api/collections", json={"name": "best", "remove": keys[:1]})
    listed = client.get("/api/collections").json()["collections"]
    assert listed[0]["name"] == "best" and len(listed[0]["runs"]) == 2
    assert (tmp_path / "exp" / "sweep" / "collections" / "best.json").exists()
    hits = client.get(
        "/api/runs", params={"q": 'collections has "best"'}
    ).json()["runs"]
    assert {r["key"] for r in hits} == set(keys[1:3])
    client.post(
        "/api/collections",
        json={"name": "best", "project": "sweep", "delete": True},
    )
    assert client.get("/api/collections").json()["collections"] == []
    assert (
        client.get("/api/runs", params={"q": "collections has best"}).json()[
            "runs"
        ]
        == []
    )


def test_alerts_endpoint_and_artifact_lineage(client, tmp_path):
    with nb.init("sweep", run_name="bad", capture_env=False) as run:
        for s in range(400):
            run.add_scalar({"loss": float("nan") if s >= 300 else 1.0}, step=s)

        src = tmp_path / "w.bin"
        src.write_bytes(b"x")
        run.add_artifact("weights", src)

    with nb.init("sweep", run_name="user", capture_env=False) as run:
        run.use_artifact("weights:latest")
        run.add_scalar({"loss": 1.0}, step=0)

    runs = {r["name"]: r for r in client.get("/api/runs").json()["runs"]}
    bad = runs["bad"]
    assert [a["kind"] for a in bad["alerts"]] == ["nonfinite"]
    assert bad["alerts"][0]["step"] == 300
    got = client.get("/api/alerts", params={"runs": bad["key"]}).json()[
        "alerts"
    ]
    assert got[bad["key"]][0]["metric"] == "loss"
    assert (
        client.get("/api/runs", params={"q": "alerts > 0"}).json()["runs"][0][
            "name"
        ]
        == "bad"
    )
    art = client.get("/api/artifacts").json()["artifacts"]
    assert art[0]["producers"] == [bad["key"]] and art[0]["consumers"] == [
        runs["user"]["key"]
    ]


def test_artifacts_of_a_project_without_runs(client, tmp_path):
    (tmp_path / "data.txt").write_text("x")
    nb.add_artifact(
        "datasets", "corpus", tmp_path / "data.txt", reference=True
    )

    with nb.init("llm", run_name="train", capture_env=False) as run:
        run.use_artifact("datasets/corpus")
        # used again (as a resumed script does): one input, one consumer
        run.use_artifact("datasets/corpus")
        run.add_scalar({"loss": 1.0}, step=0)

    assert len(json.loads((run.path / "run.json").read_text())["inputs"]) == 1

    with nb.init("vision", run_name="other", capture_env=False) as run:
        run.add_scalar({"loss": 1.0}, step=0)

    client.get("/api/runs")  # the catalog picks up the new runs
    art = client.get("/api/artifacts").json()["artifacts"]
    assert [(a["project"], a["name"]) for a in art] == [("datasets", "corpus")]
    assert art[0]["producers"] == [] and len(art[0]["consumers"]) == 1
    assert art[0]["manifest"]["reference"].endswith("data.txt")
    # a project's list also has the artifacts its runs used from other projects
    assert (
        len(client.get("/api/artifacts?project=llm").json()["artifacts"]) == 1
    )
    assert (
        client.get("/api/artifacts?project=vision").json()["artifacts"] == []
    )


def test_artifact_files_come_a_page_at_a_time(client, tmp_path):
    folder = tmp_path / "shards"
    folder.mkdir()

    for i in range(25):
        (folder / f"part-{i:03d}.bin").write_bytes(b"x" * i)

    nb.add_artifact("datasets", "shards", folder, reference=True)
    (art,) = client.get("/api/artifacts").json()["artifacts"]
    # the list has no file list, only what sums it up
    assert "files" not in art["manifest"]
    assert (art["file_count"], art["size"]) == (25, sum(range(25)))
    q = {"project": "datasets", "name": "shards", "version": 1, "limit": 10}
    page = client.get(
        "/api/artifacts/files", params={**q, "offset": 20}
    ).json()
    assert [f["path"] for f in page["files"]] == [
        f"part-{i:03d}.bin" for i in range(20, 25)
    ]
    assert (page["total"], page["matched"]) == (25, 25)
    found = client.get(
        "/api/artifacts/files", params={**q, "find": "PART-01"}
    ).json()
    assert found["matched"] == 10 and len(found["files"]) == 10
    missing = client.get("/api/artifacts/files", params={**q, "version": 2})
    assert missing.status_code == 404
    bad = client.get("/api/artifacts/files", params={**q, "name": "../x"})
    assert bad.status_code == 400


def test_artifact_files_download_like_run_files(client, tmp_path):
    folder = tmp_path / "ckpt"
    (folder / "sub").mkdir(parents=True)
    (folder / "sub" / "best.pt").write_bytes(b"weights")
    (folder / "plot.png").write_bytes(b"\x89PNG")
    (tmp_path / "secret.txt").write_text("no")
    nb.add_artifact("models", "ckpt", folder)  # a copy
    nb.add_artifact("models", "ref", folder, reference=True)
    q = {"project": "models", "name": "ckpt", "version": 1}

    for name in ("ckpt", "ref"):
        res = client.get(
            "/api/artifacts/raw",
            params={**q, "name": name, "path": "sub/best.pt"},
        )
        assert res.status_code == 200 and res.content == b"weights"
        assert res.headers["content-disposition"].startswith("attachment")
        assert res.headers["content-type"] == "application/octet-stream"

    # an image is shown unless asked to save it, as for run files
    shown = client.get("/api/artifacts/raw", params={**q, "path": "plot.png"})
    assert shown.headers["content-type"] == "image/png"
    assert "attachment" not in shown.headers.get("content-disposition", "")
    saved = client.get(
        "/api/artifacts/raw", params={**q, "path": "plot.png", "download": 1}
    )
    assert saved.headers["content-disposition"].startswith("attachment")

    # only files the manifest lists, never a path out of the version
    for path in (
        "../secret.txt",
        "../../../secret.txt",
        "manifest.json",
        "nope.bin",
    ):
        assert (
            client.get(
                "/api/artifacts/raw", params={**q, "path": path}
            ).status_code
            == 404
        )

    gone = client.get(
        "/api/artifacts/raw", params={**q, "version": 9, "path": "plot.png"}
    )
    assert gone.status_code == 404
    bad = client.get(
        "/api/artifacts/raw", params={**q, "name": "../x", "path": "a"}
    )
    assert bad.status_code == 400


def test_x_axis_by_another_metric(client):
    with nb.init("sweep", run_name="tok", capture_env=False) as run:
        for s in range(0, 2000, 2):
            run.add_scalar({"loss": 1 / (s + 1), "tokens": s * 512.0}, step=s)

    key = next(
        r["key"]
        for r in client.get("/api/runs").json()["runs"]
        if r["name"] == "tok"
    )
    res = client.get(
        "/api/scalars",
        params={"runs": key, "metric": "loss", "x": "metric:tokens"},
    )
    table = pa.ipc.open_stream(res.content).read_all()
    assert table.schema.metadata[b"x"] == b"metric:tokens"
    xs = table.column("x").to_pylist()
    assert xs[0] == 0 and xs[-1] == 1998 * 512.0
    zoomed = client.get(
        "/api/scalars",
        params={
            "runs": key,
            "metric": "loss",
            "x": "metric:tokens",
            "xmin": 51200,
            "xmax": 102400,
        },
    )
    zx = pa.ipc.open_stream(zoomed.content).read_all().column("x").to_pylist()
    assert zx[0] <= 51200 and 102400 <= zx[-1] <= 103424 and len(zx) > 50
    # a metric the run does not have gives no series instead of an error
    none = client.get(
        "/api/scalars",
        params={"runs": key, "metric": "loss", "x": "metric:nope"},
    )
    assert pa.ipc.open_stream(none.content).read_all().num_rows == 0


def test_assets_are_readable_from_the_figure_sandbox(client):
    from nuboard.server.app import STATIC

    assets = (
        sorted((STATIC / "assets").glob("*.js"))
        if (STATIC / "assets").exists()
        else []
    )

    if not assets:
        pytest.skip("frontend not built")

    r = client.get(f"/assets/{assets[0].name}")
    assert r.status_code == 200
    assert r.headers["access-control-allow-origin"] == "*"


def test_audio_supports_byte_ranges(tmp_path):
    import numpy as np

    run = nb.init("audio", capture_env=False)
    run.add_audio("clip", np.zeros(4000), step=0, sample_rate=8000)
    run.add_image("img", np.zeros((40, 40), "uint8"), step=0)
    run.finish()
    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        key = c.get("/api/runs").json()["runs"][0]["key"]
        items = c.get(f"/api/runs/{key}/media").json()["items"]
        audio = next(i for i in items if i["key"] == "clip")
        assert audio["duration"] == 0.5 and audio["kind"] == "audio"
        url = f"/api/runs/{key}/media/{audio['index']}"
        full = c.get(url, headers={"Accept-Encoding": "gzip"})
        assert full.headers["accept-ranges"] == "bytes"
        assert full.headers["content-encoding"] != "gzip"
        assert full.headers["content-type"] == "audio/wav"
        assert len(full.content) == 44 + 8000  # header + 4000 16-bit samples
        part = c.get(url, headers={"Range": "bytes=0-11"})
        assert part.status_code == 206
        assert part.content == full.content[:12]
        assert (
            part.headers["content-range"] == f"bytes 0-11/{len(full.content)}"
        )
        tail = c.get(url, headers={"Range": "bytes=-4"})
        assert tail.content == full.content[-4:]
        assert c.get(url, headers={"Range": "bytes=99999-"}).status_code == 416
        img = next(i for i in items if i["key"] == "img")
        png = c.get(
            f"/api/runs/{key}/media/{img['index']}",
            headers={"Accept-Encoding": "gzip"},
        )
        # already compressed
        assert png.headers["content-encoding"] == "identity"
        assert png.content.startswith(b"\x89PNG")


def test_audio_notes_are_kept_per_item(tmp_path):
    import numpy as np

    run = nb.init("audio", capture_env=False)
    run.add_audio("clip", np.zeros(4000), step=3, sample_rate=8000)
    run.finish()
    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        record = c.get("/api/runs").json()["runs"][0]
        key = record["key"]
        url = f"/api/runs/{key}/audio-notes"
        note = {"id": "a", "start": 0.1, "end": 0.25, "text": " click "}
        r = c.put(url, json={"item": "clip@3", "notes": [note]})
        assert r.json()["notes"] == [
            {"id": "a", "start": 0.1, "end": 0.25, "text": "click"}
        ]
        items = c.get(f"/api/runs/{key}/media").json()["items"]
        assert items[0]["notes"][0]["text"] == "click"
        params = {"project": "audio", "ref": f"{record['id']}/clip@3"}
        assert (
            c.get("/api/media/ref", params=params).json()["item"]["notes"][0][
                "id"
            ]
            == "a"
        )
        backwards = {**note, "start": 0.3}
        assert (
            c.put(
                url, json={"item": "clip@3", "notes": [backwards]}
            ).status_code
            == 400
        )
        assert (
            c.put(url, json={"item": "clip", "notes": []}).status_code == 400
        )
        assert (
            c.put(url, json={"item": "clip@3", "notes": []}).json()["notes"]
            == []
        )
        assert (
            "notes" not in c.get(f"/api/runs/{key}/media").json()["items"][0]
        )
        assert "audio_notes" not in json.loads(
            (run.path / "annotations.json").read_text()
        )


def test_best_steps_and_media_refs(client):
    runs = client.get("/api/runs").json()["runs"]
    keys = [r["key"] for r in runs]
    best = client.get(
        "/api/best", params={"runs": ",".join(keys), "metric": "loss"}
    ).json()
    assert (
        all(b["step"] == 499 for b in best["best"].values())
        and len(best["best"]) == 4
    )
    top = client.get(
        "/api/best", params={"runs": keys[0], "metric": "loss", "mode": "max"}
    ).json()
    assert top["best"][keys[0]]["step"] == 0
    run_id = runs[0]["id"]
    ref = client.get(
        "/api/media/ref",
        params={"project": "sweep", "ref": f"{run_id}/note@1"},
    )
    assert ref.json()["item"]["text"] == "hi" and ref.json()["run"] == keys[0]
    missing = {"project": "sweep", "ref": f"{run_id}/note@7"}
    assert client.get("/api/media/ref", params=missing).status_code == 404
    bad = {"project": "sweep", "ref": "nope"}
    assert client.get("/api/media/ref", params=bad).status_code == 400


def test_reports_round_trip(client):
    run_id = client.get("/api/runs").json()["runs"][0]["id"]
    line = f"![the note](media:{run_id}/note@1)"

    # the first append creates the report, the second adds to it
    for _ in range(2):
        r = client.post(
            "/api/reports",
            json={"project": "sweep", "name": "Notes", "append": line},
        )
        assert r.json()["saved"] == "Notes"

    text = client.get("/api/reports/sweep/Notes").json()["text"]
    assert text.startswith("# Notes\n") and text.count(line) == 2
    assert client.get("/api/reports", params={"project": "sweep"}).json()[
        "reports"
    ][0]["title"] == ("Notes")
    export = client.get("/api/reports/sweep/Notes/export")
    assert export.headers["content-type"] == "application/zip"
    md = zipfile.ZipFile(io.BytesIO(export.content)).read("Notes.md").decode()
    assert "```text\nhi\n```" in md
    moved = client.post(
        "/api/reports",
        json={"project": "sweep", "name": "Notes", "rename": "final"},
    ).json()
    assert moved["saved"] == "final"
    assert client.get("/api/reports/sweep/Notes").status_code == 404
    client.post(
        "/api/reports",
        json={"project": "sweep", "name": "final", "delete": True},
    )
    assert client.get("/api/reports").json()["reports"] == []
    unknown = client.post(
        "/api/reports", json={"project": "zzz", "name": "a", "text": ""}
    )
    assert unknown.status_code == 400


def test_property_definitions_and_tag_values(client):
    defs = [
        {"name": "topics", "type": "tags", "options": ["a"]},
        {"name": "n", "type": "number"},
    ]
    assert client.post(
        "/api/fields", json={"project": "sweep", "fields": defs}
    ).json()["fields"]
    assert (
        client.get("/api/fields", params={"project": "sweep"}).json()[
            "fields"
        ][0]
        == defs[0]
    )
    bad = client.post(
        "/api/fields",
        json={"project": "sweep", "fields": [{"name": "x", "type": "?"}]},
    )
    assert bad.status_code == 400
    key = client.get("/api/runs").json()["runs"][0]["key"]
    patch = {"fields": {"topics": ["a", "b"], "n": 3}}
    res = client.post(
        "/api/runs/annotate", json={"keys": [key], "patch": patch}
    )
    assert res.status_code == 400  # "b" is not an option of topics
    defs[0]["options"] = ["a", "b"]
    client.post("/api/fields", json={"project": "sweep", "fields": defs})
    client.post("/api/runs/annotate", json={"keys": [key], "patch": patch})
    assert client.get(f"/api/runs/{key}").json()["run"]["fields"] == {
        "topics": ["a", "b"],
        "n": 3,
    }
    client.post(
        "/api/runs/annotate",
        json={"keys": [key], "patch": {"fields": {"topics": []}}},
    )
    assert client.get(f"/api/runs/{key}").json()["run"]["fields"] == {"n": 3}


def test_runs_with_the_same_name_get_distinct_series(tmp_path):
    for _ in range(2):
        with nb.init(
            "dup", run_name="same", dir=tmp_path / "exp", capture_env=False
        ) as run:
            run.add_scalar({"loss": 1.0}, step=0)

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        keys = [r["key"] for r in c.get("/api/runs").json()["runs"]]
        res = c.get(
            "/api/scalars", params={"runs": ",".join(keys), "metric": "loss"}
        )
        series = json.loads(
            pa.ipc.open_stream(res.content)
            .read_all()
            .schema.metadata[b"series"]
        )
        labels = [s["label"] for s in series]
        assert len(set(labels)) == 2 and all(
            lb.startswith("same (") for lb in labels
        )


def test_chart_snapshots_are_served_and_exported(client):
    import base64
    import io
    import zipfile

    png = b"\x89PNG\r\n\x1a\n" + b"0" * 32
    body = {
        "project": "sweep",
        "report": "Charts",
        "png": "data:image/png;base64,",
    }
    path = client.post(
        "/api/reports/snapshot",
        json={**body, "png": body["png"] + base64.b64encode(png).decode()},
    ).json()["path"]
    assert path.startswith("files/Charts-") and path.endswith(".png")
    assert client.get(f"/api/reports/sweep/{path}").content == png
    bad = client.post(
        "/api/reports/snapshot", json={**body, "png": "aGVsbG8="}
    )
    assert bad.status_code == 400
    line = f'![loss]({path} "chart:metric=loss&runs=a")'
    client.post(
        "/api/reports",
        json={"project": "sweep", "name": "Charts", "append": line},
    )
    zf = zipfile.ZipFile(
        io.BytesIO(client.get("/api/reports/sweep/Charts/export").content)
    )
    assert f"![loss]({path})" in zf.read("Charts.md").decode()
    assert zf.read(path) == png
    assert client.get("/api/reports/sweep/files/..%2Fruns").status_code == 404


def test_timeline_snapshots_are_plain_svg(client):
    import base64

    def post(svg):
        data = (
            "data:image/svg+xml;base64,"
            + base64.b64encode(svg.encode()).decode()
        )
        body = {"project": "sweep", "report": "Plots", "png": data}
        return client.post("/api/reports/snapshot", json=body)

    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg"><g><title>run '
        "a</title><rect/></g></svg>"
    )
    path = post(svg).json()["path"]
    assert path.endswith(".svg")
    res = client.get(f"/api/reports/sweep/{path}")
    assert (
        res.text == svg
        and "default-src 'none'" in res.headers["content-security-policy"]
    )

    for bad in (
        "<svg><script>alert(1)</script></svg>",
        '<svg><rect onload="alert(1)"/></svg>',
        '<svg><a href="javascript:alert(1)"/></svg>',
        "<svg><foreignObject><p>x</p></foreignObject></svg>",
        "<html><svg/></html>",
    ):
        assert post(bad).status_code == 400, bad


def test_live_stream_ends_when_the_server_stops(tmp_path):
    # An open tab must not keep Ctrl+C from stopping `nuboard up`
    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")
    calls = iter([False, True])
    app.state.stopping = lambda: next(calls, True)

    with TestClient(app) as c:
        body = c.get("/api/stream").text

    assert body.startswith("retry: 3000\nevent: hello\n")


def test_run_folder_files_are_listed_previewed_and_downloaded(tmp_path):
    import struct

    run = nb.init("ckpts", capture_env=False)
    run.add_scalar("loss", 1.0, step=0)
    run.finish()
    folder = run.path
    (folder / "checkpoints").mkdir()
    header = json.dumps(
        {"w": {"dtype": "F32", "shape": [2, 3], "data_offsets": [0, 24]}}
    ).encode()
    (folder / "checkpoints" / "ema.safetensors").write_bytes(
        struct.pack("<Q", len(header)) + header + b"\0" * 24
    )
    (folder / "checkpoints" / "broken.pth").write_bytes(b"\x80\x02garbage")
    (folder / "notes.html").write_text("<script>alert(1)</script>")
    (tmp_path / "secret.txt").write_text("outside")
    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        key = c.get("/api/runs").json()["runs"][0]["key"]
        tree = c.get(f"/api/runs/{key}/tree").json()
        files = {f["path"]: f for f in tree["files"]}
        assert files["checkpoints/ema.safetensors"]["kind"] == "tensors"
        assert files["run.json"]["internal"]
        assert tree["count"] == len(files)

        info = c.get(
            f"/api/runs/{key}/inspect/checkpoints/ema.safetensors"
        ).json()
        assert info["entries"][0]["shape"] == [2, 3] and info["error"] is None
        broken = c.get(f"/api/runs/{key}/inspect/checkpoints/broken.pth")
        assert broken.status_code == 200 and broken.json()["error"]

        assert c.get(f"/api/runs/{key}/text/notes.html").text.startswith(
            "<script>"
        )
        raw = c.get(f"/api/runs/{key}/raw/notes.html")
        # never served as a page of the viewer's origin
        assert raw.headers["content-type"] == "application/octet-stream"
        assert raw.headers["content-disposition"].startswith("attachment")
        assert raw.headers["content-security-policy"] == "sandbox"

        for bad in (
            "../../../secret.txt",
            "..%2F..%2F..%2Fsecret.txt",
            "%2E%2E/%2E%2E/x",
        ):
            for kind in ("raw", "text", "inspect"):
                assert (
                    "outside"
                    not in c.get(f"/api/runs/{key}/{kind}/{bad}").text
                )

        assert (
            c.get(f"/api/runs/{key}/raw/..%2F..%2F..%2Fsecret.txt").status_code
            == 404
        )
        assert c.get(f"/api/runs/{key}/text/nope.txt").status_code == 404


def test_directions_are_shared_in_the_project_folder(tmp_path):
    for name in ("asr-v1", "asr-v2"):
        run = nb.init(name, capture_env=False)
        run.finish()

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")
    direction = lambda project, name, g: c.post(  # noqa: E731
        "/api/directions",
        json={"project": project, "name": name, "direction": g},
    )

    with TestClient(app) as c:
        assert c.get("/api/directions").json() == {"directions": {}}
        assert direction("asr-v1", "wer", "min").json()["directions"] == {
            "wer": "min"
        }
        assert direction("asr-v2", "wer", "max").json()["directions"] == {
            "wer": "max"
        }
        assert direction("asr-v1", "score", "max").json()["directions"] == {
            "score": "max",
            "wer": "min",
        }
        # every project's directions, so a view of several can see them
        # disagree
        assert c.get("/api/directions").json()["directions"] == {
            "asr-v1": {"score": "max", "wer": "min"},
            "asr-v2": {"wer": "max"},
        }
        assert direction("asr-v1", "score", None).json()["directions"] == {
            "wer": "min"
        }
        assert direction("asr-v1", "wer", "best").status_code == 400
        assert direction("asr-v1", "", "min").status_code == 400
        assert direction("nope", "wer", "min").status_code == 400
        # a save says what it last saw: refused when someone changed it
        # meanwhile
        cas = lambda g, expect: c.post(  # noqa: E731
            "/api/directions",
            json={
                "project": "asr-v1",
                "name": "wer",
                "direction": g,
                "expect": expect,
            },
        )
        refused = cas("max", None)
        assert refused.status_code == 409
        assert refused.json()["current"] == "min"
        assert cas("max", "min").json()["directions"] == {"wer": "max"}
        assert cas("min", "min").status_code == 409

    saved = json.loads(
        (tmp_path / "exp" / "asr-v1" / "directions.json").read_text()
    )
    assert saved == {"directions": {"wer": "max"}}

    locked = create_app(
        tmp_path / "exp", cache_dir=tmp_path / "cache", lock_directions=True
    )

    with TestClient(locked) as c:
        assert c.get("/api/info").json()["lock_directions"] is True
        assert direction("asr-v1", "wer", "min").status_code == 403
        assert c.get("/api/directions").json()["directions"]["asr-v1"] == {
            "wer": "max"
        }


def test_a_changed_directions_file_is_announced_to_open_viewers():
    sig = [("p", 1)]
    hub = Hub(None)  # type: ignore[arg-type]  # only the directions check runs
    hub.directions_sig = lambda: tuple(sig)
    queue: asyncio.Queue[str] = asyncio.Queue()
    hub.queues.add(queue)

    asyncio.run(hub._check_directions())  # the first look only remembers
    assert queue.empty()
    asyncio.run(hub._check_directions())
    assert queue.empty()
    sig[0] = ("p", 2)  # edited by another viewer, a merge or by hand
    asyncio.run(hub._check_directions())
    assert queue.get_nowait().startswith("event: directions\n")


def test_pins_are_shared_in_the_project_folder(tmp_path):
    run = nb.init("pinned", capture_env=False)
    run.finish()
    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    def pin(**body):
        return c.post("/api/pins", json={"project": "pinned", **body})

    with TestClient(app) as c:
        assert c.get("/api/pins", params={"project": "pinned"}).json() == {
            "pins": []
        }
        assert pin(add="files/config.yaml").json()["pins"] == [
            "files/config.yaml"
        ]
        assert (
            pin(add="/checkpoints/*/best_*.pth").json()["pins"][1]
            == "checkpoints/*/best_*.pth"
        )
        assert pin(add="files/config.yaml").json()["pins"] == [
            "files/config.yaml",
            "checkpoints/*/best_*.pth",
        ]
        assert pin(remove="files/config.yaml").json()["pins"] == [
            "checkpoints/*/best_*.pth"
        ]

        for bad in ("../secret", "a/../../b", "", "/"):
            assert pin(add=bad).status_code == 400

        assert pin(add="x").json()["pins"] == ["checkpoints/*/best_*.pth", "x"]
        assert (
            c.post(
                "/api/pins", json={"project": "nope", "add": "x"}
            ).status_code
            == 400
        )

    saved = json.loads((tmp_path / "exp" / "pinned" / "pins.json").read_text())
    assert saved == {"pins": ["checkpoints/*/best_*.pth", "x"]}


@pytest.mark.parametrize("compact", [False, True])
def test_scalar_bands_are_drawn_per_run_and_hidden_as_metrics(
    tmp_path, compact
):
    with nb.init(
        "bands", run_name="b", capture_env=False, compact=compact
    ) as run:
        for s in range(5000):
            run.add_scalar("loss", 1.0, step=s, low=0.5, high=2.0)
            run.add_scalar("acc", 0.9, step=s)

    with nb.init(
        "bands", run_name="plain", capture_env=False, compact=compact
    ) as run:
        for s in range(5000):
            run.add_scalar("loss", 1.5, step=s)

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        runs = c.get("/api/runs").json()["runs"]
        keys = ",".join(r["key"] for r in runs)
        assert set(next(r for r in runs if r["name"] == "b")["summary"]) == {
            "loss",
            "acc",
        }
        metrics = c.get("/api/metrics", params={"runs": keys}).json()[
            "metrics"
        ]
        assert [m["name"] for m in metrics] == ["acc", "loss"]

        res = c.get(
            "/api/scalars",
            params={"runs": keys, "metric": "loss", "points": 200},
        )
        table = pa.ipc.open_stream(res.content).read_all()
        series = json.loads(table.schema.metadata[b"series"])
        assert {s["label"]: s["band"] for s in series} == {
            "b": True,
            "plain": False,
        }
        banded = series.index(next(s for s in series if s["band"]))
        rows = [r for r in table.to_pylist() if r["series"] == banded]
        assert rows and all(
            r["lo"] == 0.5 and r["hi"] == 2.0 and r["y"] == 1.0 for r in rows
        )

        zoomed = c.get(
            "/api/scalars",
            params={
                "runs": keys,
                "metric": "loss",
                "x": "metric:acc",
                "xmin": 0,
                "xmax": 1,
            },
        )
        meta = json.loads(
            pa.ipc.open_stream(zoomed.content)
            .read_all()
            .schema.metadata[b"series"]
        )
        # only the banded run logged acc
        assert [s["band"] for s in meta] == [True]

        grouped = c.get(
            "/api/scalars",
            params={"runs": keys, "metric": "loss", "group": "project"},
        )
        meta = json.loads(
            pa.ipc.open_stream(grouped.content)
            .read_all()
            .schema.metadata[b"series"]
        )
        # groups keep the spread across runs
        assert "band" not in meta[0] and meta[0]["n"] == 2


def test_scalar_baselines_reach_the_chart_and_groups_average_them(tmp_path):
    for name, base in (("a", 2.0), ("b", 2.0), ("c", 3.0), ("d", None)):
        with nb.init(
            "base",
            run_name=name,
            config={"m": name in "ab"},
            capture_env=False,
        ) as run:
            if base is not None:
                run.add_scalar_baseline(
                    "val/pesq", base, low=base - 0.1, high=base + 0.1
                )

            for s in range(10):
                run.add_scalar("val/pesq", 2.5, step=s)

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        runs = c.get("/api/runs").json()["runs"]
        assert {r["name"]: r["baselines"] for r in runs} == {
            "a": ["val/pesq"],
            "b": ["val/pesq"],
            "c": ["val/pesq"],
            "d": [],
        }
        keys = ",".join(r["key"] for r in runs)
        res = c.get(
            "/api/scalars", params={"runs": keys, "metric": "val/pesq"}
        )
        series = json.loads(
            pa.ipc.open_stream(res.content)
            .read_all()
            .schema.metadata[b"series"]
        )
        by_label = {s["label"]: s["baseline"] for s in series}
        assert by_label["a"] == {"value": 2.0, "low": 1.9, "high": 2.1}
        assert by_label["c"]["value"] == 3.0 and by_label["d"] is None

        grouped = c.get(
            "/api/scalars",
            params={"runs": keys, "metric": "val/pesq", "group": "config.m"},
        )
        meta = json.loads(
            pa.ipc.open_stream(grouped.content)
            .read_all()
            .schema.metadata[b"series"]
        )
        by_group = {s["label"]: s["baseline"]["value"] for s in meta}
        # d has no baseline and is left out
        assert by_group == {"False": 3.0, "True": 2.0}


def test_token_guards_everything_but_assets(tmp_path):
    with nb.init("p", capture_env=False) as run:
        run.add_scalar("loss", 1.0, step=0)

    app = create_app(
        tmp_path / "exp", cache_dir=tmp_path / "cache", token="s3cret"
    )

    with TestClient(app, follow_redirects=False) as c:
        assert c.get("/api/info").status_code == 401
        page = c.get("/", headers={"accept": "text/html"})
        assert page.status_code == 401 and 'name="token"' in page.text
        assert (
            c.get("/?token=wrong", headers={"accept": "text/html"}).status_code
            == 401
        )
        res = c.get("/charts?token=s3cret&x=1")
        assert (
            res.status_code == 303 and res.headers["location"] == "/charts?x=1"
        )
        assert (
            "HttpOnly" in res.headers["set-cookie"]
            and "s3cret" not in res.headers["set-cookie"]
        )
        # the cookie signs the client in
        assert c.get("/api/info").status_code == 200

    with TestClient(app, follow_redirects=False) as c:
        assert (
            c.get(
                "/api/info", headers={"authorization": "token s3cret"}
            ).status_code
            == 200
        )

        # browsers drop tabs and newlines: `/<tab>/x` would be `//x`
        for target in (
            "//evil.example",
            "/\\evil.example",
            "/\t/evil.example",
            "/\n/evil.example",
        ):
            res = c.post("/login", data={"token": "s3cret", "next": target})
            assert res.status_code == 303 and res.headers["location"] == "/"

        assert c.get("/api/info").status_code == 200


PROXY_HEADERS = {
    "forwarded": "for=203.0.113.7;host=public.example;proto=https",
    "x-forwarded-for": "203.0.113.7",
    "x-forwarded-host": "public.example",
    "x-real-ip": "203.0.113.7",
    "cf-connecting-ip": "203.0.113.7",
    "true-client-ip": "203.0.113.7",
}


def test_a_local_viewer_without_a_token_refuses_proxies_and_tunnels(tmp_path):
    # a tunnel that rewrites Host to localhost must not publish a viewer that
    # asks for no token
    with nb.init("p", capture_env=False) as run:
        run.add_scalar("loss", 1.0, step=0)

    local = ["127.0.0.1", "localhost", "[::1]", "::1"]
    app = create_app(
        tmp_path / "exp",
        cache_dir=tmp_path / "cache",
        allowed_hosts=local,
        local_only=True,
    )

    with TestClient(app, base_url="http://localhost") as c:
        assert c.get("/api/info").status_code == 200

        for name, value in PROXY_HEADERS.items():
            for path in ("/api/info", "/", "/assets/x.js"):
                res = c.get(path, headers={name: value})
                assert res.status_code == 403, (name, path)
                assert "--host 0.0.0.0" in res.text

            assert (
                c.post("/api/pins", json={}, headers={name: value}).status_code
                == 403
            )

        assert (
            c.get(
                "/api/info", headers={"x-forwarded-proto": "https"}
            ).status_code
            == 200
        )

    # with a token, or without one on purpose (--no-token), proxies are fine
    for token, local_only in (("s3cret", True), (None, False)):
        app = create_app(
            tmp_path / "exp",
            cache_dir=tmp_path / "cache",
            token=token,
            local_only=local_only,
        )
        auth = {"authorization": "token s3cret"} if token else {}

        with TestClient(app) as c:
            res = c.get("/api/info", headers={**PROXY_HEADERS, **auth})
            assert res.status_code == 200


def test_the_sign_in_cookie_is_secure_over_https(tmp_path):
    with nb.init("p", capture_env=False) as run:
        run.add_scalar("loss", 1.0, step=0)

    app = create_app(
        tmp_path / "exp", cache_dir=tmp_path / "cache", token="s3cret"
    )
    behind_proxy = {
        "x-forwarded-for": "203.0.113.7",
        "x-forwarded-host": "public.example",
    }

    with TestClient(app, follow_redirects=False) as c:
        res = c.get("/?token=s3cret", headers=behind_proxy)
        assert (
            res.status_code == 303
            and "Secure" not in res.headers["set-cookie"]
        )
        res = c.get(
            "/?token=s3cret",
            headers={**behind_proxy, "x-forwarded-proto": "https"},
        )
        assert res.status_code == 303 and res.headers["set-cookie"].endswith(
            "; Secure"
        )
        res = c.post(
            "/login",
            data={"token": "s3cret"},
            headers={"x-forwarded-proto": "https"},
        )
        assert (
            res.status_code == 303 and "; Secure" in res.headers["set-cookie"]
        )
        res = c.post("/login", data={"token": "s3cret"})
        assert (
            res.status_code == 303
            and "Secure" not in res.headers["set-cookie"]
        )

    with TestClient(
        app, base_url="https://testserver", follow_redirects=False
    ) as c:
        res = c.get("/?token=s3cret")
        assert (
            res.status_code == 303 and "; Secure" in res.headers["set-cookie"]
        )


def test_wrong_tokens_are_limited_to_twenty_a_minute(tmp_path):
    with nb.init("p", capture_env=False) as run:
        run.add_scalar("loss", 1.0, step=0)

    app = create_app(
        tmp_path / "exp", cache_dir=tmp_path / "cache", token="s3cret"
    )
    now = [1000.0]

    with (
        TestClient(app, follow_redirects=False) as browser,
        TestClient(app, follow_redirects=False) as c,
    ):
        # signed in before the guessing
        assert browser.get("/?token=s3cret").status_code == 303
        guard = app.middleware_stack

        while not hasattr(guard, "failures"):
            guard = guard.app

        guard.clock = lambda: now[0]
        ways = (
            lambda t: c.post("/login", data={"token": t}),
            lambda t: c.get(f"/?token={t}", headers={"accept": "text/html"}),
            lambda t: c.get(
                "/api/info", headers={"authorization": f"token {t}"}
            ),
        )

        for i in range(20):
            assert ways[i % 3](f"wrong{i}").status_code == 401

        # every way of signing in is refused, even with the right token
        for way in ways:
            assert way("wrong").status_code == 429
            assert way("s3cret").status_code == 429

        # a signed-in browser carries on
        assert browser.get("/api/info").status_code == 200
        now[0] += 59
        assert ways[0]("s3cret").status_code == 429
        now[0] += 1  # the minute has passed

        for way in ways:
            assert way("s3cret").status_code in (200, 303)


def test_viewer_pages_cannot_be_framed_by_another_site(client):
    for path in ("/", "/charts", "/figure.html"):
        res = client.get(path)
        assert res.headers["x-frame-options"] == "SAMEORIGIN"
        assert (
            res.headers["content-security-policy"] == "frame-ancestors 'self'"
        )


def test_writes_from_another_site_are_refused(client):
    body = {"project": "sweep", "add": "x.txt"}
    other = client.post(
        "/api/pins", json=body, headers={"origin": "https://evil.example"}
    )
    assert other.status_code == 403
    same = client.post(
        "/api/pins", json=body, headers={"origin": "http://testserver"}
    )
    assert same.status_code == 200


def test_artifacts_are_added_unlinked_and_restored_only_when_allowed(tmp_path):
    data = tmp_path / "exp" / "data" / "corpus"
    data.mkdir(parents=True)
    (data / "a.txt").write_text("hello", "utf-8")
    nb.add_artifact("datasets", "corpus", data, reference=True)
    locked = create_app(tmp_path / "exp", cache_dir=tmp_path / "c1")

    with TestClient(locked) as c:
        assert c.get("/api/info").json()["edit_artifacts"] is False
        res = c.post(
            "/api/artifacts/add",
            json={"project": "datasets", "name": "x", "path": "."},
        )
        assert res.status_code == 403

    app = create_app(
        tmp_path / "exp", cache_dir=tmp_path / "c2", edit_artifacts=True
    )

    with TestClient(app) as c:
        check = c.post(
            "/api/artifacts/check", json={"path": "data/corpus"}
        ).json()
        assert (
            check["exists"]
            and check["kind"] == "folder"
            and check["files"] == 1
        )
        assert check["resolved"] == str(data.resolve())
        assert "error" not in check
        # a folder holding artifact versions is refused before the review
        nested = c.post("/api/artifacts/check", json={"path": "datasets"})
        assert "contains artifact versions" in nested.json()["error"]
        assert (
            "is not set"
            in c.post(
                "/api/artifacts/check", json={"path": "$NOPE_X/a"}
            ).json()["error"]
        )
        new = c.post(
            "/api/artifacts/add",
            json={
                "project": "datasets",
                "name": "corpus",
                "path": "data/corpus",
                "type": "dataset",
                "metadata": {"rows": 1},
                # the same files as v1, added on purpose
                "allow_duplicate": True,
            },
        ).json()
        assert new == {"project": "datasets", "name": "corpus", "version": 2}
        art = nb.get_artifact("datasets/corpus:v2")
        assert art.reference == data.resolve() and art.manifest[
            "metadata"
        ] == {"rows": 1}

        res = c.post(
            "/api/artifacts/unlink",
            json={"project": "datasets", "name": "corpus", "version": 2},
        )
        assert res.json() == {"unlinked": [2]}
        listed = {
            (a["version"], a["unlinked"])
            for a in c.get("/api/artifacts").json()["artifacts"]
        }
        assert listed == {(1, False), (2, True)}
        assert (data / "a.txt").exists()  # referenced data is never touched

        # numbers stay taken while unlinked
        again = c.post(
            "/api/artifacts/add",
            json={
                "project": "datasets",
                "name": "corpus",
                "path": str(data),
                "allow_duplicate": 1,
            },
        ).json()
        assert again["version"] == 3

        c.post(
            "/api/artifacts/unlink",
            json={"project": "datasets", "name": "corpus"},
        )
        assert all(
            a["unlinked"] for a in c.get("/api/artifacts").json()["artifacts"]
        )
        res = c.post(
            "/api/artifacts/unlink",
            json={
                "project": "datasets",
                "name": "corpus",
                "version": 2,
                "restore": True,
            },
        )
        assert res.json() == {"restored": [2]}
        assert nb.get_artifact("datasets/corpus").version == 2


def test_storage_is_measured_only_on_request_and_pauses(tmp_path, monkeypatch):
    from nuboard.server import storage

    for i in range(3):
        with nb.init(
            "p", run_name=f"r{i}", capture_env=False, system_metrics=False
        ) as run:
            run.add_scalar({"loss": 1.0}, step=0)
            (run.path / "files").mkdir(exist_ok=True)
            (run.path / "files" / "big.bin").write_bytes(
                b"x" * (10_000 * (i + 1))
            )

    data = tmp_path / "elsewhere"
    data.mkdir()
    (data / "huge.bin").write_bytes(b"x" * 50_000)
    nb.add_artifact("p", "corpus", data, reference=True)
    nb.add_artifact("p", "model", data / "huge.bin")
    (tmp_path / "exp" / "p" / "reports").mkdir()
    (tmp_path / "exp" / "p" / "reports" / "r.md").write_text(
        "x" * 700, "utf-8"
    )
    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        assert c.get("/api/storage").json() == {
            "state": "idle",
            "progress": {},
            "result": None,
        }
        assert (
            c.post("/api/storage", json={"action": "nope"}).status_code == 400
        )
        # pause after the first item
        monkeypatch.setattr(storage, "PAUSE_AFTER_S", 0.0)
        c.post("/api/storage", json={"action": "start"})
        st = _wait(c, lambda s: s["state"] == "paused")
        assert st["progress"]["done"] == 1 and st["progress"]["total"] == 5
        monkeypatch.setattr(storage, "PAUSE_AFTER_S", 1000.0)
        c.post("/api/storage", json={"action": "resume"})
        res = _wait(c, lambda s: s["state"] == "idle")["result"]

    assert res["partial"] is False
    (proj,) = res["projects"]
    assert proj["run_count"] == 3 and proj["other_bytes"] == 700
    assert [r["files"] for r in proj["runs"]] == [30_000, 20_000, 10_000]
    assert all(r["scalars"] > 0 for r in proj["runs"])
    arts = {a["name"]: a for a in res["artifacts"]}
    assert (
        arts["corpus"]["reference"] and arts["corpus"]["referenced"] == 50_000
    )
    assert arts["corpus"]["bytes"] < 5_000  # only its manifest is stored here
    assert arts["model"]["bytes"] > 50_000 and not arts["model"]["reference"]
    assert (
        proj["artifacts_bytes"]
        == arts["corpus"]["bytes"] + arts["model"]["bytes"]
    )

    # kept across restarts
    again = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(again) as c:
        st = c.get("/api/storage").json()
        assert (
            st["state"] == "idle"
            and st["result"]["measured_at"] == res["measured_at"]
        )
        monkeypatch.setattr(storage, "PAUSE_AFTER_S", 0.0)
        c.post("/api/storage", json={"action": "start"})
        _wait(c, lambda s: s["state"] == "paused")
        c.post("/api/storage", json={"action": "stop"})
        assert (
            _wait(c, lambda s: s["state"] == "idle")["result"]["partial"]
            is True
        )


def _wait(c, ok, timeout=10.0):
    import time

    end = time.time() + timeout

    while time.time() < end:
        st = c.get("/api/storage").json()

        if ok(st):
            return st

        time.sleep(0.02)

    raise AssertionError(f"timed out: {st}")


def test_sweep_keys_find_a_late_nested_key_the_run_list_cuts(tmp_path):
    def config(edge_min):
        # 80 values shared by every run
        cfg = {f"k{i:03d}": i for i in range(80)}
        cfg["generator"] = {
            "config": {
                "weighted_sir_db": {"edge": {"min": edge_min, "max": 30}}
            },
            "layers": [64, 64],
        }
        return cfg

    for edge_min in (-5, 0, 5):
        with nb.init(
            "deep",
            run_name=f"e{edge_min}",
            config=config(edge_min),
            capture_env=False,
        ) as run:
            run.add_scalar({"loss": 1.0}, step=0)

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")
    key = "generator.config.weighted_sir_db.edge.min"

    with TestClient(app) as c:
        runs = c.get("/api/runs").json()["runs"]
        # the run list stays capped
        assert all(key not in r["config"] for r in runs)

        by_runs = c.get(
            "/api/sweep-keys",
            params={"runs": ",".join(r["key"] for r in runs)},
        )
        assert by_runs.json()["keys"] == [key]
        assert by_runs.json()["values"][key] == {
            r["key"]: int(r["name"][1:]) for r in runs
        }

        by_project = c.get(
            "/api/sweep-keys", params={"project": "deep"}
        ).json()
        assert by_project["keys"] == [key]
        assert (
            c.get("/api/sweep-keys", params={"runs": runs[0]["key"]}).json()[
                "keys"
            ]
            == []
        )


def test_sweep_keys_send_lists_as_json(tmp_path):
    for layers in ([64, 64], [128]):
        with nb.init(
            "lists", config={"layers": layers}, capture_env=False
        ) as run:
            run.add_scalar({"loss": 1.0}, step=0)

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        res = c.get("/api/sweep-keys", params={"project": "lists"}).json()
        assert sorted(res["values"]["layers"].values()) == [
            "[128]",
            "[64, 64]",
        ]


def test_sweep_keys_add_the_artifact_versions_runs_used(tmp_path):
    data = tmp_path / "data.txt"
    data.write_text("a")

    with nb.init("arts", capture_env=False) as prep:
        prep.add_artifact("corpus", data, type="dataset")
        data.write_text("ab")
        prep.add_artifact("corpus", data, type="dataset")

    for version in (1, 2):
        with nb.init("arts", config={"lr": 0.1}, capture_env=False) as run:
            run.use_artifact(f"corpus:v{version}")
            run.add_scalar({"loss": 1.0}, step=0)

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        res = c.get("/api/sweep-keys", params={"project": "arts"}).json()
        assert res["keys"] == ["inputs.corpus"]
        assert sorted(res["values"]["inputs.corpus"].values()) == ["v1", "v2"]


def test_input_versions_join_several_versions_of_one_artifact():
    refs = [
        {"artifact": "corpus", "version": 1},
        {"artifact": "corpus", "version": 3},
        {"artifact": "corpus", "version": 1},
        {"artifact": "model", "version": 2},
        "junk",
    ]
    assert _input_versions(refs) == {
        "inputs.corpus": "v1+v3",
        "inputs.model": "v2",
    }


PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def upload(client, data, name, kind, project="sweep"):
    return client.post(
        "/api/reports/upload",
        params={"project": project, "name": name, "kind": kind},
        content=data,
        headers={"content-type": "application/octet-stream"},
    )


def test_report_uploads_are_checked_stored_by_hash_and_served_locked_down(
    client,
):
    first = upload(client, PNG, "shot.PNG", "image").json()
    assert first["path"].startswith("files/") and first["path"].endswith(
        ".png"
    )
    # stored once
    assert (
        upload(client, PNG, "again.png", "image").json()["path"]
        == first["path"]
    )
    jpeg = upload(
        client, b"\xff\xd8\xff\xe0" + b"\x00" * 20, "photo.bin", "image"
    ).json()
    # the bytes decide the type, not the name
    assert jpeg["path"].endswith(".jpg")

    img = client.get(f"/api/reports/sweep/files/{first['path'][6:]}")
    assert img.headers["content-type"] == "image/png"
    assert img.headers["x-content-type-options"] == "nosniff"
    assert img.headers["content-security-policy"].startswith(
        "default-src 'none'"
    )
    assert "attachment" not in img.headers.get("content-disposition", "")

    log = upload(
        client, "épocas 1\nloss 0.5\n".encode(), "train.log", "text"
    ).json()
    assert log["path"].endswith(".log") and log["name"] == "train.log"
    served = client.get(f"/api/reports/sweep/files/{log['path'][6:]}")
    assert served.headers["content-type"] == "text/plain; charset=utf-8"
    assert served.headers["content-disposition"].startswith("attachment")
    assert served.text == "épocas 1\nloss 0.5\n"

    # a renamed HTML page is stored as plain text and downloaded, never
    # rendered
    html = upload(
        client, b"<script>alert(1)</script>", "page.html", "text"
    ).json()
    assert html["path"].endswith(".txt")
    page = client.get(f"/api/reports/sweep/files/{html['path'][6:]}")
    assert page.headers["content-type"].startswith("text/plain")

    refused = {
        "html as image": upload(
            client, b"<html><body>hi</body></html>", "x.png", "image"
        ),
        "script svg": upload(
            client, b"<svg><script>alert(1)</script></svg>", "x.svg", "image"
        ),
        "binary as text": upload(client, b"ab\x00cd", "x.txt", "text"),
        "latin-1 text": upload(
            client, "caf\xe9".encode("latin-1"), "x.txt", "text"
        ),
        "empty": upload(client, b"", "x.png", "image"),
        "unknown project": upload(
            client, PNG, "x.png", "image", project="zzz"
        ),
        "png as audio": upload(client, PNG, "x.wav", "audio"),
        "unknown kind": upload(client, PNG, "x.png", "video"),
    }

    for what, res in refused.items():
        assert res.status_code == 400, what
        assert res.json()["error"], what

    assert "not UTF-8" in refused["latin-1 text"].json()["error"]
    assert "PNG, JPEG, GIF or WebP" in refused["html as image"].json()["error"]
    wrong_type = client.post(
        "/api/reports/upload",
        params={"project": "sweep", "name": "a.png", "kind": "image"},
        json={"png": "x"},
    )
    assert wrong_type.status_code == 415


WAV = b"RIFF\x24\x00\x00\x00WAVEfmt " + b"\x00" * 28
AUDIO = {
    "a.wav": (WAV, ".wav", "audio/wav"),
    "a.flac": (b"fLaC\x00\x00\x00\x22" + b"\x00" * 20, ".flac", "audio/flac"),
    "tagged.mp3": (b"ID3\x04\x00" + b"\x00" * 20, ".mp3", "audio/mpeg"),
    "frame.mp3": (b"\xff\xfb\x90\x64" + b"\x00" * 20, ".mp3", "audio/mpeg"),
    "a.ogg": (b"OggS\x00\x02" + b"\x00" * 20, ".ogg", "audio/ogg"),
    "a.m4a": (b"\x00\x00\x00\x20ftypM4A " + b"\x00" * 20, ".m4a", "audio/mp4"),
    "a.webm": (b"\x1a\x45\xdf\xa3" + b"\x00" * 20, ".webm", "audio/webm"),
}


def test_report_audio_uploads_are_typed_from_their_bytes(client):
    for name, (data, ext, mime) in AUDIO.items():
        saved = upload(client, data, f"renamed-{name}.bin", "audio").json()
        assert saved["kind"] == "audio" and saved["path"].endswith(ext), name
        served = client.get(f"/api/reports/sweep/files/{saved['path'][6:]}")
        assert served.headers["content-type"] == mime, name
        assert served.headers["x-content-type-options"] == "nosniff"
        assert served.headers["content-security-policy"].startswith(
            "default-src 'none'"
        )
        assert "attachment" not in served.headers.get(
            "content-disposition", ""
        )

    refused = {
        # ADTS AAC: layer 0, not MPEG audio
        "aac frame": b"\xff\xf1\x50\x80" + b"\x00" * 20,
        "riff avi": b"RIFF\x00\x00\x00\x00AVI " + b"\x00" * 20,
        "html": b"<html><audio></audio></html>",
        "text": b"not audio at all",
    }

    for what, data in refused.items():
        res = upload(client, data, "x.wav", "audio")
        assert res.status_code == 400, what
        assert "WAV, FLAC, MP3" in res.json()["error"], what


def test_report_upload_limits_and_read_only_reports(tmp_path):
    with nb.init("p", config={}, capture_env=False) as run:
        run.add_scalar({"loss": 1.0}, step=0)

    small = create_app(
        tmp_path / "exp", cache_dir=tmp_path / "cache", max_text_bytes=10
    )

    with TestClient(small) as c:
        assert c.get("/api/info").json()["upload_limits"]["text"] == 10
        big = upload(c, b"x" * 11, "a.txt", "text", project="p")
        assert big.status_code == 413 and "at most" in big.json()["error"]
        assert (
            upload(c, b"x" * 10, "a.txt", "text", project="p").status_code
            == 200
        )

    tiny_audio = create_app(
        tmp_path / "exp", cache_dir=tmp_path / "cache", max_audio_bytes=44
    )

    with TestClient(tiny_audio) as c:
        assert c.get("/api/info").json()["upload_limits"]["audio"] == 44
        assert (
            upload(
                c, WAV + b"\x00" * 10, "a.wav", "audio", project="p"
            ).status_code
            == 413
        )
        assert upload(c, WAV, "a.wav", "audio", project="p").status_code == 200

    locked = create_app(
        tmp_path / "exp", cache_dir=tmp_path / "cache", read_only_reports=True
    )

    with TestClient(locked) as c:
        assert c.get("/api/info").json()["read_only_reports"] is True
        assert upload(c, PNG, "a.png", "image", project="p").status_code == 403
        assert upload(c, WAV, "a.wav", "audio", project="p").status_code == 403
        save = c.post(
            "/api/reports", json={"project": "p", "name": "r", "text": "# r"}
        )
        assert save.status_code == 403 and "read-only" in save.json()["error"]


def test_report_export_includes_uploaded_images_and_attachments(client):
    image = upload(client, PNG, "shot.png", "image").json()["path"]
    log = upload(client, b"step 1\n", "train.log", "text").json()["path"]
    sound = upload(client, WAV, "take.wav", "audio").json()["path"]
    text = (
        f"# Up\n\n![a shot]({image})\n\n[train.log]({log} "
        f'"attachment")\n\n[a take]({sound})\n'
    )
    client.post(
        "/api/reports", json={"project": "sweep", "name": "Up", "text": text}
    )
    zf = zipfile.ZipFile(
        io.BytesIO(client.get("/api/reports/sweep/Up/export").content)
    )
    md = zf.read("Up.md").decode()
    assert f"![a shot]({image})" in md and f"[train.log]({log})" in md
    assert zf.read(image) == PNG and zf.read(log) == b"step 1\n"
    assert f"[a take]({sound})" in md and zf.read(sound) == WAV


def test_sweep_hide_rules_are_stored_in_the_project(client, tmp_path):
    url = "/api/sweep-settings"
    assert client.get(url, params={"project": "sweep"}).json() == {"hide": ""}
    saved = client.post(
        url, json={"project": "sweep", "hide": " !seed   !.path "}
    )
    assert saved.json() == {"hide": "!seed !.path"}
    assert (
        client.get(url, params={"project": "sweep"}).json()["hide"]
        == "!seed !.path"
    )
    assert (
        client.post(url, json={"project": "zzz", "hide": "x"}).status_code
        == 400
    )
    assert (
        client.post(
            url, json={"project": "sweep", "hide": "x" * 1001}
        ).status_code
        == 400
    )
    assert client.get(url, params={"project": "zzz"}).json() == {"hide": ""}


def _log_x_chart(c, keys, group, **params):
    """Fetch `loss` for `keys` and return its x values and series metadata."""
    res = c.get(
        "/api/scalars",
        params={
            "runs": ",".join(keys),
            "metric": "loss",
            "points": 200,
            **group,
            **params,
        },
    )
    table = pa.ipc.open_stream(res.content).read_all()
    return table.column("x").to_numpy(), json.loads(
        table.schema.metadata[b"series"]
    )


@pytest.mark.parametrize("grouped", [False, True])
def test_log_x_spreads_points_over_every_decade(tmp_path, grouped):
    # 100k steps: compacted with three zoom levels, the coarsest far too sparse
    # for step 1-100
    for name, scale in (("long", 1), ("long2", 2))[: 2 if grouped else 1]:
        with nb.init("logx", run_name=name, capture_env=False) as run:
            for s in range(100_000):
                run.add_scalar({"loss": scale / (s + 1)}, step=s)

    with TestClient(
        create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")
    ) as c:
        keys = [r["key"] for r in c.get("/api/runs").json()["runs"]]
        group = {"group": "name"} if grouped else {}
        linear, _ = _log_x_chart(c, keys, group)
        log, series = _log_x_chart(c, keys, group, logx="1")
        # step 0 cannot be drawn on a log axis: it is left out and counted
        assert log.min() > 0
        assert all(s["nonpositive"] == 1 for s in series)
        assert "nonpositive" not in _log_x_chart(c, keys, group)[1][0]

        for lo, hi in ((1, 10), (10, 100), (100, 1000), (10_000, 100_000)):
            assert np.count_nonzero((log >= lo) & (log < hi)) >= 5, (lo, hi)

        assert np.count_nonzero(linear < 100) < np.count_nonzero(log < 100)
        # zoomed into the first decades, finer data still fills the view
        zoomed, _ = _log_x_chart(c, keys, group, logx="1", xmin=2, xmax=50)
        assert np.count_nonzero((zoomed >= 2) & (zoomed <= 50)) >= 40
        # wall time has no log axis: the flag is ignored
        assert (
            "nonpositive"
            not in _log_x_chart(c, keys, group, logx="1", x="time")[1][0]
        )


@pytest.mark.skipif(
    os.name == "nt", reason="TIME_WAIT does not block a bind on Windows"
)
def test_a_port_whose_server_just_stopped_is_reused():
    from nuboard.cli import _free_port

    server = socket.socket()
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("127.0.0.1", 0))
    server.listen()
    port = server.getsockname()[1]
    client = socket.create_connection(("127.0.0.1", port))
    conn, _ = server.accept()
    conn.close()  # the server closes first, so its side lingers in TIME_WAIT
    client.close()
    server.close()
    assert _free_port("127.0.0.1", port) == port


@pytest.mark.parametrize("where", ["parent", "project", "runs", "run"])
def test_project_files_save_from_any_viewer_root(tmp_path, where):
    with nb.init("proj", capture_env=False) as run:
        run.add_scalar({"loss": 1.0}, step=0)

    project = (tmp_path / "exp" / "proj").resolve()
    roots = {
        "parent": project.parent,
        "project": project,
        "runs": project / "runs",
        "run": run.path,
    }
    before = sorted(p for p in project.rglob("*") if p.is_dir())
    app = create_app(roots[where], cache_dir=tmp_path / "cache")
    defs = [{"name": "verdict", "type": "text"}]

    with TestClient(app) as c:
        r = c.post("/api/fields", json={"project": "proj", "fields": defs})
        assert r.status_code == 200 and r.json()["fields"] == defs
        assert (
            c.get("/api/fields", params={"project": "proj"}).json()["fields"]
            == defs
        )
        view = {
            "project": "proj",
            "name": "v",
            "state": {"page": "charts", "params": {}},
        }
        assert c.post("/api/views", json=view).json()["saved"] == "v.json"
        unknown = c.post(
            "/api/fields", json={"project": "nope", "fields": defs}
        )
        assert unknown.status_code == 400

    assert (
        json.loads((project / "fields.json").read_text("utf-8"))["fields"]
        == defs
    )
    assert (project / "views" / "v.json").is_file()
    after = sorted(
        p for p in project.rglob("*") if p.is_dir() and p.parent != project
    )
    assert [p for p in after if p not in before] == []


def test_query_fields_are_cached(client):
    res = client.get("/api/query-fields").json()
    names = {f["name"]: f for f in res["fields"]}
    assert (
        names["config.lr"]["values"] == [1e-4, 1e-3]
        and names["loss"]["kind"] == "metric"
    )
    assert names["tags"]["values"] == ["sweep"]
    again = client.get("/api/query-fields").json()
    assert (
        again["version"] == res["version"] and again["fields"] == res["fields"]
    )
    assert (
        client.get("/api/query-fields", params={"project": "nope"}).json()[
            "fields"
        ]
        == []
    )
