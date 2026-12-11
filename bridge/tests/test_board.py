"""Bridge 0.5.0 board tool: schema refusals (Slice 1 check 9 and review S1 to S11), the stamp, the bridge's own slot,
superseding, journal refusal, snapshot restore, and the full loop through the fake Claude client.

Run:  python -I -B tests/test_board.py      (standard library only; nothing is written outside a temp folder)
"""

from __future__ import annotations

import copy
import http.client
import importlib.util
import os
import shutil
import tempfile
import time
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
_spec = importlib.util.spec_from_file_location("test_bridge_helpers", HERE / "test_bridge.py")
tb = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(tb)
cb, fake, Page = tb.cb, tb.fake, tb.Page


def board(**over):
    """A well formed board call; keyword arguments replace top level fields."""
    a = {"project": "project:sample-x", "title": "Sample X", "order": 0,
         "steps": [{"id": "a", "label": "A", "state": "done"}, {"id": "b", "label": "B", "state": "now"},
                   {"id": "c", "label": "C", "state": "waiting_you"}],
         "workers": [{"role": "builder", "at": "b", "doing": "building", "phase": "editing", "heard_min": 1}],
         "runs": [{"id": "r1", "label": "Run one", "done": 3, "total": 10, "state": "running", "where": "cluster", "heard_min": 2}],
         "needs": [{"id": "n1", "text": "Choose", "step": "c"}]}
    a.update(over)
    return a


class BoardSchemaTests(tb.HubCase):
    """Check 9 and review S4, S5, S6, S8, S9: refused before anything reaches the page."""

    def refused(self, args, words=""):
        return self.assertRefused("board", args, words)

    def test_check9_unknown_fields(self) -> None:
        self.refused(board(colour="red"), "not an accepted field")
        b = board()
        b["steps"][0]["extra"] = 1
        self.refused(b, "not an accepted field")
        self.refused(board(as_of=1), "not an accepted field")  # only the bridge stamps as_of
        self.refused(board(revs={}), "not an accepted field")

    def test_check9_thirteenth_step(self) -> None:
        steps = [{"id": f"s{i}", "label": "S", "state": "next"} for i in range(13)]
        self.refused(board(steps=steps, workers=[], needs=[]), "more than 12")
        steps.pop()
        text, err = self.call("board", board(steps=steps, workers=[], needs=[]))
        self.assertFalse(err, text)

    def test_check9_role_outside_enum_and_no_claude(self) -> None:
        for role in ("boss", "claude", "Builder"):
            b = board()
            b["workers"][0]["role"] = role
            self.refused(b, "must be one of")

    def test_check9_multi_line_text_and_angle_brackets(self) -> None:
        for bad in ("two\nlines", "a b", "tab\tin", "<b>bold</b>", "a > b"):
            self.refused(board(title=bad[:40]), "plain text only")
            b = board()
            b["needs"][0]["text"] = bad
            self.refused(b, "plain text only")

    def test_s4_ids_and_references(self) -> None:
        b = board()
        b["workers"][0]["at"] = "zz"
        self.refused(b, "not on this board")
        b = board()
        b["needs"][0]["step"] = "zz"
        self.refused(b, "not on this board")
        b = board()
        b["steps"][1]["id"] = "a"
        self.refused(b, "used twice")
        b = board()
        b["runs"].append(copy.deepcopy(b["runs"][0]))
        self.refused(b, "used twice")
        b = board()
        b["steps"][0]["id"] = "Upper"
        self.refused(b, "not accepted")
        self.refused(board(project="sample-x"), "not accepted")

    def test_s5_hourglasses_agree(self) -> None:
        self.refused(board(needs=[]), "no need is on it")
        b = board()
        b["needs"][0]["step"] = "a"
        self.refused(b, "done step")
        b = board()
        b["workers"][0]["phase"] = "waiting_you"
        self.refused(b, "not waiting for you")
        b = board(runs=[])
        b["workers"][0]["phase"] = "waiting_run"
        self.refused(b, "no run on this board is running")
        b = board()
        b["workers"][0]["phase"] = "waiting"
        self.refused(b, "must be one of")

    def test_s2_s3_s8_ages_and_run_numbers(self) -> None:
        b = board()
        del b["workers"][0]["heard_min"]
        self.refused(b, "heard_min is required")
        b = board()
        del b["runs"][0]["heard_min"]
        self.refused(b, "heard_min is required")
        for k, v, w in (("done", 11, "more than total"), ("total", 0, "below"), ("total", 100001, "above"), ("done", 1.5, "integer")):
            b = board()
            b["runs"][0][k] = v
            self.refused(b, w)
        b = board()
        b["runs"][0]["state"] = "queued"
        self.refused(b, "queued but reports progress")

    def test_s9_paused_and_remove(self) -> None:
        self.refused(board(paused=True), "paused board")
        self.refused(board(order=100), "above")
        self.refused({"project": "project:nothing", "remove": True}, "no board to remove")
        self.refused({"project": "project:sample-x", "remove": True, "title": "x"}, "project alone")
        self.refused({"project": "project:sample-x"}, "title is required")

    def test_f7c_a_paused_board_cannot_wait_for_him(self) -> None:
        self.refused(board(paused=True, runs=[]), "cannot wait for you")
        b = board(paused=True, runs=[], needs=[])
        b["steps"][2]["state"] = "next"
        b["workers"][0]["phase"] = "editing"
        text, err = self.call("board", b)
        self.assertFalse(err, text)
        b["needs"] = [{"id": "n1", "text": "Sign", "step": "b"}]
        self.refused(b, "cannot wait for you")

    def test_f9_bidirectional_controls_refused(self) -> None:
        for ch in ("\u202e", "\u2066", "\u2069", "\u200f", "\u061c"):
            self.refused(board(title="Sample" + ch + "X"), "title")
            b = board()
            b["workers"][0]["doing"] = "build" + ch
            self.refused(b, "doing")

    def test_show_cannot_make_a_board(self) -> None:
        self.assertRefused("show", {"id": "board:sample-x", "type": "board", "props": {"title": "x"}}, "board tool")


class BoardSlotTests(tb.HubCase):
    """Stamp, slot, supersede, journal refusal and snapshot (review S10, ruling 2 condition i)."""

    def test_stamp_and_revisions(self) -> None:
        t0 = time.time() * 1000
        text, err = self.call("board", board())
        self.assertFalse(err, text)
        b1 = self.hub.boards["project:sample-x"]
        self.assertGreaterEqual(b1["as_of"], t0 - 5)
        self.assertEqual(b1["rev"], 1)
        self.assertEqual(set(b1["revs"].values()), {1})
        nxt = board()
        nxt["runs"][0]["done"] = 7  # progress is not news
        nxt["workers"][0]["heard_min"] = 0  # an age is not news
        nxt["steps"][1]["state"] = "done"
        nxt["steps"][2]["state"] = "now"
        nxt["needs"] = []
        self.call("board", nxt)
        b2 = self.hub.boards["project:sample-x"]
        self.assertEqual(b2["rev"], 2)
        self.assertEqual(b2["revs"]["run:r1"], 1)
        self.assertEqual(b2["revs"]["worker:builder-1"], 1)
        self.assertEqual(b2["revs"]["step:b"], 2)
        self.assertNotIn("need:n1", b2["revs"])  # each call fully replaces the board
        # review F6: changed_at is kept with the revision, and moves when the item changes
        self.assertEqual(set(b1["changed_at"]), set(b1["revs"]))
        self.assertEqual(set(b1["changed_at"].values()), {b1["as_of"]})
        self.assertEqual(set(b2["changed_at"]), set(b2["revs"]))
        self.assertEqual(b2["changed_at"]["run:r1"], b1["as_of"])
        self.assertEqual(b2["changed_at"]["step:b"], b2["as_of"])
        time.sleep(0.01)
        self.call("board", board())
        b3 = self.hub.boards["project:sample-x"]
        self.call("board", board(needs=[{"id": "n1", "text": "Choose again, new words", "step": "c"}]))
        b4 = self.hub.boards["project:sample-x"]
        self.assertEqual(b4["revs"]["step:a"], b3["revs"]["step:a"])
        self.assertEqual(b4["changed_at"]["step:a"], b3["changed_at"]["step:a"])
        self.assertGreater(b4["revs"]["need:n1"], b3["revs"]["need:n1"])
        self.assertGreaterEqual(b4["changed_at"]["need:n1"], b4["as_of"])

    def test_board_message_superseded_and_not_counted_against_the_session_queue(self) -> None:
        for i in range(30):
            b = board()
            b["runs"][0]["done"] = i % 10
            self.call("board", b)
        with self.hub.cond:
            pending = [m for q, m in self.hub.outgoing.items() if self.hub._unacked(q) and m["type"] == "board"]
        self.assertEqual(len(pending), 1)
        self.assertEqual(self.hub.pending_agent(), 0)

    def test_s10_five_thousand_board_calls_then_propose_succeeds(self) -> None:
        page = self.page_with_plate()
        bytes_before = self.hub.journal_bytes
        for i in range(5000):
            b = board(project=f"project:sample-{i % 3}")
            b["runs"][0]["done"] = i % 10
            b["steps"][1]["label"] = f"B{i % 7}"
            text, err = cb.run_tool(self.hub, "board", b)[:2]
            self.assertFalse(err, text)
        self.assertEqual(len(self.hub.boards), 3)
        self.assertEqual(self.hub.journal_bytes, bytes_before)  # nothing was journaled
        with self.hub.cond:
            pending = [m for q, m in self.hub.outgoing.items() if self.hub._unacked(q) and m["type"] == "board"]
        self.assertLessEqual(len(pending), 3)
        text, err = self.call("propose", {"target": "sim:plate", "summary": "Run the plate"})
        self.assertFalse(err, text)
        self.assertEqual(page.journal("agent", {"op": "propose", "target": "sim:plate", "action": "run", "summary": "Run the plate"},
                                      seq=self.hub.next_seq - 1)[0], 200)

    def test_byte_cap_and_board_count(self) -> None:
        old = cb.MAX_BOARD_BYTES
        cb.MAX_BOARD_BYTES = 300
        try:
            self.assertRefused("board", board(), "more than 300")
            self.assertNotIn("project:sample-x", self.hub.boards)
        finally:
            cb.MAX_BOARD_BYTES = old

    def test_journal_refuses_boards(self) -> None:
        page = Page(self.hub)
        props = cb.stamp_board(None, board(), 1, 1)
        for src, cmd in (("script", {"op": "show", "id": "board:sample-x", "type": "board", "props": props}),
                         ("script", {"op": "show", "id": "x:y", "type": "board", "props": props}),
                         ("script", {"op": "remove", "id": "board:sample-x"})):
            s, d = page.journal(src, cmd)
            self.assertEqual(s, 422, d)
            self.assertIn("not journaled", d["error"])

    def test_snapshot_holds_the_latest_board_and_remove_drops_it(self) -> None:
        self.call("board", board())
        self.call("board", board(project="project:sample-y", title="Sample Y"))
        page = Page(self.hub)
        snap = page.get("/api/state")[1]
        self.assertEqual([b["project"] for b in snap["boards"]], ["project:sample-x", "project:sample-y"])
        text, err = self.call("board", {"project": "project:sample-x", "remove": True})
        self.assertFalse(err, text)
        snap = page.get("/api/state")[1]
        self.assertEqual([b["project"] for b in snap["boards"]], ["project:sample-y"])
        with self.hub.cond:
            last = self.hub.outgoing[self.hub.next_seq - 1]
        self.assertEqual((last["type"], last["args"]), ("board", {"project": "project:sample-x", "remove": True}))

    def test_answer_through_composer_names_the_need(self) -> None:
        self.call("board", board())
        page = Page(self.hub)
        self.assertEqual(page.journal("human", {"op": "ask", "text": "the left one", "refs": ["board:sample-x#n1"]})[0], 200)
        s, d = page.event("ask", {"text": "the left one", "refs": [{"ref": "board:sample-x#n1", "version": 1, "label": "need n1"}]})
        self.assertEqual(s, 200, d)
        self.assertIn("board:sample-x#n1", self.hub.messages[-1]["content"])

    def test_pages_served(self) -> None:
        page = Page(self.hub)
        for path, needle in (("/", "clarity-a2-live.js"), ("/v03.html", "clarity-live.js")):
            c = http.client.HTTPConnection("127.0.0.1", self.hub.port, timeout=10)
            c.request("GET", path, headers={"Host": page.host})
            r = c.getresponse()
            body = r.read().decode()
            csp = r.getheader("Content-Security-Policy")
            c.close()
            self.assertEqual(r.status, 200, path)
            self.assertIn(needle, body)
            self.assertIn("style-src-attr 'none'", csp)
            self.assertIn("script-src 'self'", csp)


class PageFallbackTests(tb.HubCase):
    """review F5: a page folder without the A2 board (a frozen v0.3 trial page, the v0.3 skin) gets the v0.3 page at /."""

    def test_root_falls_back_without_mount_board(self) -> None:
        page_dir = self.tmp / "oldpage"
        page_dir.mkdir()
        (page_dir / "clarity-library.css").write_text("/*css*/", encoding="utf-8")
        lib = page_dir / "clarity-library.js"
        self.hub.page_dir = page_dir
        bare = Page.bare(self.hub)
        lib.write_text("/*v03 only*/", encoding="utf-8")
        s, html, r = bare.req("GET", "/")
        self.assertEqual((s, r.getheader("Content-Security-Policy")), (200, cb.LIVE_CSP))
        self.assertIn(b"/static/clarity-live.js", html)
        self.assertNotIn(b"clarity-a2-live.js", html)
        time.sleep(0.02)
        lib.write_text("/*a2*/ C.mountBoard = mountBoard;", encoding="utf-8")
        os.utime(lib, None)
        s, html, _r = bare.req("GET", "/")
        self.assertEqual(s, 200)
        self.assertIn(b"/static/clarity-a2-live.js", html)
        self.assertIn(b"clarity-live.js", bare.req("GET", "/v03.html")[1])


class BoardStdioTests(unittest.TestCase):
    """The full loop through the fake Claude client in a child process: tools/list, a board, a refusal."""

    def test_fake_client_end_to_end(self) -> None:
        tmp = Path(tempfile.mkdtemp(prefix="clarity-board-stdio-"))
        fc = fake.FakeClaude(["--run-dir", str(tmp), "--root", str(tmp), "--ack-timeout", "0.3", "--owner-pid", str(os.getpid())])
        try:
            self.assertEqual(fc.init["result"]["serverInfo"]["version"], "0.5.0")
            tools = {t["name"]: t for t in fc.request("tools/list")["result"]["tools"]}
            self.assertIn("board", tools)
            self.assertFalse(tools["board"]["inputSchema"]["additionalProperties"])
            text, err = fc.call("board", board())
            self.assertFalse(err, text)
            self.assertIn("not open", text)
            text, err = fc.call("board", board(colour="red"))
            self.assertTrue(err)
            self.assertIn("not an accepted field", text)
            text, err = fc.call("board", {"project": "project:sample-x", "remove": True})
            self.assertFalse(err, text)
        finally:
            fc.close()
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
