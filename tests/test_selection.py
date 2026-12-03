from __future__ import annotations

import time

import numpy as np
import pytest
from starlette.testclient import TestClient

import nuboard as nb
from nuboard.selection import (
    PickError,
    checkpoint_step,
    complete_steps,
    delete_pick,
    pareto_mask,
    read_picks,
    save_pick,
)
from nuboard.server import create_app


def _brute_front(values, directions):
    sign = np.array([1.0 if d == "min" else -1.0 for d in directions])
    x = values * sign
    return np.array(
        [
            not any(
                (x[j] <= x[i]).all() and (x[j] < x[i]).any()
                for j in range(len(x))
                if j != i
            )
            for i in range(len(x))
        ]
    )


def test_a_step_counts_only_when_every_metric_was_logged_there():
    series = {
        "loss": (np.arange(0, 300, 1), np.linspace(2, 1, 300)),  # every step
        # every 100
        "acc": (np.array([100, 200, 300]), np.array([0.5, 0.6, 0.7])),
    }
    steps, values, incomplete = complete_steps(series, ["acc", "loss"])
    assert steps.tolist() == [100, 200]  # loss has no step 300
    assert values[:, 0].tolist() == [0.5, 0.6]
    assert values[1, 1] == pytest.approx(series["loss"][1][200])
    assert incomplete == 299  # every other step that has one of them

    # a metric the run never logged leaves nothing complete
    assert len(complete_steps(series, ["acc", "ece"])[0]) == 0


def test_a_step_logged_twice_keeps_the_last_value_and_drops_non_finite():
    series = {
        "a": (np.array([1, 2, 2, 3]), np.array([1.0, 2.0, 2.5, np.nan])),
        "b": (np.array([1, 2, 3]), np.array([0.1, 0.2, 0.3])),
    }
    steps, values, _ = complete_steps(series, ["a", "b"])
    assert steps.tolist() == [1, 2]
    assert values[:, 0].tolist() == [1.0, 2.5]


def test_the_shortlist_is_the_pareto_front():
    rng = np.random.default_rng(3)

    for n, dirs in (
        (1, ["max"]),
        (50, ["max", "min"]),
        (700, ["max", "min", "min"]),
    ):
        # rounding makes ties
        values = rng.normal(size=(n, len(dirs))).round(1)
        assert (
            pareto_mask(values, dirs).tolist()
            == _brute_front(values, dirs).tolist()
        )

    # equal rows do not beat each other
    assert pareto_mask(
        np.array([[1.0, 1.0], [1.0, 1.0], [0.0, 2.0]]), ["max", "min"]
    ).tolist() == [
        True,
        True,
        False,
    ]
    assert pareto_mask(np.empty((0, 2)), ["min", "min"]).tolist() == []


def test_a_checkpoint_says_its_step_or_it_is_guessed_from_when_it_was_made():
    steps = np.array([100, 200, 300])
    times = np.array([10.0, 20.0, 30.0])
    assert checkpoint_step({"step": 250}, steps, times) == (250, True)
    assert checkpoint_step({"metadata": {"step": 120}}, steps, times) == (
        120,
        True,
    )
    assert checkpoint_step({"created": 21.0}, steps, times) == (200, False)
    assert checkpoint_step({"created": 5.0}, steps, times) == (None, False)
    assert checkpoint_step({"metadata": {"step": True}}, steps, times) == (
        None,
        False,
    )


def test_picks_are_saved_replaced_and_deleted(tmp_path):
    first = save_pick(
        tmp_path,
        {"run": "r1", "step": 10, "note": " best ", "metrics": {"a": 1}},
    )
    assert first["note"] == "best" and first["checkpoint"] is None
    second = save_pick(
        tmp_path,
        {
            "run": "r2",
            "step": 20,
            "checkpoint": {"artifact": "model", "version": 3},
        },
    )
    assert [p["run"] for p in read_picks(tmp_path)] == ["r1", "r2"]

    edited = save_pick(
        tmp_path, {"id": first["id"], "run": "r1", "step": 10, "note": "why"}
    )
    assert (
        edited["id"] == first["id"]
        and edited["note"] == "why"
        and "edited" in edited
    )
    assert [p["note"] for p in read_picks(tmp_path)] == ["why", ""]

    assert delete_pick(tmp_path, second["id"]) is True
    assert delete_pick(tmp_path, second["id"]) is False
    assert [p["run"] for p in read_picks(tmp_path)] == ["r1"]

    with pytest.raises(PickError):
        save_pick(tmp_path, {"run": "r1", "step": 1.5})

    with pytest.raises(PickError):
        save_pick(tmp_path, {"run": "", "step": 1})


@pytest.fixture
def client(tmp_path):
    (tmp_path / "ckpt.bin").write_bytes(b"x")

    for name, peak, ece in (
        ("long", 0.84, 0.02),
        ("short", 0.80, 0.01),
        ("worse", 0.70, 0.05),
    ):
        with nb.init("vit", run_name=name, capture_env=False) as run:
            for s in range(0, 3001, 100):
                run.add_scalar("train/loss", 2 - s / 3000, step=s)

                if s and s % 1000 == 0:
                    run.add_scalar(
                        {"val/acc": peak * s / 3000, "val/ece": ece + s / 1e6},
                        step=s,
                    )

            run.add_artifact(
                "model", tmp_path / "ckpt.bin", type="checkpoint", step=2000
            )

    with nb.init("vit", run_name="no-ece", capture_env=False) as run:
        run.add_scalar("val/acc", 0.9, step=1000)

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        yield c


def test_steps_are_scored_and_runs_missing_a_metric_are_listed(client):
    runs = client.get("/api/runs").json()["runs"]
    keys = ",".join(r["key"] for r in runs)
    got = client.get(
        "/api/steps",
        params={
            "runs": keys,
            "m": ["val/acc", "val/ece"],
            "d": ["max", "min"],
        },
    ).json()

    assert got["complete"] == 9  # 3 runs × steps 1000, 2000, 3000
    assert got["coverage"] == {"val/acc": 4, "val/ece": 3}
    assert [(u["name"], u["missing"]) for u in got["unranked"]] == [
        ("no-ece", ["val/ece"])
    ]

    names = [r["name"] for r in got["runs"]]
    front = [
        (names[i], s)
        for i, s in zip(got["front"]["run"], got["front"]["step"])
    ]
    # best accuracy first; "worse" never wins on anything; the lowest ECE is at
    # short's 1000
    assert front[0] == ("long", 3000)
    assert ("short", 1000) in front and not any(n == "worse" for n, _ in front)
    assert got["front_count"] == len(front)
    assert got["front_count"] + got["others_count"] == 9
    assert len(got["front"]["values"]) == 2

    long = next(r for r in got["runs"] if r["name"] == "long")
    assert long["checkpoints"] == [
        {
            "artifact": "model",
            "version": 1,
            "project": "vit",
            "type": "checkpoint",
            "step": 2000,
            "exact": True,
            "row": 2000,
        }
    ]

    assert (
        client.get(
            "/api/steps", params={"runs": keys, "m": ["val/acc"]}
        ).status_code
        == 400
    )
    assert (
        client.get(
            "/api/steps",
            params={"runs": keys, "m": ["a", "a"], "d": ["min", "min"]},
        )
    ).status_code == 400


def test_picks_round_trip(client):
    run = client.get("/api/runs").json()["runs"][0]
    pick = {
        "run": run["id"],
        "step": 2000,
        "note": "good",
        "metrics": {"val/acc": 0.5},
    }
    saved = client.post(
        "/api/picks", json={"project": "vit", "pick": pick}
    ).json()["pick"]
    listed = client.get("/api/picks", params={"project": "vit"}).json()[
        "picks"
    ]
    assert [(p["id"], p["key"], p["project"]) for p in listed] == [
        (saved["id"], run["key"], "vit")
    ]
    assert (
        client.post(
            "/api/picks", json={"project": "nope", "pick": pick}
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/picks", json={"project": "vit", "pick": {}}
        ).status_code
        == 400
    )
    gone = client.post(
        "/api/picks", json={"project": "vit", "delete": saved["id"]}
    ).json()
    assert gone == {"deleted": saved["id"], "existed": True}
    assert client.get("/api/picks").json()["picks"] == []


def test_a_checkpoint_from_before_the_first_complete_step_has_no_row(
    tmp_path,
):
    (tmp_path / "ckpt.bin").write_bytes(b"x")

    with nb.init(
        "p", dir=tmp_path / "exp", run_name="early", capture_env=False
    ) as run:
        run.add_scalar("a", 1.0, step=0)
        run.flush()
        time.sleep(0.05)
        # no step: guessed from when it was made, after step 0 was logged
        run.add_artifact("model", tmp_path / "ckpt.bin", type="checkpoint")
        time.sleep(0.05)
        run.add_scalar({"a": 0.5, "b": 0.5}, step=1000)

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        key = c.get("/api/runs").json()["runs"][0]["key"]
        got = c.get(
            "/api/steps",
            params={"runs": key, "m": ["a", "b"], "d": ["min", "min"]},
        ).json()

    (ckpt,) = got["runs"][0]["checkpoints"]
    assert (ckpt["step"], ckpt["exact"], ckpt["row"]) == (0, False, None)


def test_steps_keep_chosen_rows_and_each_scalars_best(client, monkeypatch):
    from nuboard.server.routes import select

    monkeypatch.setattr(select, "MAX_FRONT", 1)
    monkeypatch.setattr(select, "MAX_POINTS", 1)
    runs = client.get("/api/runs").json()["runs"]
    keys = ",".join(r["key"] for r in runs)
    worse = next(r["key"] for r in runs if r["name"] == "worse")
    got = client.get(
        "/api/steps",
        params={
            "runs": keys,
            "m": ["val/acc", "val/ece"],
            "d": ["max", "min"],
            "keep": f"{worse}@1000,{worse}@2000,{worse}@x",
        },
    ).json()
    names = [r["name"] for r in got["runs"]]
    front = {
        (names[i], s)
        for i, s in zip(got["front"]["run"], got["front"]["step"])
    }
    others = {
        (names[i], s)
        for i, s in zip(got["others"]["run"], got["others"]["step"])
    }

    # cut to one row, but the best of each scalar is still sent
    assert front == {("long", 3000), ("short", 1000)}
    # the sample holds one row, but chosen rows are always sent
    assert {("worse", 1000), ("worse", 2000)} <= others

    # a chosen row on the front, past the cut, is sent too
    monkeypatch.setattr(select, "MAX_FRONT", 100)
    full = client.get(
        "/api/steps",
        params={
            "runs": keys,
            "m": ["val/acc", "val/ece"],
            "d": ["max", "min"],
        },
    ).json()
    key_of = [r["key"] for r in full["runs"]]
    name_of = [r["name"] for r in full["runs"]]
    rest = [
        (key_of[i], name_of[i], s)
        for i, s in zip(full["front"]["run"], full["front"]["step"])
        if (name_of[i], s) not in front
    ]
    assert rest
    key, name, step = rest[0]
    monkeypatch.setattr(select, "MAX_FRONT", 1)
    got = client.get(
        "/api/steps",
        params={
            "runs": keys,
            "m": ["val/acc", "val/ece"],
            "d": ["max", "min"],
            "keep": f"{key}@{step}",
        },
    ).json()
    names = [r["name"] for r in got["runs"]]
    assert (name, step) in {
        (names[i], s)
        for i, s in zip(got["front"]["run"], got["front"]["step"])
    }


def test_a_checkpoint_without_a_step_is_guessed_on_the_chosen_scalars(
    tmp_path,
):
    (tmp_path / "ckpt.bin").write_bytes(b"x")

    with nb.init("vit", run_name="epochs", capture_env=False) as run:
        for epoch in (1, 2):
            # batches on one axis, epochs on another
            run.add_scalar("train/loss", 1 / epoch, step=epoch * 1000)
            run.add_scalar("val/acc", epoch / 3, step=epoch)
            time.sleep(0.01)
            # no step given: guessed from when it was made
            run.add_artifact("model", tmp_path / "ckpt.bin")
            time.sleep(0.01)

    app = create_app(tmp_path / "exp", cache_dir=tmp_path / "cache")

    with TestClient(app) as c:
        key = c.get("/api/runs").json()["runs"][0]["key"]
        got = c.get(
            "/api/steps", params={"runs": key, "m": "val/acc", "d": "max"}
        ).json()

    # on the epoch axis of val/acc, never train/loss's batch steps
    assert [
        (c["version"], c["step"], c["exact"], c["row"])
        for c in got["runs"][0]["checkpoints"]
    ] == [(1, 1, False, 1), (2, 2, False, 2)]


def test_pareto_mask_matches_a_brute_force_front():
    rng = np.random.default_rng(3)

    for _ in range(200):
        k = int(rng.integers(1, 5))
        n = int(rng.integers(0, 40))
        # rounded, so equal values and equal rows happen
        values = np.round(rng.normal(size=(n, k)), 1)
        dirs = list(rng.choice(["min", "max"], k))
        x = values * np.array([1 if d == "min" else -1 for d in dirs])
        want = [
            not any(
                np.all(x[j] <= x[i]) and np.any(x[j] < x[i]) for j in range(n)
            )
            for i in range(n)
        ]
        assert pareto_mask(values, dirs).tolist() == want


def test_a_bad_json_body_is_a_400_not_a_crash(client):
    headers = {"content-type": "application/json"}
    bad = client.post("/api/picks", content=b"not json", headers=headers)
    listed = client.post("/api/picks", content=b"[1]", headers=headers)
    plain = client.post("/api/picks", content=b"{}")

    assert (bad.status_code, listed.status_code) == (400, 400)
    assert plain.status_code == 415


def test_a_picks_checkpoint_in_another_project_is_kept_by_its_path(client):
    with nb.init("zoo", run_name="maker", capture_env=False) as run:
        run.add_scalar("x", 1.0, step=0)

    run = client.get("/api/runs").json()["runs"][0]
    sent = {
        "run": run["id"],
        "step": 2000,
        "checkpoint": {"artifact": "model", "version": 2, "project": "zoo"},
    }
    saved = client.post(
        "/api/picks", json={"project": "vit", "pick": sent}
    ).json()["pick"]
    listed = client.get("/api/picks", params={"project": "vit"}).json()[
        "picks"
    ]

    # saved relative to the pick's project, named again when read
    assert saved["checkpoint"] == {
        "artifact": "model",
        "version": 2,
        "project_path": "../zoo",
    }
    assert listed[0]["checkpoint"]["project"] == "zoo"

    # the pick's own project is not written
    own = {**sent, "checkpoint": {"artifact": "m", "project": "vit"}}
    saved = client.post(
        "/api/picks", json={"project": "vit", "pick": own}
    ).json()["pick"]
    assert saved["checkpoint"] == {"artifact": "m", "version": None}

    # a project name that cannot be found is kept, not taken for "vit"
    lost = {**sent, "checkpoint": {"artifact": "m", "project": "gone"}}
    saved = client.post(
        "/api/picks", json={"project": "vit", "pick": lost}
    ).json()["pick"]
    assert saved["checkpoint"] == {
        "artifact": "m",
        "version": None,
        "project": "gone",
    }
