import io
import shutil

import chess
import pytest
from fastapi.testclient import TestClient

from app.main import app
from sample_pgns import BLACK_REP

client = TestClient(app)


@pytest.fixture
def rep_id():
    r = client.post("/api/repertoires", files=[("files", ("my_sicilian.pgn", io.BytesIO(BLACK_REP.encode()), "text/plain"))])
    assert r.status_code == 200, r.text
    rid = r.json()["created"][0]["id"]
    yield rid
    client.delete(f"/api/repertoires/{rid}")


def test_upload_and_get(rep_id):
    r = client.get(f"/api/repertoires/{rep_id}").json()
    assert r["name"] == "my sicilian"
    assert r["color"] == "black"
    assert r["lines"] == 4
    assert len(r["tree"]["lines"]) == 4


def test_upload_rejects_garbage():
    r = client.post("/api/repertoires", files=[("files", ("x.pgn", io.BytesIO(b"hello"), "text/plain"))])
    assert r.status_code == 400


def test_patch_color(rep_id):
    r = client.patch(f"/api/repertoires/{rep_id}", json={"color": "white"})
    assert r.json()["color"] == "white"


def test_rename():
    rid = client.post("/api/repertoires/new", json={"name": "Kalashnikov 5. Nf4", "color": "black"}).json()["id"]
    r = client.patch(f"/api/repertoires/{rid}", json={"name": "  Kalashnikov 5. Nf3 "})
    assert r.status_code == 200 and r.json()["name"] == "Kalashnikov 5. Nf3"
    pgn = client.get(f"/api/repertoires/{rid}/pgn").text
    assert '[Event "Kalashnikov 5. Nf3"]' in pgn and "Nf4" not in pgn
    assert client.patch(f"/api/repertoires/{rid}", json={"name": "   "}).status_code == 400
    assert client.get(f"/api/repertoires/{rid}").json()["name"] == "Kalashnikov 5. Nf3"


def test_training_flow(rep_id):
    nxt = client.post("/api/training/next", json={"repertoire_ids": [rep_id]}).json()
    assert nxt["color"] == "black" and nxt["pool_size"] == 4
    r = client.post("/api/training/result", json={"repertoire_id": rep_id, "line_key": nxt["line_key"], "mistakes": 0})
    assert r.status_code == 200
    rep = client.get(f"/api/repertoires/{rep_id}").json()
    assert rep["line_stats"][nxt["line_key"]]["streak"] == 1
    assert rep["lines_seen"] == 1


def test_explorer_unavailable_without_index():
    assert client.get("/api/explorer/status").json()["available"] is False
    r = client.get("/api/explorer/moves", params={"fen": chess.STARTING_FEN})
    assert r.status_code == 503


@pytest.mark.skipif(shutil.which("stockfish") is None, reason="stockfish not installed")
def test_engine_analyse_and_check(rep_id):
    r = client.post("/api/engine/analyse", json={"fen": chess.STARTING_FEN, "depth": 8, "multipv": 2}).json()
    assert len(r["lines"]) == 2 and r["lines"][0]["pv_san"]
    job = client.post(f"/api/repertoires/{rep_id}/check", json={"depth": 8}).json()
    import time
    for _ in range(200):
        state = client.get(f"/api/check-jobs/{job['id']}").json()
        if state["status"] != "running":
            break
        time.sleep(0.1)
    assert state["status"] == "done", state
    assert state["done"] == state["total"]
    # every non-root node gets a verdict
    some = next(v for v in state["results"].values() if "loss" in v)
    assert some["loss"] >= 0


@pytest.mark.skipif(shutil.which("stockfish") is None, reason="stockfish not installed")
def test_check_flags_blunder():
    pgn = '[Event "x"]\n\n1. e4 e5 2. Nf3 (2. Bc4 Nc6) 2... Qh4 3. Nxh4 *'
    r = client.post("/api/repertoires", data={"color": "black"},
                    files=[("files", ("bad.pgn", io.BytesIO(pgn.encode()), "text/plain"))])
    rid = r.json()["created"][0]["id"]
    rep = client.get(f"/api/repertoires/{rid}").json()
    qh4 = next(n["id"] for n in rep["tree"]["nodes"] if n["san"] == "Qh4")
    job = client.post(f"/api/repertoires/{rid}/check", json={"depth": 10}).json()
    import time
    for _ in range(300):
        state = client.get(f"/api/check-jobs/{job['id']}").json()
        if state["status"] != "running":
            break
        time.sleep(0.1)
    verdict = state["results"][str(qh4)]
    assert verdict["flag"] == "blunder" and verdict["mover"] == "black", verdict
    client.delete(f"/api/repertoires/{rid}")


def test_create_empty_and_save_tree():
    rep = client.post("/api/repertoires/new", json={"name": "My London", "color": "white"}).json()
    rid = rep["id"]
    assert rep["lines"] == 0
    full = client.get(f"/api/repertoires/{rid}").json()
    assert len(full["tree"]["nodes"]) == 1  # just the start position
    tree = {"roots": [{"fen": chess.STARTING_FEN, "comments": ["My London"], "children": [
        {"uci": "d2d4", "comments": [], "nags": [], "children": [
            {"uci": "d7d5", "comments": [], "nags": [], "children": [
                {"uci": "c1f4", "comments": ["the London"], "nags": [1], "children": []}]},
            {"uci": "g8f6", "comments": [], "nags": [], "children": [
                {"uci": "c1f4", "comments": [], "nags": [], "children": []}]},
        ]},
    ]}]}
    saved = client.put(f"/api/repertoires/{rid}/tree", json=tree).json()
    assert saved["lines"] == 2
    by_san = {n["san"]: n for n in saved["tree"]["nodes"] if n["san"]}
    assert by_san["d5"]["children"] and saved["tree"]["nodes"][0]["comments"] == ["My London"]
    pgn = client.get(f"/api/repertoires/{rid}/pgn").text
    assert "1. d4 d5 ( 1... Nf6 2. Bf4 ) 2. Bf4 $1 { the London }" in pgn
    # training stats survive for lines that still exist
    client.post("/api/training/result", json={"repertoire_id": rid, "line_key": "0:d2d4 d7d5 c1f4", "mistakes": 0})
    tree["roots"][0]["children"][0]["children"].pop()  # delete 1...Nf6
    saved = client.put(f"/api/repertoires/{rid}/tree", json=tree).json()
    assert saved["lines"] == 1 and saved["lines_seen"] == 1
    bad = {"roots": [{"fen": chess.STARTING_FEN, "comments": [], "children": [{"uci": "e2e5", "children": []}]}]}
    assert client.put(f"/api/repertoires/{rid}/tree", json=bad).status_code == 400
    client.delete(f"/api/repertoires/{rid}")


@pytest.mark.skipif(shutil.which("stockfish") is None, reason="stockfish not installed")
def test_live_analysis_streams_and_switches():
    with client.websocket_connect("/api/engine/ws") as ws:
        ws.send_json({"type": "analyse", "fen": chess.STARTING_FEN, "multipv": 2, "max_depth": 12})
        depths, done = [], None
        while done is None:
            m = ws.receive_json()
            assert m["type"] == "info" and m["fen"] == chess.STARTING_FEN
            depths.append(m["depth"])
            if m["done"]:
                done = m
        assert len(depths) > 1 and depths == sorted(depths)  # streamed while deepening
        assert done["depth"] >= 12 and len(done["lines"]) == 2 and done["lines"][0]["pv_san"]
        # a new position replaces the running search
        after_e4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
        ws.send_json({"type": "analyse", "fen": chess.STARTING_FEN, "multipv": 1, "max_depth": 99})
        ws.send_json({"type": "analyse", "fen": after_e4, "multipv": 1, "max_depth": 8})
        while True:
            m = ws.receive_json()
            if m["fen"] == after_e4 and m["done"]:
                break
        assert m["lines"][0]["pv_san"]
