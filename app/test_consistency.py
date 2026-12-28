"""Run in an isolated directory. Never opens the user's database."""

import tempfile, os, unittest, json, sqlite3, zipfile, base64
from pathlib import Path
from contextlib import closing

test_home = tempfile.TemporaryDirectory()
os.environ["ISM_HOME"] = test_home.name
import server as r


def make_v1(path, doc=None):
    doc = doc or {
        "kind": "layer",
        "id": "first",
        "title": "旧版图层",
        "visible": True,
        "rev": 1,
        "at": 1,
        "created": 1,
    }
    with closing(sqlite3.connect(path)) as db:
        db.executescript(
            """pragma user_version=1;
            create table versions(seq integer primary key,id text,doc text);
            create index byid on versions(id,seq);
            create table files(id text primary key,path text,hash text,rev integer);
            create table generated(path text primary key,hash text);
            create table books(id text primary key,meta text not null,cover text,source text,etag text,selection text,stamp text);
            create table chapters(id text primary key,book text not null,ord integer,title text,source text,checksum text,body text,plain text);
            create index book_chapters on chapters(book,ord);"""
        )
        db.execute(
            "insert into versions(id,doc) values(?,?)",
            (doc["id"], json.dumps(doc, ensure_ascii=False)),
        )
        db.commit()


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

    def test_v1_migration_creates_verified_upgrade_snapshot(self):
        with tempfile.TemporaryDirectory() as d:
            r.DATA = Path(d)
            r.DB = r.DATA / "legacy.db"
            r.VAULT = r.DATA / "vault"
            r.VAULT.mkdir()
            make_v1(r.DB)
            r.verify(r.DB)  # v1 remains acceptable to verify
            r.init()
            with closing(sqlite3.connect(r.DB)) as db:
                self.assertEqual(db.execute("pragma user_version").fetchone()[0], 2)
                cols = [x[1] for x in db.execute("pragma table_info(app_state)")]
                self.assertEqual(cols, ["key", "val", "updated_at"])
                self.assertEqual(
                    [x[0] for x in db.execute("select name from sqlite_master where type='index' and name='byid'")],
                    ["byid"],
                )
            upgrades = list((r.DATA / "backups").glob("upgrade-*.db"))
            self.assertEqual(len(upgrades), 1)
            with closing(sqlite3.connect(upgrades[0])) as db:
                self.assertEqual(db.execute("pragma user_version").fetchone()[0], 1)
                self.assertEqual(db.execute("select count(*) from versions").fetchone()[0], 1)
            r.verify(upgrades[0])  # old v1 backup validates
            load = r.api(dict(op="load"))
            self.assertEqual(load["state"], r.empty_state())
            self.assertEqual(load["history"][0]["title"], "旧版图层")

    def test_future_schema_and_bad_v2_state_are_rejected(self):
        saved = (r.DATA, r.DB, r.VAULT)
        with tempfile.TemporaryDirectory() as d:
            r.DATA = Path(d)
            r.DB = r.DATA / "future.db"
            r.VAULT = r.DATA / "vault"
            r.VAULT.mkdir()
            with closing(sqlite3.connect(r.DB)) as db:
                db.execute("pragma user_version=3")
                db.commit()
            with self.assertRaisesRegex(ValueError, "版本过高"):
                r.init()
        r.DATA, r.DB, r.VAULT = saved
        r.api(dict(op="state_set", patch={"progress": {"c1": 1}}, mode="replace"))
        with closing(sqlite3.connect(r.DB)) as db:
            db.execute("update app_state set val='{broken' where key='progress'")
            db.commit()
        with self.assertRaises(ValueError):
            r.verify(r.DB)

    def test_load_always_returns_normalized_state(self):
        load = r.api(dict(op="load", epoch=r.EPOCH, since=1))
        self.assertEqual(
            load["state"],
            {
                "progress": {},
                "reading_log": {},
                "favorites": [],
                "layer_orders": {},
                "last_read": {"global": "", "byBook": {}},
                "graph_layouts": {},
            },
        )
        self.assertFalse(load["reset"])
        self.assertEqual(load["history"], [])

    def test_state_set_replace_and_persistence_without_versions(self):
        before = r.api(dict(op="load"))
        res = r.api(
            dict(
                op="state_set",
                mode="replace",
                patch={
                    "progress": {"c1": 30, "c2": 80},
                    "favorites": ["a", "b"],
                    "reading_log": {"2026-01-01": {"c1": 15}},
                    "layer_orders": {"ismism": ["first", "x"]},
                    "last_read": {"global": "c1", "byBook": {"ismism": "c1"}},
                    "graph_layouts": {"k1": {"n1": {"x": 1, "y": 2}}},
                },
            )
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["state"]["progress"], {"c1": 30, "c2": 80})
        self.assertEqual(res["state"]["favorites"], ["a", "b"])
        loaded = r.api(dict(op="load"))
        self.assertEqual(loaded["state"], res["state"])
        self.assertEqual(loaded["cursor"], before["cursor"])
        self.assertEqual(
            loaded["history"], before["history"]
        )  # app_state never enters versions
        with closing(sqlite3.connect(r.DB)) as db:
            self.assertEqual(
                db.execute("select count(*) from versions").fetchone()[0],
                before["cursor"],
            )
            self.assertEqual(
                db.execute("select count(*) from app_state").fetchone()[0], 6
            )
        # replace only touches keys present in patch
        res2 = r.api(
            dict(op="state_set", mode="replace", patch={"progress": {"c1": 5}})
        )
        self.assertEqual(res2["state"]["progress"], {"c1": 5})
        self.assertEqual(res2["state"]["favorites"], ["a", "b"])
        with closing(sqlite3.connect(r.DB)) as db:
            stamp = db.execute(
                "select max(updated_at) from app_state"
            ).fetchone()[0]
        res3 = r.api(
            dict(op="state_set", patch={"favorites": ["z"]})
        )
        self.assertEqual(res3["state"]["progress"], {"c1": 5})
        with closing(sqlite3.connect(r.DB)) as db:
            self.assertGreater(
                db.execute("select max(updated_at) from app_state").fetchone()[0],
                stamp,
            )

    def test_state_set_merge_rules_and_bad_graph_nodes(self):
        r.api(
            dict(
                op="state_set",
                mode="replace",
                patch={
                    "progress": {"c1": 30, "c2": 80},
                    "favorites": ["a", "b"],
                    "reading_log": {"2026-01-01": {"c1": 10, "c2": 30}},
                    "layer_orders": {
                        "ismism": ["first", "second"],
                        "b1": ["x"],
                    },
                    "last_read": {
                        "global": "first",
                        "byBook": {"ismism": "old", "b1": "x"},
                    },
                    "graph_layouts": {
                        "l1": {"n1": {"x": 1, "y": 2}, "n2": {"x": 3, "y": 4}}
                    },
                },
            )
        )
        incoming = {
            "progress": {"c1": 20, "c2": 100, "c3": 5},
            "favorites": ["b", "c", "a", "d"],
            "reading_log": {
                "2026-01-01": {"c1": 25, "c2": 5, "c3": 7},
                "2026-01-02": {"c1": 15},
            },
            "layer_orders": {"ismism": ["other"], "new": ["a"]},
            "last_read": {
                "global": "new",
                "byBook": {"ismism": "new", "b1": "x2", "b2": "y"},
            },
            "graph_layouts": {
                "l1": {
                    "n1": {"x": 9, "y": 9},
                    "n2": {"x": 8, "y": 8},
                    "n3": {"x": 5, "y": 6},
                    "bad": None,
                    "bad2": {"x": 1},
                    "bad3": {"x": "x", "y": 2},
                },
                "l2": {"n": {"x": 7, "y": 8}},
            },
        }
        res = r.api(dict(op="state_set", mode="merge", patch=incoming))
        state = res["state"]
        self.assertEqual(state["progress"], {"c1": 30, "c2": 100, "c3": 5})
        self.assertEqual(state["favorites"], ["a", "b", "c", "d"])
        self.assertEqual(
            state["reading_log"],
            {
                "2026-01-01": {"c1": 25, "c2": 30, "c3": 7},
                "2026-01-02": {"c1": 15},
            },
        )
        self.assertEqual(
            state["layer_orders"], {"ismism": ["first", "second"], "b1": ["x"], "new": ["a"]}
        )
        self.assertEqual(
            state["last_read"],
            {
                "global": "first",
                "byBook": {"ismism": "old", "b1": "x", "b2": "y"},
            },
        )
        self.assertEqual(
            state["graph_layouts"],
            {
                "l1": {
                    "n1": {"x": 1, "y": 2},
                    "n2": {"x": 3, "y": 4},
                    "n3": {"x": 5, "y": 6},
                },
                "l2": {"n": {"x": 7, "y": 8}},
            },
        )
        self.assertEqual(r.api(dict(op="load"))["state"], state)
        # Empty last_read fields are filled by merge.
        r.api(
            dict(
                op="state_set",
                mode="replace",
                patch={"last_read": {"global": "", "byBook": {"ismism": ""}}},
            )
        )
        filled = r.api(
            dict(
                op="state_set",
                mode="merge",
                patch={"last_read": {"global": "book1", "byBook": {"ismism": "book1"}}},
            )
        )["state"]["last_read"]
        self.assertEqual(filled, {"global": "book1", "byBook": {"ismism": "book1"}})

    def test_state_set_invalid_key_value_mode_rolls_back(self):
        r.api(dict(op="state_set", patch={"progress": {"c1": 10}}, mode="replace"))
        with self.assertRaisesRegex(ValueError, "不支持的状态键"):
            r.api(
                dict(
                    op="state_set",
                    mode="replace",
                    patch={"progress": {"c1": 99}, "bogus": {}},
                )
            )
        with self.assertRaisesRegex(ValueError, "favorites"):
            r.api(
                dict(
                    op="state_set",
                    mode="replace",
                    patch={"progress": {"c1": 99}, "favorites": "not-an-array"},
                )
            )
        with self.assertRaisesRegex(ValueError, "mode"):
            r.api(
                dict(
                    op="state_set",
                    mode="shallow",
                    patch={"progress": {"c1": 99}},
                )
            )
        with self.assertRaisesRegex(ValueError, "x 和 y"):
            r.api(
                dict(
                    op="state_set",
                    mode="replace",
                    patch={"progress": {"c1": 99}, "graph_layouts": {"k": {"n": {"x": 1}}}},
                )
            )
        self.assertEqual(r.api(dict(op="load"))["state"]["progress"], {"c1": 10})
        with closing(sqlite3.connect(r.DB)) as db:
            self.assertEqual(
                [x[0] for x in db.execute("select key from app_state order by key")],
                ["progress"],
            )

    def test_restore_v1_upgrades_and_returns_state(self):
        r.api(dict(op="state_set", patch={"progress": {"c1": 70}}, mode="replace"))
        self.save(
            dict(kind="note", layer="first", text="newer note", title="newer")
        )
        old_epoch = r.api(dict(op="load"))["epoch"]
        legacy = r.config() / "legacy.db"
        make_v1(
            legacy,
            {
                "kind": "layer",
                "id": "first",
                "title": "旧版图层",
                "visible": True,
                "rev": 1,
                "at": 1,
                "created": 1,
            },
        )
        res = r.api(dict(op="restore", name="legacy.db"))
        self.assertTrue(res["reset"])
        self.assertNotEqual(res["epoch"], old_epoch)
        self.assertEqual(res["state"], r.empty_state())
        self.assertEqual(res["history"][0]["title"], "旧版图层")
        with closing(sqlite3.connect(r.DB)) as db:
            self.assertEqual(db.execute("pragma user_version").fetchone()[0], 2)
            self.assertEqual(db.execute("select count(*) from app_state").fetchone()[0], 0)
        self.assertTrue(list(r.config().glob("upgrade-*.db")))
        # A v1 backup still verifies after the live DB has moved to v2.
        r.verify(legacy)
        returned = r.api(dict(op="state_set", patch={"favorites": ["after"]}, mode="replace"))
        self.assertTrue(returned["ok"])
        self.assertEqual(r.api(dict(op="load"))["state"]["favorites"], ["after"])

    def test_state_survives_backup_restore(self):
        r.api(dict(op="state_set", patch={"progress": {"c1": 80}}, mode="replace"))
        r.backup("with-state")
        r.api(dict(op="state_set", patch={"progress": {"c1": 5}}, mode="replace"))
        r.api(dict(op="restore", name="with-state.db"))
        self.assertEqual(r.api(dict(op="load"))["state"]["progress"], {"c1": 80})
        with zipfile.ZipFile(r.api(dict(op="portable"))["path"]) as z:
            with tempfile.TemporaryDirectory() as d:
                out = Path(d) / "portable.db"
                out.write_bytes(z.read("data/ismism.db"))
                with closing(sqlite3.connect(out)) as db:
                    self.assertEqual(db.execute("pragma user_version").fetchone()[0], 2)
                    val = db.execute("select val from app_state where key='progress'").fetchone()[0]
                    self.assertEqual(json.loads(val), {"c1": 80})
                r.verify(out)

    def latest_docs(self):
        with closing(sqlite3.connect(r.DB)) as db:
            return r.latest(db)

    def test_bidirectional_reference_zone_follows_links(self):
        a = self.save(
            dict(kind="note", id="a", layer="first", title="Alpha", text="aaa")
        )["history"][-1]
        b = self.save(
            dict(kind="note", id="b", layer="first", title="Beta", text="bbb")
        )["history"][-1]
        self.assertFalse(r.api(dict(op="sync"))["issues"])
        pa, pb = r.note_file(a), r.note_file(b)
        self.assertNotIn("被引用（", pb.read_text("utf8"))
        a = self.save(dict(a, links=[{"id": "b", "type": "关联"}]))["history"][-1]
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        self.assertEqual(out["conflicts"], [])
        ta, tb = pa.read_text("utf8"), pb.read_text("utf8")
        self.assertIn("关联 [[02-阅读笔记/Beta-b|Beta]]", ta)
        self.assertIn("被引用（关联） [[02-阅读笔记/Alpha-a|Alpha]]", tb)
        self.assertNotIn("被引用（", ta)
        # Removing the link must also update the former target's generated zone.
        a = self.save(dict(a, links=[]))["history"][-1]
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        ta, tb = pa.read_text("utf8"), pb.read_text("utf8")
        self.assertNotIn("关联 [[", ta)
        self.assertNotIn("被引用（", tb)
        # Concepts participate in reverse references too.
        c = self.save(
            dict(kind="concept", id="c", title="理念", text="")
        )["history"][-1]
        a = self.save(dict(a, links=[{"id": "c", "type": "引用"}]))["history"][-1]
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        pc = r.note_file(c)
        self.assertIn("引用 [[03-概念词典/理念|理念]]", pa.read_text("utf8"))
        self.assertIn(
            "被引用（引用） [[02-阅读笔记/Alpha-a|Alpha]]",
            pc.read_text("utf8"),
        )

    def test_multiline_frontmatter_roundtrip_and_external_edit(self):
        (r.VAULT / "02-阅读笔记").mkdir(parents=True, exist_ok=True)
        path = r.VAULT / "02-阅读笔记" / "MyNote.md"
        raw = (
            '---\n'
            'tags:\n'
            '  - 哲学\n'
            'aliases: ["别名", 别的]\n'
            'date: 2026-12-21 # 自定义注释\n'
            'book: 主义主义\n'
            'layer: 第一遍阅读\n'
            '---\n'
            '\n'
            '正文第一行'
        )
        path.write_bytes(raw.encode("utf8"))
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        self.assertEqual(out["conflicts"], [])
        docs = self.latest_docs()
        note = next(v for v in docs.values() if v.get("kind") == "note")
        self.assertEqual(note["title"], "MyNote")
        self.assertEqual(note["layer"], "first")
        self.assertEqual(note["text"], "正文第一行")
        expected_fm = (
            'tags:\n  - 哲学\naliases: ["别名", 别的]\n'
            'date: 2026-12-21 # 自定义注释'
        )
        self.assertEqual(note["frontmatter"], expected_fm)
        disk = path.read_text("utf8")
        self.assertTrue(
            disk.startswith("---\nism-id: " + note["id"] + "\n" + expected_fm + "\n---\n")
        )
        self.assertNotIn("book:", disk)
        self.assertNotIn("layer:", disk)
        self.assertIn("# MyNote\n\n正文第一行\n\n<!-- ism-context -->", disk)
        # External edit of both the custom YAML and body is persisted, rev+1.
        edited = disk.replace("  - 哲学\n", "  - 哲学\npriority: high\n").replace(
            "正文第一行", "外部改正文"
        )
        path.write_bytes(edited.encode("utf8"))
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        self.assertEqual(out["conflicts"], [])
        note2 = self.latest_docs()[note["id"]]
        self.assertEqual(note2["rev"], note["rev"] + 1)
        self.assertEqual(note2["text"], "外部改正文")
        self.assertIn("priority: high\n", note2["frontmatter"])
        self.assertIn("date: 2026-12-21 # 自定义注释", note2["frontmatter"])
        self.assertEqual(path.read_text("utf8"), edited)
        # A later local edit rewrites the document but keeps user YAML intact.
        saved = self.save(dict(note2, text="本地更新"))["history"][-1]
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        disk2 = path.read_text("utf8")
        self.assertIn("priority: high\n", disk2)
        self.assertIn('aliases: ["别名", 别的]\n', disk2)
        self.assertIn("# MyNote\n\n本地更新\n\n<!-- ism-context -->", disk2)
        parsed = r.parse_document(disk2)
        self.assertEqual(parsed["id"], saved["id"])
        self.assertEqual(parsed["frontmatter"], saved["frontmatter"])
        self.assertEqual(parsed["text"], "本地更新")
        # Legacy single-line form still parses unchanged.
        legacy = r.parse_document(
            "---\nism-id: abc-1\n---\n# Old\n\nbody\n\n<!-- ism-context -->\n"
        )
        self.assertEqual(
            (legacy["id"], legacy["title"], legacy["text"], legacy["frontmatter"]),
            ("abc-1", "Old", "body", ""),
        )

    def test_tags_are_precise_and_index_is_deterministic(self):
        self.assertEqual(
            r.tags(
                {
                    "text": "#重点 x#伪 a #哲学/本体论 #AI） #AIR "
                    "#带-横线_下划线 #tag#bad"
                }
            ),
            {"重点", "哲学/本体论", "AI", "AIR", "带-横线_下划线", "tag"},
        )
        self.assertEqual(r.tags({"text": "foo#bar #多 空格"}), {"多"})
        note = self.save(
            dict(
                kind="note",
                id="tagged",
                layer="first",
                title="标签测试",
                text="正文 #重点 #哲学/本体论 x#伪 #带-横线_下划线 #AI） #AIR #tag#bad",
            )
        )["history"][-1]
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        with closing(sqlite3.connect(r.DB)) as db:
            indexes = sorted(
                p[0].replace("\\", "/")
                for p in db.execute("select path from generated")
                if p[0].startswith("04-标签索引")
            )
        expected = sorted(
            "04-标签索引/" + r.safe(t) + ".md"
            for t in ["重点", "哲学/本体论", "带-横线_下划线", "AI", "AIR", "tag"]
        )
        self.assertEqual(indexes, expected)
        for name in indexes:
            self.assertIn(
                "[[02-阅读笔记/标签测试-tagged|标签测试]]",
                (r.VAULT / name).read_text("utf8"),
            )

    def import_test_book(self, name, body):
        data = ("<h1>" + name + "</h1><p>" + body + "</p>").encode("utf8")
        return r.api(
            dict(
                op="import",
                name=name,
                files=[{"path": "a.html", "data": base64.b64encode(data).decode()}],
            )
        )["id"]

    def raw_file(self, name, text):
        path = r.VAULT / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(text.encode("utf8"))
        return path

    def test_new_markdown_frontmatter_routing(self):
        b1 = self.import_test_book("独特书", "one")
        self.import_test_book("重名书", "two")
        self.import_test_book("重名书", "three")
        self.save(
            dict(
                kind="layer",
                id="second",
                title="第二层",
                scope="ismism",
                visible=True,
                order=1,
            )
        )
        self.save(
            dict(
                kind="layer",
                id="b1more",
                title="补充层",
                scope=b1,
                visible=True,
                order=1,
            )
        )
        docs = self.latest_docs()
        b1_layer = sorted(
            (
                v
                for v in docs.values()
                if v.get("kind") == "layer" and v.get("scope") == b1
            ),
            key=lambda v: (
                v.get("order") or 0,
                v.get("created") or 0,
                str(v.get("id", "")),
            ),
        )[0]
        # Only book: first active/visible/unlocked layer in that book's scope.
        p = self.raw_file(
            "OnlyBook.md",
            "---\ntags: [路由]\nbook: 独特书\ncustom: keep\n---\n\n只按书路由",
        )
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        docs = self.latest_docs()
        note = next(v for v in docs.values() if v.get("title") == "OnlyBook")
        self.assertEqual(note["kind"], "note")
        self.assertEqual(note["layer"], b1_layer["id"])
        self.assertEqual(note["text"], "只按书路由")
        self.assertEqual(note["frontmatter"], "tags: [路由]\ncustom: keep")
        disk = p.read_text("utf8")
        self.assertNotIn("book:", disk)
        self.assertIn("tags: [路由]\ncustom: keep\n---\n# OnlyBook", disk)
        # Built-in volume name + explicit layer title.
        p2 = self.raw_file(
            "Explicit.md",
            "---\nbook: 共产党宣言（博古译本）\nlayer: 第二层\ncustom: keep\n---\n明确路由正文",
        )
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        docs = self.latest_docs()
        note2 = next(v for v in docs.values() if v.get("title") == "Explicit")
        self.assertEqual(note2["layer"], "second")
        self.assertEqual(note2["frontmatter"], "custom: keep")
        # Imported book slug + layer id, with quotes and an inline comment.
        p3 = self.raw_file(
            "Quoted.md",
            '---\nbook: "' + b1 + '" # 导入书\nlayer: \'b1more\'\n---\n按 id 路由',
        )
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        note3 = next(
            v for v in self.latest_docs().values() if v.get("title") == "Quoted"
        )
        self.assertEqual(note3["layer"], "b1more")
        self.assertEqual(note3["frontmatter"], "")
        # A global layer id works without book.
        self.raw_file("ById.md", "---\nlayer: b1more\n---\n全局 id")
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        note4 = next(
            v for v in self.latest_docs().values() if v.get("title") == "ById"
        )
        self.assertEqual(note4["layer"], "b1more")

    def test_new_markdown_routing_rejections_leave_bytes_untouched(self):
        b1 = self.import_test_book("独特书", "one")
        self.import_test_book("重名书", "two")
        self.import_test_book("重名书", "three")
        self.save(
            dict(
                kind="layer",
                id="second",
                title="第二层",
                scope="ismism",
                visible=True,
                order=1,
            )
        )
        locked = self.save(
            dict(
                kind="layer",
                id="locked-layer",
                title="锁定层",
                scope="ismism",
                visible=True,
                order=3,
            )
        )["history"][-1]
        self.save(dict(locked, locked=True))
        deleted = self.save(
            dict(
                kind="layer",
                id="deleted-layer",
                title="已删层",
                scope="ismism",
                visible=True,
                order=4,
            )
        )["history"][-1]
        self.save(dict(deleted, deleted=True))
        cases = [
            ("MissingBook.md", "book: 不存在的书\nlayer: 第二层", "不存在"),
            ("AmbiguousBook.md", "book: 重名书", "歧义"),
            ("AmbiguousLayer.md", "layer: 第一遍阅读", "歧义"),
            ("LockedLayer.md", "layer: 锁定层", "锁定"),
            ("DeletedLayer.md", "layer: 已删层", "已删除"),
            ("WrongScope.md", "book: 独特书\nlayer: 第二层", "不存在"),
            ("EmptyRoute.md", "book:\nlayer: 第二层", "不存在"),
        ]
        before_titles = {
            v.get("title")
            for v in self.latest_docs().values()
            if v.get("kind") == "note"
        }
        for filename, yaml, expected_issue in cases:
            raw = ("---\r\n" + yaml + "\r\n---\r\n\r\n不可改写正文 " + filename).encode(
                "utf8"
            )
            path = r.VAULT / filename
            path.write_bytes(raw)
            out = r.api(dict(op="sync"))
            self.assertTrue(
                any(expected_issue in issue for issue in out["issues"]),
                (filename, out["issues"]),
            )
            self.assertEqual(path.read_bytes(), raw, filename)
            self.assertNotIn(
                filename.removesuffix(".md"),
                {
                    v.get("title")
                    for v in self.latest_docs().values()
                    if v.get("kind") == "note"
                },
            )
            path.unlink()
        self.assertEqual(
            {
                v.get("title")
                for v in self.latest_docs().values()
                if v.get("kind") == "note"
            },
            before_titles,
        )
        # Explicit layer on a locked target by id also must not fall back.
        raw = b"---\nlayer: locked-layer\n---\n\n\xe4\xbf\x9d\xe7\x95\x99"
        path = r.VAULT / "LockedById.md"
        path.write_bytes(raw)
        out = r.api(dict(op="sync"))
        self.assertTrue(any("锁定" in x for x in out["issues"]))
        self.assertEqual(path.read_bytes(), raw)
        self.assertNotIn(
            "LockedById",
            {v.get("title") for v in self.latest_docs().values()},
        )
        path.unlink()

    def test_auto_writable_layer_scope_and_global_fallback(self):
        b1 = self.import_test_book("独特书", "one")
        self.save(
            dict(
                kind="layer",
                id="second",
                title="第二层",
                scope="ismism",
                visible=True,
                order=1,
            )
        )
        docs = self.latest_docs()
        # Explicit scope "ismism" must be equivalent to a missing scope.
        self.save(dict(docs["first"], locked=True))
        self.raw_file("Auto1.md", "自动一")
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        note1 = next(
            v for v in self.latest_docs().values() if v.get("title") == "Auto1"
        )
        self.assertEqual(note1["layer"], "second")
        # All ismism layers locked -> first active visible unlocked layer elsewhere.
        docs = self.latest_docs()
        self.save(dict(docs["second"], locked=True))
        b1_layer = next(
            v
            for v in docs.values()
            if v.get("kind") == "layer" and v.get("scope") == b1
        )
        self.raw_file("Auto2.md", "自动二")
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        note2 = next(
            v for v in self.latest_docs().values() if v.get("title") == "Auto2"
        )
        self.assertEqual(note2["layer"], b1_layer["id"])
        # All layers locked -> issue, original bytes untouched.
        docs = self.latest_docs()
        self.save(dict(docs[b1_layer["id"]], locked=True))
        raw = b"---\r\ntags: [x]\r\n---\r\n\r\n\xe5\x85\xa8\xe9\x94\x81"
        path = r.VAULT / "Auto3.md"
        path.write_bytes(raw)
        out = r.api(dict(op="sync"))
        self.assertTrue(any("没有可写图层" in x for x in out["issues"]))
        self.assertEqual(path.read_bytes(), raw)
        self.assertNotIn(
            "Auto3", {v.get("title") for v in self.latest_docs().values()}
        )

    def test_concept_directory_keeps_yaml_without_layer(self):
        path = self.raw_file(
            "03-概念词典/新概念.md",
            "---\naliases:\n  - 别名\n# 用户注释\nbook: 不存在的书\nlayer: 锁定层\n---\n\n概念正文",
        )
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        concept = next(
            v for v in self.latest_docs().values() if v.get("kind") == "concept"
        )
        self.assertEqual(concept["title"], "新概念")
        self.assertNotIn("layer", concept)
        self.assertEqual(concept["text"], "概念正文")
        self.assertEqual(
            concept["frontmatter"], "aliases:\n  - 别名\n# 用户注释"
        )
        disk = path.read_text("utf8")
        self.assertNotIn("book:", disk)
        self.assertNotIn("layer:", disk)
        self.assertIn("aliases:\n  - 别名\n# 用户注释\n---\n# 新概念", disk)

    def test_context_format_upgrade_auto_refreshes_backlinks(self):
        a = self.save(
            dict(kind="note", id="a", layer="first", title="Alpha", text="aaa")
        )["history"][-1]
        b = self.save(
            dict(kind="note", id="b", layer="first", title="Beta", text="bbb")
        )["history"][-1]
        self.assertFalse(r.api(dict(op="sync"))["issues"])
        pa, pb = r.note_file(a), r.note_file(b)
        # Simulate a database created by the previous generator: no per-file
        # generated-context hashes exist yet.
        with closing(sqlite3.connect(r.DB)) as db:
            db.execute("delete from sync_context")
            db.commit()
        old_b = pb.read_text("utf8")
        self.assertNotIn("被引用（", old_b)
        self.save(dict(a, links=[{"id": "b", "type": "关联"}]))
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        self.assertEqual(out["conflicts"], [])
        ta, tb = pa.read_text("utf8"), pb.read_text("utf8")
        self.assertIn("关联 [[02-阅读笔记/Beta-b|Beta]]", ta)
        self.assertIn("被引用（关联） [[02-阅读笔记/Alpha-a|Alpha]]", tb)
        with closing(sqlite3.connect(r.DB)) as db:
            rows = dict(db.execute("select id,hash from sync_context"))
            self.assertEqual(set(rows), {"a", "b"})
            self.assertEqual(
                rows["b"], r.digest(r._context_tail(tb))
            )

    def test_legacy_context_hash_fallback_allows_external_body_edit(self):
        a = self.save(
            dict(kind="note", id="a", layer="first", title="Alpha", text="aaa")
        )["history"][-1]
        b = self.save(
            dict(kind="note", id="b", layer="first", title="Beta", text="bbb")
        )["history"][-1]
        self.assertFalse(r.api(dict(op="sync"))["issues"])
        pa, pb = r.note_file(a), r.note_file(b)
        with closing(sqlite3.connect(r.DB)) as db:
            db.execute("delete from sync_context")
            db.commit()
        # Old generator produced forward-only context; user externally edited
        # only the body before the first sync after upgrading.
        edited_b = pb.read_text("utf8").replace("\nbbb\n", "\n外部改bbb\n")
        self.assertNotIn("被引用（", edited_b)
        pb.write_bytes(edited_b.encode("utf8"))
        self.save(dict(a, links=[{"id": "b", "type": "补充"}]))
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        self.assertEqual(out["conflicts"], [])
        tb = pb.read_text("utf8")
        self.assertIn("# Beta\n\n外部改bbb\n\n<!-- ism-context -->", tb)
        self.assertIn("被引用（补充） [[02-阅读笔记/Alpha-a|Alpha]]", tb)
        self.assertIn(
            "补充 [[02-阅读笔记/Beta-b|Beta]]", pa.read_text("utf8")
        )
        self.assertEqual(self.latest_docs()["b"]["text"], "外部改bbb")

    def test_real_user_context_edits_are_preserved_and_reported(self):
        a = self.save(
            dict(kind="note", id="a", layer="first", title="Alpha", text="aaa")
        )["history"][-1]
        b = self.save(
            dict(kind="note", id="b", layer="first", title="Beta", text="bbb")
        )["history"][-1]
        self.assertFalse(r.api(dict(op="sync"))["issues"])
        pa, pb = r.note_file(a), r.note_file(b)
        self.save(dict(a, links=[{"id": "b", "type": "关联"}]))
        out = r.api(dict(op="sync"))
        self.assertEqual(out["issues"], [])
        original_b = pb.read_text("utf8")
        self.assertIn("被引用（关联） [[02-阅读笔记/Alpha-a|Alpha]]", original_b)
        before = self.latest_docs()["b"]
        # 1) A real free-form edit in the generated reference area.
        user_edit = original_b.replace(
            "<!-- ism-context -->\n", "<!-- ism-context -->\n用户补充的引用说明\n"
        )
        pb.write_bytes(user_edit.encode("utf8"))
        out = r.api(dict(op="sync"))
        self.assertTrue(any("引用区已修改" in x for x in out["issues"]))
        self.assertEqual(pb.read_text("utf8"), user_edit)
        self.assertEqual(self.latest_docs()["b"], before)
        # 2) Restore the generated file, then delete only a backlink line.
        # Even a change that looks like "forward-only" must be detected via
        # the stored previous generated context hash.
        pb.write_bytes(original_b.encode("utf8"))
        edited_lines = [
            line
            for line in original_b.splitlines(keepends=True)
            if "被引用（关联）" not in line
        ]
        only_deleted = "".join(edited_lines)
        pb.write_bytes(only_deleted.encode("utf8"))
        out = r.api(dict(op="sync"))
        self.assertTrue(any("引用区已修改" in x for x in out["issues"]))
        self.assertEqual(pb.read_text("utf8"), only_deleted)
        self.assertEqual(self.latest_docs()["b"], before)

    def test_portable_v2_export_and_import_roundtrip(self):
        self.save(
            dict(
                kind="note",
                id="p1",
                layer="first",
                title="迁移测试笔记",
                text="第一版正文 #标签",
            )
        )
        r.api(dict(op="state_set", patch={"favorites": ["ch-1"], "progress": {"ch-1": 80}}, mode="replace"))
        r.api(dict(op="sync"))
        exported = r.api(dict(op="portable"))
        self.assertEqual(exported["manifest"]["format"], "study-portable-2")
        self.assertEqual(exported["manifest"]["source"], "web")
        self.assertEqual(exported["manifest"]["schema"], 2)
        zpath = Path(exported["path"])
        self.assertTrue(zpath.is_file())
        with zipfile.ZipFile(zpath) as z:
            names = z.namelist()
            self.assertEqual(len(names), len(set(names)), "no duplicate zip entries")
            self.assertIn("manifest.json", names)
            self.assertIn("data/ismism.db", names)
            self.assertIn("app/styles/tokens.css", names)
            self.assertIn("app/styles/components.css", names)

        # Mutate DB and vault, then import back from backup directory
        self.save(dict(kind="note", id="p2", layer="first", title="临时笔记", text="会被覆盖"))
        imported = r.api(dict(op="import_portable", name=exported["name"]))
        self.assertTrue(imported["ok"])
        self.assertTrue(imported["restored"])
        self.assertEqual(imported["source"], "web")
        self.assertTrue(imported["schedule"]["restored"])
        self.assertEqual(imported["state"]["favorites"], ["ch-1"])
        self.assertEqual(imported["state"]["progress"]["ch-1"], 80)
        docs = self.latest_docs()
        self.assertIn("p1", docs)
        self.assertNotIn("p2", docs)
        # Pre-import DB backup and vault archive exist
        bdir = r.config()
        self.assertTrue(any(p.name.startswith("before-import-") and p.suffix == ".db" for p in bdir.iterdir()))
        self.assertTrue(any(p.name.startswith("vault-before-import-") and p.is_dir() for p in bdir.iterdir()))

    def test_cross_end_desktop_portable_import_and_security(self):
        # Simulate a Desktop study-portable-2 ZIP with StudyReader.exe + profile/data/ismism.db + profile/vault
        self.save(dict(kind="note", id="d1", layer="first", title="来自桌面端", text="跨端内容"))
        r.api(dict(op="state_set", patch={"last_read": {"global": "ch-d", "byBook": {"b": "ch-d"}}}, mode="replace"))
        snap = r.config() / r.backup("desk-snap")
        desk_zip = r.config() / "desktop-portable.zip"
        manifest = {
            "format": "study-portable-2",
            "source": "desktop",
            "schema": 2,
            "createdAt": 1766315000000,
            "dbPath": "profile/data/ismism.db",
            "vaultPath": "profile/vault",
        }
        with zipfile.ZipFile(desk_zip, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("manifest.json", json.dumps(manifest))
            z.writestr("StudyReader.exe", b"MZ-FAKE-EXE-IGNORED")
            z.write(snap, "profile/data/ismism.db")
            z.writestr("profile/vault/02-阅读笔记/桌面笔记.md", "# 桌面笔记\n正文")

        # Overwrite local DB before importing desktop package
        self.save(dict(kind="note", id="local-only", layer="first", title="本地", text="本地"))
        res = r.import_portable_zip(desk_zip)
        self.assertEqual(res["source"], "desktop")
        self.assertIn("d1", self.latest_docs())
        self.assertNotIn("local-only", self.latest_docs())
        self.assertEqual(res["state"]["last_read"]["global"], "ch-d")
        self.assertTrue((r.VAULT / "02-阅读笔记" / "桌面笔记.md").is_file())
        self.assertFalse((r.VAULT / "StudyReader.exe").exists())

        # Path traversal & symlink rejection
        evil_zip = r.config() / "evil.zip"
        with zipfile.ZipFile(evil_zip, "w") as z:
            z.writestr("manifest.json", json.dumps({
                "format": "study-portable-2", "source": "web", "schema": 2,
                "createdAt": 1, "dbPath": "../escape.db", "vaultPath": "vault"
            }))
        with self.assertRaises(ValueError):
            r.import_portable_zip(evil_zip)

        sym_zip = r.config() / "symlink.zip"
        with zipfile.ZipFile(sym_zip, "w") as z:
            z.writestr("manifest.json", json.dumps({
                "format": "study-portable-2", "source": "web", "schema": 2,
                "createdAt": 1, "dbPath": "data/ismism.db", "vaultPath": "vault"
            }))
            z.write(snap, "data/ismism.db")
            zi = zipfile.ZipInfo("vault/link.md")
            zi.external_attr = (0o120777 << 16)
            z.writestr(zi, "/etc/passwd")
        with self.assertRaises(ValueError):
            r.import_portable_zip(sym_zip)

    def test_schedule_config_and_restored_pause_guard(self):
        st = r.api(dict(op="schedule", enabled=True, backup=False, interval=45))
        self.assertEqual(st["schedule"]["enabled"], True)
        self.assertEqual(st["schedule"]["backup"], False)
        self.assertEqual(st["schedule"]["interval"], 45)
        # Restore backup -> pauses auto sync
        bname = r.backup("for-restore")
        r.api(dict(op="restore", name=bname))
        status = r.api(dict(op="status"))
        self.assertTrue(status["schedule"]["restored"])
        auto = r.api(dict(op="sync", automatic=True))
        self.assertTrue(auto.get("paused"))
        # Manual sync clears restored pause
        manual = r.api(dict(op="sync", automatic=False))
        self.assertFalse(manual["schedule"]["restored"])

    def test_shared_styles_and_decoupled_html_shell(self):
        for css in r.STYLES:
            self.assertTrue(css.is_file(), f"missing shared stylesheet {css}")
        merged = b"\n".join(p.read_bytes() for p in r.STYLES).decode("utf8")
        self.assertIn("@layer tokens, base, layout, components;", merged)
        self.assertIn('body[data-skin="workspace"]', merged)
        self.assertIn('body[data-look="7"]', merged)
        self.assertIn(".activityRail", merged)
        self.assertIn("overscroll-behavior: contain", merged)


if __name__ == "__main__":
    unittest.main()
