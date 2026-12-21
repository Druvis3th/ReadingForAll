"""Run in an isolated directory. Never opens the user's database."""

import tempfile, os, unittest
from pathlib import Path

test_home = tempfile.TemporaryDirectory()
os.environ["ISM_HOME"] = test_home.name
import server as r


class Consistency(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        r.DATA = Path(self.temp.name)
        r.DB = r.DATA / "test.db"
        r.VAULT = r.DATA / "vault"
        r.VAULT.mkdir()
        r.init()
        self.first = r.api(dict(op="load"))["history"][0]

    def save(self, *items):
        return r.api(dict(op="save", items=items))

    def test_stale_windows(self):
        second = self.save(dict(id="second", kind="layer", title="B"))["history"][-1]
        self.save(dict(self.first, deleted=True))
        with self.assertRaises(ValueError):
            self.save(dict(second, deleted=True))
        with self.assertRaises(ValueError):
            self.save(dict(kind="note", layer="first", text="stale"))
        p = r.VAULT / "new.md"
        p.write_text("New", "utf8")
        self.assertEqual(r.api(dict(op="sync"))["history"][-1]["layer"], "second")

    def test_locked_import(self):
        self.save(dict(self.first, locked=True))
        p = r.VAULT / "new.md"
        p.write_text("New", "utf8")
        self.assertTrue(r.api(dict(op="sync"))["issues"])
        self.assertEqual(p.read_text("utf8"), "New")

    def test_restore_cursor(self):
        r.backup("one")
        a = self.save(dict(kind="note", layer="first", text="A", title="A"))
        q = dict(epoch=a["epoch"], since=a["cursor"])
        self.assertEqual(r.api(dict(op="load", **q))["history"], [])
        b = r.api(dict(op="restore", name="one.db", **q))
        self.assertTrue(b["reset"])
        self.assertEqual(len(b["history"]), 1)


if __name__ == "__main__":
    unittest.main()
