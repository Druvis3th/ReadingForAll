import os, tempfile, unittest
from unittest.mock import patch
import io, zipfile, base64, sqlite3
from pathlib import Path
from contextlib import closing

temp = tempfile.TemporaryDirectory()
os.environ["ISM_HOME"] = temp.name
import server as r, imports


def epub():
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr(
            "META-INF/container.xml",
            '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>',
        )
        z.writestr(
            "OPS/book.opf",
            """<package><metadata><title>书名</title><creator>作者</creator></metadata>
        <manifest><item id="a" href="one.xhtml"/><item id="b" href="two.xhtml"/><item id="c" href="image.png" properties="cover-image"/></manifest>
        <spine><itemref idref="b"/><itemref idref="a"/></spine></package>""",
        )
        z.writestr("OPS/image.png", b"\x89PNG\r\n\x1a\n")
        z.writestr("OPS/one.xhtml", "<h1>末章</h1><p>正文</p>")
        z.writestr("OPS/two.xhtml", "<h1>第一章</h1><p>起点</p>")
    return b.getvalue()


class Library(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        r.DATA = Path(self.dir.name)
        r.DB = r.DATA / "test.db"
        r.VAULT = r.DATA / "vault"
        r.VAULT.mkdir()
        r.init()

    def catalog(self):
        with closing(sqlite3.connect(r.DB)) as db:
            return imports.catalog(db)

    def test_formats(self):
        m, c = imports.parse_files({"x.epub": epub()})
        self.assertEqual((m["name"], m["author"]), ("书名", "作者"))
        self.assertTrue(m["cover"])
        self.assertEqual([x["title"] for x in c], ["第一章", "末章"])
        _, c = imports.parse_files(
            {
                "10.md": b"# Ten\n**ten**",
                "2.txt": "第一章 起点\n文字\n第二章 跳转\n例句".encode("gb18030"),
            }
        )
        self.assertEqual(len(c), 3)
        self.assertIn("<strong>ten</strong>", c[-1]["body"])
        _, c = imports.parse_files(
            {
                "x.html": b'<script>alert(1)</script><h1 onclick="bad()">x</h1><p>text<img src="https://example.org" onerror="bad()"></p>'
            }
        )
        self.assertNotIn("bad", c[0]["body"])
        self.assertNotIn("alert", c[0]["body"])
        self.assertNotIn("https", c[0]["body"])

    def test_updates(self):
        def bundle(body):
            f = io.BytesIO()
            with zipfile.ZipFile(f, "w") as z:
                z.writestr("repo-main/main.md", body)
            return imports.unpack(f.getvalue()), {"main.md": "repo-main/main.md"}, "v"

        with patch.object(
            imports,
            "fetch_repo",
            side_effect=[
                bundle("# Start\nA\n# End\nB"),
                None,
                bundle("# Before\nIntro\n# Start\nA\n# End\nB new"),
            ],
        ):
            token = r.api(dict(op="repo", url="https://github.com/example/test"))[
                "token"
            ]
            b = r.api(dict(op="import", token=token, paths=["main.md"]))
            old = self.catalog()[0]
            self.assertTrue(r.api(dict(op="update", id=b["id"]))["unchanged"])
            res = r.api(dict(op="update", id=b["id"]))
            self.assertEqual(
                (res["modified"], res["added"], res["unchanged"]), (1, 1, 1)
            )
            self.assertEqual(old["chapters"], self.catalog()[0]["chapters"][1:])
            self.assertTrue(list(r.config().glob("before-update*.db")))

    def test_backup(self):
        b = r.api(
            dict(
                op="import",
                files=[{"path": "new.epub", "data": base64.b64encode(epub()).decode()}],
            )
        )
        before = self.catalog()
        layer = r.api(dict(op="load"))["history"][-1]
        self.assertEqual(layer["scope"], b["id"])
        with self.assertRaises(ValueError):
            r.api(dict(op="save", items=[dict(layer, deleted=True)]))
        with self.assertRaises(ValueError):
            r.api(
                dict(
                    op="save",
                    items=[
                        dict(
                            kind="note",
                            layer="first",
                            chapter=before[0]["chapters"][0]["id"],
                        )
                    ],
                )
            )
        r.backup("snapshot")
        r.api(dict(op="archive", id=b["id"], archive=True))
        r.api(dict(op="restore", name="snapshot.db"))
        self.assertEqual(before, self.catalog())
        self.assertTrue(r.api(dict(op="search", q="起点", volume="5"))["hits"])
        with zipfile.ZipFile(r.api(dict(op="portable"))["path"]) as z:
            self.assertIn("app/imports.py", z.namelist())
            self.assertIn("app/python_lib/mistune/__init__.py", z.namelist())


if __name__ == "__main__":
    unittest.main()
