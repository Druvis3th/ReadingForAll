import os, tempfile, unittest, subprocess, sys, json, shutil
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

    def test_delete_sync_and_stale_writes(self):
        key = r.api({"op": "import", "files": [{"path": "test.txt", "data": "YWJj"}]})["id"]
        book = self.catalog()[0]
        cid = book["chapters"][0]["id"]
        with closing(sqlite3.connect(r.DB)) as db, db:
            layer = next(d["id"] for d in r.latest(db).values() if d.get("scope") == key)
            note = r.add(db, dict(kind="note", title="mark", layer=layer, chapter=cid,
                                  book="test", chapterTitle="chapter", text="test"))
            keep = r.add(db, dict(kind="concept", title="keep", text="keep"))
            peer = r.add(db, dict(kind="note", title="other", layer="first", text="peer",
                                  links=[{"id": note["id"]}, {"id": keep["id"]}]))
        before = r.api(dict(op="sync"))
        self.assertFalse(before["issues"])
        external = next(r.VAULT.rglob("mark*.md"))
        content = external.read_bytes()
        req = dict(op="delete_book", id=key, previous=book["stamp"])
        with closing(sqlite3.connect(r.DB)) as db, db:
            r.add(db, dict(r.latest(db)["first"], locked=True))
        with self.assertRaisesRegex(ValueError, "解锁"):
            r.api(req)
        self.assertEqual(self.catalog(), [book])
        with closing(sqlite3.connect(r.DB)) as db, db:
            r.add(db, dict(r.latest(db)["first"], locked=False))
        snapshot = r.api(req)["backup"]
        r.api(dict(op="state_set", patch={"favorites": ["keep"]}))
        for op in ("state_set", "save", "sync"):
            with self.assertRaisesRegex(ValueError, "刷新"):
                r.api(dict(op=op, epoch=before["epoch"], patch={"favorites": [cid]}, items=[]))
        self.assertEqual(r.api(dict(op="load"))["state"]["favorites"], ["keep"])
        for _ in range(2):
            result = r.api(dict(op="sync"))
            self.assertFalse(result["issues"] or result["conflicts"], result)
            self.assertEqual(external.read_bytes(), content)
        with closing(sqlite3.connect(r.DB)) as db:
            doc = r.latest(db)[peer["id"]]
            self.assertEqual(doc["links"], [{"id": keep["id"]}])
            self.assertEqual(doc["rev"], peer["rev"] + 1)
            self.assertEqual(doc["text"], "peer")
            self.assertNotIn(note["id"], r.latest(db))
        rogue = external.with_name("unknown.md")
        rogue.write_bytes(content.replace(note["id"].encode(), b"unknown"))
        self.assertTrue(r.api(dict(op="sync"))["issues"])
        r.api(dict(op="restore", name=snapshot))
        with closing(sqlite3.connect(r.DB)) as db:
            self.assertEqual(r.latest(db)[peer["id"]]["links"], peer["links"])

    def test_delete_imported_book(self):
        source = dict(op="import", files=[{"path": "sample.epub", "data": base64.b64encode(epub()).decode()}])
        key = r.api(source)["id"]
        book = self.catalog()[0]
        cid = book["chapters"][0]["id"]
        layer = r.api(dict(op="load"))["history"][-1]["id"]
        with closing(sqlite3.connect(r.DB)) as db, db:
            note = r.add(db, dict(kind="note", layer=layer, chapter=cid, title="mark"))
            db.execute("insert into epub_images values(?,?,?)", (key, "hash", "image"))
        r.api(dict(op="state_set", patch=dict(progress={cid: 12, "keep": 1},
            favorites=[cid, "keep"], reading_log={"today": {cid: 5, "keep": 2}},
            last_read={"global": cid, "byBook": {key: cid}}, layer_orders={key: [layer]})))
        req = dict(op="delete_book", id=key, previous=book["stamp"])
        for bad in [dict(req, id="ismism"), dict(req, previous="old")]:
            with self.assertRaises(ValueError):
                r.api(bad)
        with patch.object(r, "backup", side_effect=OSError("模拟磁盘已满")):
            with self.assertRaises(OSError) as ctx:
                r.api(req)
        msg = str(ctx.exception)
        self.assertIn("删除未执行", msg)
        self.assertIn("原书库未受影响", msg)
        self.assertIn("回滚整个书库", msg)
        self.assertIn(str(r.config()), msg)
        self.assertEqual(self.catalog(), [book])
        r.api(dict(op="archive", id=key, archive=True))
        snap = r.api(req)["backup"]
        self.assertFalse(self.catalog())
        with closing(sqlite3.connect(r.DB)) as db:
            self.assertFalse({layer, note["id"]}.intersection(r.latest(db)))
            self.assertIsNone(db.execute("select * from epub_images").fetchone())
            state = r.read_state(db)
            self.assertEqual(state["progress"], {"keep": 1})
            self.assertEqual(state["favorites"], ["keep"])
            self.assertEqual(state["reading_log"], {"today": {"keep": 2}})
            self.assertEqual(state["last_read"], {"global": "", "byBook": {}})
            self.assertFalse(state["layer_orders"])
        r.api(source)
        r.api(dict(op="restore", name=snap))
        self.assertEqual(self.catalog()[0]["slug"], key)
        self.assertIn(note["id"], {x["id"] for x in r.api(dict(op="load"))["history"]})


    def stage_pdf(self, padding=0):
        import hashlib
        from pdf_store import CHUNK

        payload = b"%PDF-1.7\n" + b" " * padding + b"%%EOF\n"
        token = r.api(dict(op="pdf_begin"))["token"]
        for offset in range(0, len(payload), CHUNK):
            r.api(dict(op="pdf_append", token=token, seq=offset//CHUNK,
                       data=base64.b64encode(payload[offset:offset+CHUNK]).decode()))
        info = dict(version=1, textVersion=2, size=len(payload), readable=1, toc=[],
                    digest=hashlib.sha256(payload).hexdigest(),
                    pages=[dict(title="第 i 页", label="i", width=480, height=640, text=True, rotation=0)])
        return dict(op="pdf_import", token=token, pdf=info, texts=["临时样本 <script>"],
                    meta=dict(name="页索引测试"), cover="data:image/jpeg;base64,/9j/")

    def test_pdf_notes_link_directly_to_the_saved_marks(self):
        key = r.api(self.stage_pdf())["id"]
        cid = self.catalog()[0]["chapters"][0]["id"]
        with closing(sqlite3.connect(r.DB)) as db, db:
            layer = next(d["id"] for d in r.latest(db).values() if d.get("scope") == key)
            note = r.add(db, dict(kind="note", title="区域批注", layer=layer, chapter=cid,
                                  book="页索引测试", chapterTitle="第 i 页", text="测试",
                                  pdfRect=[.1, .2, .3, .4]))
        self.assertFalse(r.api(dict(op="sync"))["issues"])
        body = next(r.VAULT.rglob("区域批注*.md")).read_text(encoding="utf-8")
        self.assertIn(f"/#{cid}?mark={note['id']}", body)
        self.assertFalse(r.api(dict(op="sync"))["conflicts"])

    def test_pdf_staging_and_rollback(self):
        initial = r.api(dict(op="load"))["history"]
        req = self.stage_pdf()
        r.api(dict(op="pdf_cancel", token=req["token"]))
        with self.assertRaisesRegex(ValueError, "已失效"):
            r.api(req)
        token = r.api(dict(op="pdf_begin"))["token"]
        with self.assertRaisesRegex(ValueError, "分块"):
            r.api(dict(op="pdf_append", token=token, seq=2, data="eA=="))
        for change in [dict(digest="0"*64), dict(size=0), dict(pages=[]),
                       dict(toc=[dict(index=1000, depth=0, title="错误书签")])]:
            req = self.stage_pdf()
            req["pdf"].update(change)
            with self.assertRaises(ValueError):
                r.api(req)
        req = self.stage_pdf()
        req["pdf"]["pages"][0]["rotation"] = 45
        with self.assertRaisesRegex(ValueError, "方向"):
            r.api(req)
        req = self.stage_pdf()
        with patch.object(r, "backup", side_effect=OSError("模拟备份失败")):
            with self.assertRaises(OSError):
                r.api(req)
        self.assertFalse(self.catalog())
        self.assertEqual(r.api(dict(op="load"))["history"], initial)
        with closing(sqlite3.connect(r.DB)) as db:
            self.assertIsNone(db.execute("select 1 from sqlite_master where name='pdf_chunks'").fetchone())

    def test_pdf_verify_restore_and_delete(self):
        req = self.stage_pdf(1048576)
        key = r.api(req)["id"]
        book = self.catalog()[0]
        cid = book["chapters"][0]["id"]
        self.assertIn("&lt;script&gt;", r.api(dict(op="chapters", ids=[cid]))[cid])
        self.assertTrue(next(r.config().glob("before-pdf-*.db")).is_file())
        with self.assertRaisesRegex(ValueError, "已导入"):
            r.api(self.stage_pdf(1048576))
        with self.assertRaisesRegex(ValueError, "替换"):
            r.api(dict(op="upgrade", id=key))
        pos = dict(op="pdf_position", id=key, chapter=cid, fraction=.34, view=dict(flow=True))
        for value in [True, 1.2, -.1, None]:
            with self.assertRaisesRegex(ValueError, "页内位置"):
                r.api(dict(pos, fraction=value))
        with self.assertRaisesRegex(ValueError, "已不存在"):
            r.api(dict(pos, chapter=key+"_missing"))
        for value in [[], {"turn": 45}, {"left": 2}, {"scale": 0}, {"mode": "other"}, {"flow": 1}]:
            with self.assertRaisesRegex(ValueError, "视图参数"):
                r.api(dict(pos, view=value))
        r.api(pos)
        expected = dict(chapter=cid, fraction=.34, view=dict(flow=True))
        self.assertEqual(r.api(dict(op="pdf_resume", id=key)), expected)
        for i, sql in enumerate(["delete from pdf_chunks where seq=0",
                                 "update pdf_chunks set data=zeroblob(length(data)) where seq=0",
                                 "update chapters set ord=7",
                                 "update chapters set plain='changed'",
                                 "update pdf_positions set chapter='missing'",
                                 "update pdf_positions set view='[]'",
                                 "update pdf_positions set fraction=-1",
                                 "drop table pdf_chunks"]):
            name = r.backup("broken-"+str(i))
            with closing(sqlite3.connect(r.config()/name)) as db, db:
                db.execute(sql)
            with self.assertRaisesRegex(ValueError, "PDF"):
                r.api(dict(op="restore", name=name))
            archive = r.config()/("bad-"+str(i)+".zip")
            with zipfile.ZipFile(archive, "w") as z:
                z.write(r.config()/name, "data/ismism.db")
            with self.assertRaisesRegex(ValueError, "PDF"):
                r.import_portable_zip(archive)
            self.assertEqual(self.catalog(), [book])
            r.verify(r.DB)
        epoch = r.EPOCH
        removed = r.api(dict(op="delete_book", id=key, previous=book["stamp"]))
        self.assertFalse(r.api(dict(op="pdf_resume", id=key)))
        with self.assertRaisesRegex(ValueError, "书库已变更"):
            r.api(dict(pos, epoch=epoch))
        with self.assertRaisesRegex(ValueError, "已不存在"):
            r.api(pos)
        self.assertNotEqual(r.api(self.stage_pdf(1048576))["id"], key)
        r.api(dict(op="restore", name=removed["backup"]))
        self.assertEqual(self.catalog(), [book])
        self.assertEqual(r.api(dict(op="pdf_resume", id=key)), expected)

    def test_search_preserves_offsets_and_filtered_volume_numbers(self):
        with closing(sqlite3.connect(r.DB)) as db, db:
            for key in ("a", "hidden", "c"):
                db.execute("insert into books(id,meta) values(?,?)",
                           (key, r.dump({"archived":key=="hidden"})))
            text = "序🙂标+记" + "中文"*40
            db.executemany("insert into chapters(id,book,ord,plain) values(?,?,?,?)", [
                ("a2","a",1,"标+记 市集 标+记"), ("hidden1","hidden",0,"标+记"),
                ("c1","c",0,"标+记"), ("c2","c",1,"全文匹配应忽略大小写。MIXED-case 结尾"),
                ("a1","a",0,text)])
        request = dict(op="search", q="标+记")
        out = r.api(dict(request, books=["a", "hidden", "c"]))
        self.assertEqual(out["total"], 4)
        self.assertEqual(out["counts"], {5:3, 7:1})
        self.assertEqual(out["hits"][0], dict(id="a1", n=0, snippet=text[:57]))
        second = r.api(dict(request, offset=2, bookId="a"))
        self.assertEqual(second["total"], 3)
        self.assertEqual(second["hits"], [dict(id="a2", n=1, snippet="标+记 市集 标+记")])
        mixed = r.api(dict(op="search", q="mixed-CASE", volume="7", ids=["c2"]))
        self.assertEqual(mixed["total"], 1)
        self.assertEqual(mixed["hits"][0]["id"], "c2")

    def test_catalog_and_search_equivalence_edge_cases(self):
        with closing(sqlite3.connect(r.DB)) as db, db:
            for key, meta in [
                ("b1", {"name": "一"}),
                ("b_arch", {"name": "归档", "archived": True}),
                ("b2", {"name": "二"}),
                ("b3", {"name": "空书"}),
            ]:
                db.execute("insert into books(id,meta) values(?,?)", (key, r.dump(meta)))
            prefix = "😀" * 35
            suffix = "🌊" * 60
            db.executemany(
                "insert into chapters(id,book,ord,title,plain) values(?,?,?,?,?)",
                [
                    ("b1_2", "b1", 1, "第二章", "aaa 实践 道 Sample+7.[X]"),
                    ("b1_1", "b1", 0, "第一章", f"{prefix}实践{suffix}"),
                    ("arch_1", "b_arch", 0, "隐", "实践 道 aaa Sample+7.[x]"),
                    ("b2_1", "b2", 0, "甲", "道与实践 ſimple Kelvin sample+7.[x]"),
                ],
            )
            queries = []
            db.set_trace_callback(queries.append)
            books = r.imports.catalog(db)
            db.set_trace_callback(None)
            self.assertEqual([b["slug"] for b in books], ["b1", "b_arch", "b2", "b3"])
            self.assertEqual([c["id"] for c in books[0]["chapters"]], ["b1_1", "b1_2"])
            self.assertEqual(books[3]["chapters"], [])
            chapter_selects = [q for q in queries if "from chapters" in q.lower()]
            self.assertEqual(len(chapter_selects), 1, chapter_selects)

            queries.clear()
            db.set_trace_callback(queries.append)
            short = r.library.query(r.ROOT, {"q": "实践", "books": ["b1", "b_arch", "b2"]}, db)
            db.set_trace_callback(None)
            self.assertEqual(short["total"], 3)
            self.assertEqual(short["counts"], {5: 2, 7: 1})
            self.assertEqual([h["id"] for h in short["hits"]], ["b1_1", "b1_2", "b2_1"])
            self.assertEqual(short["hits"][0]["snippet"], "😀" * 32 + "实践" + "🌊" * 52)
            search_selects = [q for q in queries if "from chapters" in q.lower()]
            self.assertEqual(len(search_selects), 1, search_selects)

            one_char = r.library.query(r.ROOT, {"q": "道", "books": ["b1", "b2"]}, db)
            self.assertEqual(one_char["total"], 2)
            self.assertEqual(one_char["counts"], {5: 1, 7: 1})

            overlap = r.library.query(r.ROOT, {"q": "aa", "bookId": "b1"}, db)
            self.assertEqual(overlap["total"], 1)
            self.assertEqual(overlap["hits"][0]["n"], 0)

            meta_hit = r.library.query(r.ROOT, {"q": "sample+7.[x]", "books": ["b1", "b2"]}, db)
            self.assertEqual(meta_hit["total"], 2)
            self.assertEqual([h["id"] for h in meta_hit["hits"]], ["b1_2", "b2_1"])

            # Unicode case-folding aliases (long s U+017F, Kelvin sign U+212A, dotted I U+0130, dotless i U+0131).
            self.assertEqual(r.library.query(r.ROOT, {"q": "simple", "bookId": "b2"}, db)["total"], 1)
            self.assertEqual(r.library.query(r.ROOT, {"q": "kelvin", "bookId": "b2"}, db)["total"], 1)
            db.execute("insert into chapters(id,book,ord,title,plain) values(?,?,?,?,?)",
                       ("b2_2", "b2", 1, "乙", "İstanbul sample+7 tail"))
            dotted = r.library.query(r.ROOT, {"q": "sample+7", "bookId": "b2", "ids": ["b2_2"]}, db)
            self.assertEqual(dotted["total"], 1)
            self.assertEqual(dotted["hits"][0]["snippet"], "İstanbul sample+7 tail")
            db.execute("insert into chapters(id,book,ord,title,plain) values(?,?,?,?,?)",
                       ("b2_3", "b2", 2, "丙", "kıtap ıstanbul"))
            self.assertEqual(r.library.query(r.ROOT, {"q": "kitap", "bookId": "b2", "ids": ["b2_3"]}, db)["total"], 1)
            self.assertEqual(r.library.query(r.ROOT, {"q": "istanbul", "bookId": "b2", "ids": ["b2_3"]}, db)["total"], 1)

            # Fallback when SQLite lacks json_extract.
            class NoJsonDb:
                def execute(self, sql, params=()):
                    if "json_extract" in sql:
                        raise sqlite3.OperationalError("no such function: json_extract")
                    return db.execute(sql, params)
            fallback = r.library.query(r.ROOT, {"q": "实践", "books": ["b1", "b_arch", "b2"]}, NoJsonDb())
            self.assertEqual(fallback, short)

    def test_backup_root_can_contain_vault_without_omitting_notes(self):
        (r.VAULT / "private.md").write_text("note")
        r.api(dict(op="path",path=str(r.DATA)))
        with zipfile.ZipFile(r.api(dict(op="portable"))["path"]) as package:
            self.assertEqual(package.read("vault/private.md"), b"note")

    def test_backup_failures_keep_existing_files_and_path(self):
        original = r.config()
        name = r.backup("working")
        before = (original / name).read_bytes()
        with patch.object(r, "verify", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                r.backup("working")
            new_folder = r.DATA / "proposed"
            with self.assertRaises(OSError):
                r.api(dict(op="path", path=str(new_folder)))
        self.assertEqual(r.config(), original)
        self.assertEqual((original / name).read_bytes(), before)
        self.assertFalse(list(r.DATA.rglob("*.tmp")))
        with self.assertRaisesRegex(ValueError, "知识库"):
            r.api(dict(op="path", path=str(r.VAULT / "backups")))

    def test_interrupted_package_is_not_listed(self):
        before = r.api(dict(op="list"))
        with patch.object(zipfile.ZipFile, "write", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                r.api(dict(op="portable"))
        after = r.api(dict(op="list"))
        self.assertEqual(after["portables"], before["portables"])
        self.assertEqual(after["files"], before["files"])
        self.assertFalse(list(r.config().glob("*.part")))

    def test_failed_import_keeps_database_and_vault_together(self):
        name = r.backup("incoming")
        zpath = r.DATA / "import.zip"
        with zipfile.ZipFile(zpath, "w") as z:
            z.write(r.config() / name, "data/ismism.db")
            z.writestr("vault/new.md", "replacement")
        r.api(dict(op="state_set", patch={"favorites":["keep"]}))
        (r.VAULT / "keep.md").write_text("original")
        before = r.EPOCH
        with patch.object(r, "write_schedule", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                r.import_portable_zip(zpath)
        self.assertEqual(r.EPOCH, before)
        self.assertEqual(r.api(dict(op="load"))["state"]["favorites"], ["keep"])
        self.assertEqual((r.VAULT / "keep.md").read_text(), "original")
        self.assertFalse((r.VAULT / "new.md").exists())

        # Simulate failure after both renames, before the SQLite commit.
        copy = r._copy_database
        def fail_install(src, target):
            if target == r.DB:
                raise sqlite3.OperationalError("database or disk is full")
            return copy(src, target)
        with patch.object(r, "_copy_database", side_effect=fail_install):
            with self.assertRaisesRegex(sqlite3.OperationalError, "disk is full"):
                r.import_portable_zip(zpath)
        self.assertEqual(r.EPOCH, before)
        self.assertEqual(r.api(dict(op="load"))["state"]["favorites"], ["keep"])
        self.assertEqual((r.VAULT / "keep.md").read_text(), "original")
        self.assertFalse((r.VAULT / "new.md").exists())
        self.assertFalse((r.DATA / "vault-restore.pending").exists())
        self.assertFalse(r.read_schedule()["restored"])
        r.import_portable_zip(zpath)
        self.assertNotEqual(r.EPOCH, before)
        self.assertEqual(r.api(dict(op="load"))["state"]["favorites"], [])
        self.assertEqual((r.VAULT / "new.md").read_text(), "replacement")

    def test_restart_resolves_both_sides_of_vault_commit(self):
        for committed in (False, True):
            token = r.uid()
            (r.VAULT / "note.md").write_text("original")
            pending = r.DATA / "vault-restore.pending"
            pending.write_text(token)
            r.VAULT.rename(r.VAULT.with_name("vault-previous-" + token))
            r.VAULT.mkdir()
            (r.VAULT / "note.md").write_text("replacement")
            if committed:
                with closing(sqlite3.connect(r.DB)) as db, db:
                    db.execute("create table vault_restore(token text not null)")
                    db.execute("insert into vault_restore values(?)", (token,))
            r.init()
            self.assertEqual((r.VAULT / "note.md").read_text(), "replacement" if committed else "original")
            self.assertFalse(pending.exists())

    def test_unavailable_backup_path_degrades_list_and_protects_writes(self):
        r.api(dict(op="state_set", patch={"favorites": ["keep"]}))
        (r.VAULT / "keep.md").write_text("original")
        blocker = r.DATA / "not-a-dir"
        blocker.write_text("file blocking backup directory")
        (r.DATA / "backup-path.txt").write_text(str(blocker))

        listing = r.api(dict(op="list"))
        self.assertEqual(listing["path"], str(blocker))
        self.assertEqual(listing["vault"], str(r.VAULT))
        self.assertEqual(listing["files"], [])
        self.assertEqual(listing["portables"], [])
        self.assertIn("备份目录", listing["pathError"])
        self.assertIn("更改目录", listing["pathError"])
        self.assertIn(str(blocker), listing["pathError"])

        for req in (
            dict(op="backup"),
            dict(op="portable"),
            dict(op="path", path=str(blocker)),
        ):
            with self.assertRaises((OSError, ValueError)) as ctx:
                r.api(req)
            msg = str(ctx.exception)
            self.assertIn("原书库未受影响", msg)
            self.assertIn("更改目录", msg)
            self.assertIn(str(blocker), msg)
        self.assertEqual(r.api(dict(op="load"))["state"]["favorites"], ["keep"])
        self.assertEqual((r.VAULT / "keep.md").read_text(), "original")

    def test_corrupted_backup_and_portable_rejections_keep_library_and_last_verified(self):
        r.api(dict(op="state_set", patch={"favorites": ["keep"]}))
        (r.VAULT / "keep.md").write_text("original")
        good = r.backup("valid-baseline")
        verified = r.api(dict(op="verify", name=good))
        self.assertEqual(verified["lastVerified"]["name"], good)
        before_epoch = r.EPOCH

        backups = r.config()
        (backups / "bad.db").write_bytes(b"not a valid sqlite file")
        future = backups / "future.db"
        r._copy_database(r.DB, future)
        with closing(sqlite3.connect(future)) as db, db:
            db.execute("pragma user_version=99")
        (backups / "bad.zip").write_bytes(b"not a valid zip archive")
        bad_inner = backups / "bad-db.zip"
        with zipfile.ZipFile(bad_inner, "w") as z:
            z.writestr("data/ismism.db", b"corrupted sqlite bytes")
            z.writestr("vault/evil.md", "should never be installed")
        bad_deflate = backups / "bad-deflate.zip"
        with zipfile.ZipFile(bad_deflate, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("data/ismism.db", b"compressible payload " * 200)
        raw_zip = bytearray(bad_deflate.read_bytes())
        # Flip bytes inside the deflated stream (after local header) to trigger zlib.error.
        info = zipfile.ZipFile(bad_deflate).getinfo("data/ismism.db")
        stream_start = info.header_offset + 30 + len(info.filename)
        for idx in range(stream_start + 2, min(stream_start + 12, len(raw_zip))):
            raw_zip[idx] ^= 0xFF
        bad_deflate.write_bytes(bytes(raw_zip))

        for req, scope_hint in (
            (dict(op="verify", name="bad.db"), "仅替换数据库"),
            (dict(op="restore", name="bad.db"), "仅替换数据库"),
            (dict(op="verify", name="future.db"), "仅替换数据库"),
            (dict(op="restore", name="future.db"), "仅替换数据库"),
            (dict(op="import_portable", name="bad.zip"), "替换数据库和知识库"),
            (dict(op="import_portable", name="bad-db.zip"), "替换数据库和知识库"),
            (dict(op="import_portable", name="bad-deflate.zip"), "替换数据库和知识库"),
        ):
            with self.assertRaises((ValueError, sqlite3.Error, zipfile.BadZipFile, OSError)) as ctx:
                r.api(req)
            msg = str(ctx.exception)
            self.assertIn("原书库未受影响", msg, f"{req}: {msg}")
            self.assertIn(scope_hint, msg, f"{req}: {msg}")
            self.assertIn(str(backups), msg, f"{req}: {msg}")

        self.assertEqual(r.EPOCH, before_epoch)
        self.assertEqual(r.api(dict(op="list"))["lastVerified"]["name"], good)
        self.assertEqual(r.api(dict(op="load"))["state"]["favorites"], ["keep"])
        self.assertEqual((r.VAULT / "keep.md").read_text(), "original")
        self.assertFalse((r.VAULT / "evil.md").exists())

    def test_corrupted_pending_marker_keeps_vault_and_explains_recovery(self):
        (r.VAULT / "keep.md").write_text("original")
        pending = r.DATA / "vault-restore.pending"
        for payload in (b"corrupted-marker", b"\xff\xfe\x80\x81"):
            pending.write_bytes(payload)
            with self.assertRaises(ValueError) as ctx:
                r.init()
            msg = str(ctx.exception)
            self.assertIn("备份", msg)
            self.assertIn("vault-restore.pending", msg)
            self.assertEqual((r.VAULT / "keep.md").read_text(), "original")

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
            for key in ("app/pdf_store.py", "app/modules/pdf-view.js", "app/public/pdfjs/pdf.js",
                        "app/public/pdfjs/pdf.worker.js", "app/public/pdfjs/cmaps/Adobe-GB1-UCS2.bcmap"):
                self.assertIn(key, z.namelist())
            self.assertIn("app/python_lib/mistune/__init__.py", z.namelist())
            self.assertNotIn("app/python_lib/bin/mistune.exe", z.namelist())
            self.assertIn("books/manifest.json", z.namelist())
            self.assertIn("template.html", z.namelist())
            self.assertIn("使用说明.md", z.namelist())
            guide_text = z.read("使用说明.md").decode("utf8")
            self.assertNotIn("主义主义", guide_text)
            manifest_data = json.loads(z.read("books/manifest.json").decode("utf8"))
            for entry in manifest_data["books"]:
                self.assertIn(entry["file"], z.namelist())
            self.assertFalse(any(p.startswith("ismism-") for p in z.namelist()))
            with tempfile.TemporaryDirectory() as offline:
                z.extractall(offline, [p for p in z.namelist()
                                       if p.startswith(("app/", "data/", "books/"))])
                subprocess.run(
                    [sys.executable, "-I", "-S", "-B", "-c",
                     "import sys; sys.path.insert(0, 'app'); import server as r; r.init(); "
                     "assert r.api(dict(op='search', q='起点'))['hits']; "
                     "r.api({'op':'import','files':[{'path':'demo.md','data':'IyBTYW1wbGUKCkJvZHk='}]}); "
                     "assert r.api(dict(op='search', q='Body', volume='6'))['hits']"],
                    cwd=offline, env={**os.environ, "ISM_HOME": offline}, check=True,
                )

    def test_epub_remote_preview_requires_the_same_source_at_commit(self):
        def bundle(content, etag):
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w") as outer, zipfile.ZipFile(io.BytesIO(epub())) as original:
                book = io.BytesIO()
                with zipfile.ZipFile(book, "w") as inner:
                    for filename in original.namelist():
                        inner.writestr(filename, content if filename == "OPS/one.xhtml" else original.read(filename))
                outer.writestr("book.epub", book.getvalue())
            return imports.unpack(buf.getvalue()), {"book.epub": "book.epub"}, etag

        original = bundle("<h1>末章</h1><p>旧版</p>", "v1")
        changed = bundle("<h1>末章</h1><p>已预览的版本</p>", "v2")
        newer = bundle("<h1>末章</h1><p>预览后变更</p>", "v3")
        with patch.object(imports, "fetch_repo", side_effect=[original, changed, newer, changed]):
            token = r.api(dict(op="repo", url="https://github.com/example/test"))["token"]
            imported = r.api(dict(op="import", token=token, paths=["book.epub"]))
            before = self.catalog()
            preview = r.api(dict(op="preview_epub", id=imported["id"]))
            self.assertEqual(preview["epub"]["primary"], 2)
            self.assertEqual(self.catalog(), before)
            request = dict(op="update", id=imported["id"], previous=preview["previous"],
                           epubPreviewStamp=preview["stamp"], confirmEpubWarnings=True)
            with self.assertRaisesRegex(ValueError, "已变更"):
                r.api(request)
            self.assertEqual(self.catalog(), before)
            self.assertEqual(r.api(request)["modified"], 1)
            self.assertEqual(self.catalog()[0]["chapters"], before[0]["chapters"])


    def test_html_semantic_chapter_splitting(self):
        png = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"\x00" * 16).decode()
        # 1. Multi-article book HTML with sidebar brand-title, hero intro, duplicate prose h2, inner h2/h3, and inline data image
        sample = f"""<!doctype html><html><head><title>工程实践指南</title></head><body>
        <aside><h2 class="brand-title">Side Brand</h2><nav><a href="#a1">第一章</a></nav></aside>
        <main>
          <section class="hero"><h1>工程实践指南（完整版）</h1><p>这是一份导览介绍。</p></section>
          <div id="search-empty">未找到匹配内容</div>
          <article class="chapter" id="a1">
            <header class="chapter-header"><span class="badge">01</span><h2 class="chapter-title">什么是智能体工程？</h2></header>
            <div class="prose">
              <h2>什么是智能体工程？</h2>
              <p>正文第一段。</p>
              <h2>核心概念</h2>
              <p>内文二级标题不得单开一章。</p>
              <h3>细分要点</h3>
              <p><img src="{png}" alt="diagram"><img src="https://evil.example/a.png"></p>
            </div>
          </article>
          <article class="chapter" id="a2">
            <header class="chapter-header"><span class="badge">02</span><h2 class="chapter-title">红绿测试驱动（TDD）</h2></header>
            <div class="prose">
              <h2>红绿测试驱动</h2>
              <p>先写失败测试再实现。</p>
              <h2>实践建议</h2>
              <p>保持反馈循环短小。</p>
            </div>
          </article>
        </main></body></html>""".encode("utf-8")
        meta, parts = imports.parse_files({"guide.html": sample})
        self.assertEqual(meta["name"], "工程实践指南")
        self.assertEqual(
            [p["title"] for p in parts],
            ["工程实践指南（完整版）", "什么是智能体工程？", "红绿测试驱动（TDD）"],
        )
        self.assertNotIn("Side Brand", "".join(p["body"] for p in parts))
        self.assertNotIn("未找到匹配内容", "".join(p["body"] for p in parts))
        self.assertIn("<h2>核心概念</h2>", parts[1]["body"])
        self.assertIn("<h3>细分要点</h3>", parts[1]["body"])
        self.assertNotIn("<h2>什么是智能体工程？</h2>", parts[1]["body"])
        self.assertNotIn("<h2>红绿测试驱动</h2>", parts[2]["body"])
        self.assertIn("data:image/png;base64,", parts[1]["body"])
        self.assertNotIn("evil.example", parts[1]["body"])

        # 2. single_chapter=True forces whole HTML into one chapter
        _, single = imports.parse_files({"guide.html": sample}, single_chapter=True)
        self.assertEqual(len(single), 1)
        self.assertIn("data:image/png;base64,", single[0]["body"])
        self.assertIn("先写失败测试再实现", single[0]["text"])

        # 3. Plain single article with one h1 and multiple h2 stays ONE chapter
        article = b"<html><body><h1>Single Article</h1><p>Intro</p><h2>Section A</h2><p>Body A</p><h2>Section B</h2><p>Body B</p></body></html>"
        _, plain_parts = imports.parse_files({"post.html": article})
        self.assertEqual(len(plain_parts), 1)
        self.assertEqual(plain_parts[0]["title"], "Single Article")
        self.assertIn("<h2>Section A</h2>", plain_parts[0]["body"])
        self.assertIn("<h2>Section B</h2>", plain_parts[0]["body"])

        # 4. API singleChapter flag works end-to-end
        res = r.api(
            dict(
                op="import",
                singleChapter=True,
                files=[{"path": "guide.html", "data": base64.b64encode(sample).decode()}],
            )
        )
        self.assertEqual(res["added"], 1)

    def test_builtin_public_domain_corpus_clean_and_fail_closed_hash(self):
        books, bodies, texts = r.library.library(r.ROOT)
        self.assertEqual(len(books), 5)
        for book in books:
            raw = (r.ROOT / book["file"]).read_text("utf8")
            body_html = raw.split("<body>", 1)[1]
            low = body_html.lower()
            self.assertNotIn("public domain", low, book["file"])
            self.assertNotIn("falsefalse", low, book["file"])
            self.assertNotIn("姊妹计划", body_html, book["file"])
            self.assertNotIn("<script", raw.lower(), book["file"])
            self.assertNotIn("<img", raw.lower(), book["file"])
        manifesto = next(b for b in books if b["slug"] == "manifesto")
        preamble = next((c for c in manifesto["chapters"] if "引论" in c["title"]), None)
        self.assertIsNotNone(preamble, "Manifesto opening preamble must be its own chapter")
        self.assertIn("一个幽灵", texts[preamble["id"]])
        preface_1890 = next(c for c in manifesto["chapters"] if "一八九〇" in c["title"])
        self.assertNotIn("一个幽灵", texts[preface_1890["id"]])
        with tempfile.TemporaryDirectory() as tmp:
            troot = Path(tmp)
            shutil.copytree(r.ROOT / "books", troot / "books")
            mpath = troot / "books" / "manifest.json"
            mdata = json.loads(mpath.read_text("utf8"))
            mdata["books"][0]["htmlSha256"] = ""
            mpath.write_text(json.dumps(mdata, ensure_ascii=False), "utf8")
            r.library.parse.cache_clear()
            with self.assertRaisesRegex(ValueError, "htmlSha256|摘要"):
                r.library.library(troot)
            r.library.parse.cache_clear()


if __name__ == "__main__":
    unittest.main()
