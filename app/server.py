import library, imports, base64
import copy
import math
import threading
from functools import lru_cache
import gzip
import hashlib
import json
import os
import re
import sqlite3
import time
import uuid
import webbrowser
import zipfile
from contextlib import closing
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote

APP = Path(__file__).resolve().parent
ROOT = APP.parent
HOME = Path(os.environ.get("ISM_HOME", ROOT))
DATA, VAULT = HOME / "data", HOME / "vault"
DATA.mkdir(parents=True, exist_ok=True)
VAULT.mkdir(parents=True, exist_ok=True)
DB = DATA / "ismism.db"
PORT = int(os.environ.get("ISM_PORT", "8765"))
HOST = f"127.0.0.1:{PORT}"
BASE = "http://" + HOST
schema = 2
STATE_KEYS = (
    "progress",
    "reading_log",
    "favorites",
    "layer_orders",
    "last_read",
    "graph_layouts",
)
EPOCH = uuid.uuid4().hex


def dump(x):
    return json.dumps(x, ensure_ascii=False)


def uid():
    return uuid.uuid4().hex


def digest(s):
    return hashlib.sha256(s.encode()).hexdigest()


def config():
    p = DATA / "backup-path.txt"
    return Path(p.read_text("utf8")) if p.exists() else DATA / "backups"


def verify(p):
    with closing(sqlite3.connect(p)) as db:
        version = db.execute("pragma user_version").fetchone()[0]
        if (
            db.execute("pragma integrity_check").fetchone()[0] != "ok"
            or version not in (1, 2)
        ):
            raise ValueError("备份不完整或版本不兼容")
        for (s,) in db.execute("select doc from versions"):
            json.loads(s)
        if version == 2:
            for _, val in db.execute("select key,val from app_state"):
                json.loads(val)


def backup(name):
    path = config() / (name + ".db")
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with closing(sqlite3.connect(DB)) as src, closing(sqlite3.connect(tmp)) as dst:
        src.backup(dst)
    verify(tmp)
    tmp.replace(path)
    return path.name


def upgrade_db():
    """Upgrade a restored/opened v1 database after taking a verified snapshot."""
    with closing(sqlite3.connect(DB)) as db:
        version = db.execute("pragma user_version").fetchone()[0]
    if version > schema:
        raise ValueError("数据库版本过高")
    if version == 1:
        backup("upgrade-" + str(time.time_ns()))
        with closing(sqlite3.connect(DB)) as db, db:
            db.executescript(
                """create table if not exists app_state(
                    key text primary key,
                    val text not null,
                    updated_at integer not null
                );
                pragma user_version=2;"""
            )


def scheduled():
    for prefix, fmt in [("day", "%Y-%m-%d"), ("week", "%G-%V"), ("month", "%Y-%m")]:
        name = datetime.now().strftime(prefix + "-" + fmt)
        if not (config() / (name + ".db")).exists():
            backup(name)


def latest(db):
    return {
        k: json.loads(s)
        for k, s, _ in db.execute("select id,doc,max(seq) from versions group by id")
    }


def empty_state():
    return {
        "progress": {},
        "reading_log": {},
        "favorites": [],
        "layer_orders": {},
        "last_read": {"global": "", "byBook": {}},
        "graph_layouts": {},
    }


def read_state(db):
    state = empty_state()
    for key, val in db.execute("select key,val from app_state order by key"):
        if key in state:
            state[key] = json.loads(val)
    return state


def _is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def _state_value(key, value, mode):
    """Validate and copy one state value. Merge mode tolerates bad layout nodes."""
    if key in ("progress", "reading_log", "layer_orders"):
        want = str
        if key == "progress":
            want = None
        if not isinstance(value, dict):
            raise ValueError("状态 " + key + " 必须是 JSON 对象")
        out = {}
        for name, item in value.items():
            if not isinstance(name, str):
                raise ValueError("状态 " + key + " 的键必须是字符串")
            if key == "reading_log":
                if not isinstance(item, dict):
                    raise ValueError("reading_log 每个日期必须是 JSON 对象")
                inner = {}
                for chapter, v in item.items():
                    if not isinstance(chapter, str) or not _is_number(v):
                        raise ValueError("reading_log 的时长必须是有限数值")
                    inner[chapter] = v
                out[name] = inner
            elif key == "layer_orders":
                if not isinstance(item, list) or any(
                    not isinstance(v, str) for v in item
                ):
                    raise ValueError("layer_orders 每个作用域必须是字符串数组")
                out[name] = list(item)
            else:
                if not _is_number(item):
                    raise ValueError("progress 的进度必须是有限数值")
                out[name] = item
        return out
    if key == "favorites":
        if not isinstance(value, list) or any(not isinstance(v, str) for v in value):
            raise ValueError("favorites 必须是字符串数组")
        return list(value)
    if key == "last_read":
        if not isinstance(value, dict):
            raise ValueError("last_read 必须是 JSON 对象")
        if set(value) - {"global", "byBook"}:
            raise ValueError("last_read 只能包含 global 和 byBook")
        out = {"global": "", "byBook": {}}
        if "global" in value:
            if not isinstance(value["global"], str):
                raise ValueError("last_read.global 必须是字符串")
            out["global"] = value["global"]
        if "byBook" in value:
            books = value["byBook"]
            if not isinstance(books, dict) or any(
                not isinstance(k, str) or not isinstance(v, str)
                for k, v in books.items()
            ):
                raise ValueError("last_read.byBook 必须是字符串映射")
            out["byBook"] = dict(books)
        return out
    if key == "graph_layouts":
        if not isinstance(value, dict):
            raise ValueError("graph_layouts 必须是 JSON 对象")
        out = {}
        for layout, nodes in value.items():
            if not isinstance(layout, str):
                raise ValueError("graph_layouts 的布局名必须是字符串")
            if not isinstance(nodes, dict):
                if mode == "merge":
                    continue
                raise ValueError("graph_layouts 每个布局必须是节点对象")
            good = {}
            for node, pos in nodes.items():
                valid = (
                    isinstance(node, str)
                    and isinstance(pos, dict)
                    and _is_number(pos.get("x"))
                    and _is_number(pos.get("y"))
                )
                if valid:
                    good[node] = copy.deepcopy(pos)
                elif mode != "merge":
                    raise ValueError("graph_layouts 节点坐标必须含有限数值 x 和 y")
            out[layout] = good
        return out
    raise ValueError("不支持的状态键 " + str(key))


def _merge_missing_strings(target, incoming, empty=False):
    for key, val in incoming.items():
        if key not in target or (empty and target[key] == ""):
            target[key] = val


def merge_state(key, old, incoming):
    if key == "progress":
        out = dict(old)
        for chapter, val in incoming.items():
            if chapter not in out or val > out[chapter]:
                out[chapter] = val
        return out
    if key == "favorites":
        out = list(old)
        seen = set(out)
        for item in incoming:
            if item not in seen:
                seen.add(item)
                out.append(item)
        return out
    if key == "reading_log":
        out = {day: dict(items) for day, items in old.items()}
        for day, items in incoming.items():
            target = out.setdefault(day, {})
            for chapter, val in items.items():
                if chapter not in target or val > target[chapter]:
                    target[chapter] = val
        return out
    if key == "graph_layouts":
        out = {}
        for layout, nodes in old.items():
            if isinstance(nodes, dict):
                out[layout] = {
                    node: copy.deepcopy(pos)
                    for node, pos in nodes.items()
                    if isinstance(pos, dict)
                    and _is_number(pos.get("x"))
                    and _is_number(pos.get("y"))
                }
        for layout, nodes in incoming.items():
            target = out.setdefault(layout, {})
            for node, pos in nodes.items():
                if node not in target:
                    target[node] = copy.deepcopy(pos)
        return out
    if key == "layer_orders":
        out = {scope: list(order) for scope, order in old.items()}
        for scope, order in incoming.items():
            if scope not in out:
                out[scope] = list(order)
        return out
    if key == "last_read":
        out = {
            "global": old.get("global", ""),
            "byBook": dict(old.get("byBook", {})),
        }
        if incoming.get("global"):
            if not out["global"]:
                out["global"] = incoming["global"]
        _merge_missing_strings(out["byBook"], incoming.get("byBook", {}), empty=True)
        return out
    raise ValueError("不支持的状态键 " + str(key))


def state_set(patch, mode="replace"):
    if mode not in ("replace", "merge"):
        raise ValueError("mode 只能是 replace 或 merge")
    if not isinstance(patch, dict):
        raise ValueError("patch 必须是 JSON 对象")
    unknown = [key for key in patch if key not in STATE_KEYS]
    if unknown:
        raise ValueError("不支持的状态键 " + str(unknown[0]))
    prepared = {key: _state_value(key, value, mode) for key, value in patch.items()}
    with closing(sqlite3.connect(DB)) as db:
        db.execute("BEGIN IMMEDIATE")
        try:
            state = read_state(db)
            now = db.execute(
                "select coalesce(max(updated_at),0) from app_state"
            ).fetchone()[0]
            now = max(int(time.time() * 1000), now + 1)
            for key, value in prepared.items():
                next_value = (
                    value if mode == "replace" else merge_state(key, state[key], value)
                )
                db.execute(
                    "insert into app_state(key,val,updated_at) values(?,?,?) "
                    "on conflict(key) do update set val=excluded.val,updated_at=excluded.updated_at",
                    (key, dump(next_value), now),
                )
                state[key] = next_value
            db.commit()
        except BaseException:
            db.rollback()
            raise
    return {"ok": True, "state": state}


def add(db, x, force=False):
    key = x.get("id") or uid()
    if not re.fullmatch("[a-zA-Z0-9_-]{1,80}", key):
        raise ValueError("无效 ID")
    old = db.execute(
        "select doc from versions where id=? order by seq desc limit 1", (key,)
    ).fetchone()
    prev = json.loads(old[0]) if old else {}
    if not force and prev.get("rev", 0) != x.get("rev", 0):
        raise ValueError("内容已更新，请刷新后再试")
    t = max(int(time.time() * 1000), prev.get("at", 0) + 1)
    x = dict(
        x, id=key, rev=prev.get("rev", 0) + 1, at=t, created=prev.get("created", t)
    )
    db.execute("insert into versions(id,doc) values(?,?)", (key, dump(x)))
    return x


def init():
    with closing(sqlite3.connect(DB)) as db:
        v = db.execute("pragma user_version").fetchone()[0]
        if v > schema:
            raise ValueError("数据库版本过高")
        if v == 1 and DB.stat().st_size:
            backup("upgrade-" + str(time.time_ns()))
        db.executescript("""create table if not exists versions(seq integer primary key,id text,doc text);
        create index if not exists byid on versions(id,seq);
        create table if not exists files(id text primary key,path text,hash text,rev integer);
        create table if not exists generated(path text primary key,hash text);
        create table if not exists app_state(key text primary key,val text not null,updated_at integer not null);
        create table if not exists sync_context(id text primary key,hash text not null);
        pragma user_version=2;""")
        imports.init(db)
        if not any(
            x["kind"] == "layer" and not x.get("deleted") for x in latest(db).values()
        ):
            add(
                db,
                {
                    "kind": "layer",
                    "id": uid() if latest(db) else "first",
                    "title": "第一遍阅读",
                    "opacity": 80,
                    "visible": True,
                },
            )
        db.commit()
    try:
        scheduled()
    except OSError as e:
        print("备份目录不可用", e)


def safe(s):
    return re.sub(r'[\\/:*?"<>|\[\]#^\x00-\x1f]', "_", s).strip(" .")[:56] or "未命名"


def write(p, s):
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix("." + uid() + ".tmp")
    tmp.write_bytes(s.encode())
    tmp.replace(p)


def read(p):
    return p.read_text("utf-8-sig")


def under(p):
    return p.resolve().is_relative_to(VAULT.resolve())


TAG_RE = re.compile(r"(?:^|\s)#([\w/-]+)")
CONTEXT_MARKER = "<!-- ism-context -->"


def tags(x):
    return set(TAG_RE.findall(x.get("text") or ""))


def concepts(x):
    return set(re.findall(r"\[\[([^\]|]+)(?:\|.*?)?\]\]", x.get("text", "")))


def note_file(x):
    name = safe(x["title"])
    return (
        VAULT
        / ("03-概念词典" if x["kind"] == "concept" else "02-阅读笔记")
        / (name + ("" if x["kind"] == "concept" else "-" + x["id"][:8]) + ".md")
    )


def _yaml_scalar(raw):
    value = raw.strip()
    if value[:1] in ("'", '"'):
        quote = value[0]
        close = value.find(quote, 1)
        if close > 0:
            return value[1:close]
    comment = re.search(r"\s+#", value)
    if comment:
        value = value[: comment.start()].rstrip()
    return value


def split_frontmatter(s):
    """Return (inner_lines, closing_line_index, all_lines), or None."""
    if not s.startswith("---\n"):
        return None
    lines = s.split("\n")
    for i in range(1, len(lines)):
        if lines[i] == "---":
            return lines[1:i], i, lines
    return None


def _frontmatter_info(block):
    """Extract system fields; return (ism-id or None, routes, preserved text)."""
    ident = None
    routes = {}
    kept = []
    for line in block:
        m = re.match(r"^(ism-id|book|layer)\s*:(.*)$", line)
        if not m:
            kept.append(line)
            continue
        key, value = m.group(1), _yaml_scalar(m.group(2))
        if key == "ism-id":
            if ident is None:
                ident = value
        else:
            routes[key] = value
    frontmatter = "\n".join(kept).strip("\n")
    return ident, routes, frontmatter


def _reference_path(doc, targets):
    path = targets.get(doc["id"]) or note_file(doc)
    return path.relative_to(VAULT).with_suffix("").as_posix()


def _context(x, docs, targets, backlinks=True):
    end = "\n\n<!-- ism-context -->\n"
    if x.get("quote"):
        end += "> " + x["quote"].replace("\n", "\n> ") + "\n\n"
    if x.get("chapter"):
        end += f"[{x.get('chapterTitle', '阅读')}]({BASE}/#{x['chapter']})\n\n"
    seen = set()
    for link in x.get("links", []) or []:
        y = docs.get(link["id"])
        key = (link.get("type", ""), link.get("id"))
        if y and not y.get("deleted") and key not in seen:
            seen.add(key)
            end += (
                link.get("type", "")
                + " [["
                + _reference_path(y, targets)
                + "|"
                + y["title"]
                + "]]\n\n"
            )
    if backlinks:
        sources = sorted(
            docs.values(), key=lambda d: (d.get("created") or 0, str(d.get("id", "")))
        )
        for source in sources:
            if source.get("kind") not in ("note", "concept") or source.get(
                "deleted"
            ):
                continue
            seen_back = set()
            for link in source.get("links", []) or []:
                if link.get("id") != x["id"]:
                    continue
                relation = link.get("type", "")
                if relation in seen_back:
                    continue
                seen_back.add(relation)
                end += (
                    "被引用（"
                    + relation
                    + "） [["
                    + _reference_path(source, targets)
                    + "|"
                    + source["title"]
                    + "]]\n\n"
                )
    return end


def encode(x, docs, targets):
    frontmatter = (x.get("frontmatter") or "").replace("\r\n", "\n").replace(
        "\r", "\n"
    ).strip("\n")
    head = "---\nism-id: " + x["id"] + "\n"
    if frontmatter:
        head += frontmatter + "\n"
    head += "---\n# " + x["title"] + "\n\n" + (x.get("text") or "")
    return (
        head
        + _context(x, docs, targets, backlinks=True)
    )


def parse_document(s):
    """Parse a managed Markdown note, including optional multi-line frontmatter."""
    block = split_frontmatter(s)
    if block is None:
        return None
    inner, end, lines = block
    ident, routes, frontmatter = _frontmatter_info(inner)
    if not ident or not re.fullmatch(r"[\w-]+", ident):
        return None
    rest = "\n".join(lines[end + 1 :])
    if not rest.startswith("# "):
        return None
    title, sep, tail = rest[2:].partition("\n")
    if not sep or not tail.startswith("\n"):
        return None
    content = tail[1:]
    marker = "\n\n" + CONTEXT_MARKER
    if marker not in content:
        return None
    body = content.split(marker, 1)[0]
    return {
        "id": ident,
        "title": title,
        "text": body,
        "frontmatter": frontmatter,
        "routes": routes,
    }


def parse(s):
    doc = parse_document(s)
    return (doc["id"], doc["title"], doc["text"]) if doc else None


def parse_raw_markdown(s):
    """Parse optional routing/YAML from a new, not-yet-managed Markdown file."""
    block = split_frontmatter(s)
    if block is None:
        return {"routes": {}, "frontmatter": "", "text": s}
    inner, end, lines = block
    _, routes, frontmatter = _frontmatter_info(inner)
    return {
        "routes": routes,
        "frontmatter": frontmatter,
        "text": "\n".join(lines[end + 1 :]).lstrip("\n"),
    }


def writable_layer(docs):
    layers = [
        l
        for l in docs.values()
        if l["kind"] == "layer"
        and not l.get("deleted")
        and not l.get("locked")
        and l.get("visible") is not False
    ]
    layers.sort(
        key=lambda l: (
            l.get("order") or 0,
            l.get("created") or 0,
            str(l.get("id", "")),
        )
    )
    base = [l for l in layers if (l.get("scope") or "ismism") == "ismism"]
    chosen = (base or layers or [None])[0]
    return chosen["id"] if chosen else None


def _route_book(docs, db, value):
    scopes = set()
    try:
        for book in library.library(ROOT)[0]:
            if value in (book.get("name"), book.get("slug")):
                scopes.add("ismism")
    except Exception:
        pass
    if value in ("ismism", "主义主义"):
        scopes.add("ismism")
    for book in imports.catalog(db):
        if value in (book.get("name"), book.get("slug")):
            scopes.add(book.get("scope") or book["slug"])
    if not scopes:
        return None, "图书「" + value + "」不存在"
    if len(scopes) > 1:
        return None, "图书「" + value + "」存在歧义"
    return next(iter(scopes)), None


def _layer_in_scope(docs, value, scope=None):
    layers = [
        l
        for l in docs.values()
        if l.get("kind") == "layer"
        and (scope is None or (l.get("scope") or "ismism") == scope)
    ]
    exact = [l for l in layers if str(l.get("id")) == value]
    candidates = exact or [l for l in layers if l.get("title") == value]
    if not candidates:
        return None, "图层「" + value + "」不存在"
    if len(candidates) > 1:
        return None, "图层「" + value + "」存在歧义"
    layer = candidates[0]
    if layer.get("deleted"):
        return None, "图层「" + value + "」已删除"
    if layer.get("locked"):
        return None, "图层「" + value + "」已锁定"
    return layer["id"], None


def _first_writable(docs, scope=None):
    layers = [
        l
        for l in docs.values()
        if l.get("kind") == "layer"
        and not l.get("deleted")
        and not l.get("locked")
        and l.get("visible") is not False
        and (scope is None or (l.get("scope") or "ismism") == scope)
    ]
    layers.sort(
        key=lambda l: (
            l.get("order") or 0,
            l.get("created") or 0,
            str(l.get("id", "")),
        )
    )
    return layers[0]["id"] if layers else None


def route_new_note(docs, routes, db):
    """Resolve a new Markdown note's target layer, or return a user-facing error."""
    explicit = "book" in routes or "layer" in routes
    if not explicit:
        layer_id = writable_layer(docs)
        return (
            (layer_id, None)
            if layer_id
            else (None, "没有可写图层")
        )
    scope = None
    if "book" in routes:
        scope, error = _route_book(docs, db, routes["book"])
        if error:
            return None, error
    if "layer" in routes:
        return _layer_in_scope(docs, routes["layer"], scope)
    layer_id = _first_writable(docs, scope)
    if not layer_id:
        return None, "图书「" + routes["book"] + "」没有可写图层"
    return layer_id, None


def validate_layers(docs, items):
    proposed = docs.copy()
    for n, x in enumerate(items):
        old = docs.get(x.get("id"), {})
        if old.get("kind") == "layer" and old.get("scope", "ismism") != x.get(
            "scope", "ismism"
        ):
            raise ValueError("不允许移动图层到另一本图书")
        if old and old["kind"] != x["kind"]:
            raise ValueError("不能改变记录类型")
        if x["kind"] == "layer" and x.get("deleted") and old.get("locked"):
            raise ValueError("请先解锁图层")
        proposed[x.get("id") or f"new-{n}"] = x
    if not any(
        x["kind"] == "layer" and not x.get("deleted") for x in proposed.values()
    ):
        raise ValueError("请至少保留一个图层。其他窗口可能已修改图层，请刷新。")
    for scope in {
        l.get("scope", "ismism") for l in docs.values() if l["kind"] == "layer"
    }:
        if not any(
            l["kind"] == "layer"
            and l.get("scope", "ismism") == scope
            and not l.get("deleted")
            for l in proposed.values()
        ):
            raise ValueError("每本书至少保留一个图层")
    for x in items:
        if x["kind"] != "note" or x.get("deleted"):
            continue
        layer = proposed.get(x.get("layer"), {})
        chapter = x.get("chapter") or ""
        scope = (
            chapter.split("_", 1)[0]
            if re.match(r"^b[a-f0-9]{32}_", chapter)
            else "ismism"
        )
        if chapter and scope != layer.get("scope", "ismism"):
            raise ValueError("请切换至该书的图层")
        if layer.get("kind") != "layer" or layer.get("deleted"):
            raise ValueError("目标图层已删除，请切换至有效图层")


def _context_tail(text):
    return text.split(CONTEXT_MARKER, 1)[-1].strip()


def _without_backlinks(tail):
    return "\n".join(
        line for line in tail.splitlines() if not line.startswith("被引用（")
    ).strip()


def sync(db, decision):
    db.execute(
        "create table if not exists sync_context(id text primary key, hash text not null)"
    )
    docs = latest(db)
    tracked = {k: (VAULT / p, h, r) for k, p, h, r in db.execute("select * from files")}
    generated = dict(db.execute("select * from generated"))
    previous_context = dict(db.execute("select id,hash from sync_context"))
    found = {}
    issues = []
    conflicts = []
    changed = 0

    def track(k, p, s, r, context_hash=None):
        db.execute(
            "insert or replace into files values(?,?,?,?)",
            (k, str(p.relative_to(VAULT)), digest(s), r),
        )
        if context_hash is not None:
            db.execute(
                "insert or replace into sync_context(id,hash) values(?,?)",
                (k, context_hash),
            )

    for p in VAULT.rglob("*.md"):
        if not under(p) or any(a.startswith(".") for a in p.relative_to(VAULT).parts):
            continue
        if str(p.relative_to(VAULT)) in generated:
            continue
        s = read(p)
        m = parse_document(s)
        if m:
            found.setdefault(m["id"], []).append((p, s, m))
        elif "ism-id:" in s or p in [a[0] for a in tracked.values()]:
            issues.append("格式已改变，保留原文件 " + str(p))
        elif (
            p.relative_to(VAULT).parts[0] in ("02-阅读笔记", "03-概念词典")
            or p.parent == VAULT
        ):
            raw = parse_raw_markdown(s)
            concept_dir = p.relative_to(VAULT).parts[0] == "03-概念词典"
            layer_id = None
            if not concept_dir:
                layer_id, route_error = route_new_note(docs, raw["routes"], db)
                if not layer_id:
                    issues.append(route_error + "，已保留 " + str(p))
                    continue
            fields = {
                "kind": "concept" if concept_dir else "note",
                "title": p.stem,
                "text": raw["text"],
                "frontmatter": raw["frontmatter"],
            }
            if layer_id:
                fields["layer"] = layer_id
            x = add(db, fields)
            docs[x["id"]] = x
            track(x["id"], p, s, 0)
            tracked[x["id"]] = (p, digest(s), 0)
            found[x["id"]] = [
                (
                    p,
                    s,
                    {
                        "id": x["id"],
                        "title": x["title"],
                        "text": x.get("text", ""),
                        "frontmatter": x.get("frontmatter", ""),
                    },
                )
            ]
    for k, items in found.items():
        if k not in docs:
            issues.append("未知 ID，保留 " + str(items[0][0]))
    targets = {k: v[0][0] for k, v in found.items() if len(v) == 1}
    active = {}
    for k, x in list(docs.items()):
        if x["kind"] not in ("note", "concept"):
            continue
        items = found.get(k, [])
        if len(items) > 1:
            issues.append("重复 ID " + k)
            continue
        p, h, r = tracked.get(k, (note_file(x), "", 0))
        if items:
            p, s, parsed = items[0]
            title, body = parsed["title"], parsed["text"]
            frontmatter = parsed.get("frontmatter", "")
            if k not in tracked:
                r = -1
        elif h:
            if p.exists():
                continue
            if x.get("deleted"):
                continue
            s = None
            title = x["title"]
            body = x.get("text", "")
            frontmatter = x.get("frontmatter") or ""
        else:
            if x.get("deleted"):
                continue
            if p.exists():
                p = p.with_name(p.stem + "-" + k[:8] + ".md")
            if p.exists():
                issues.append("重名 " + str(p))
                continue
            s = None
            title = x["title"]
            body = x.get("text", "")
            frontmatter = x.get("frontmatter") or ""
        if not under(p):
            raise ValueError("文件路径越界")
        layer = docs.get(x.get("layer"), {})
        if x["kind"] == "note" and layer.get("deleted") and not x.get("deleted"):
            # Keep archived files intact, but don't export new ones or import edits.
            continue
        ext = (s is not None and digest(s) != h) or (h and s is None)
        if ext and s is not None:
            actual_tail = _context_tail(s)
            new_tail = _context_tail(_context(x, docs, targets, backlinks=True))
            if digest(actual_tail) != digest(new_tail):
                prev = previous_context.get(k)
                if prev is None:
                    forward_hash = digest(
                        _context_tail(_context(x, docs, targets, backlinks=False))
                    )
                    generated_context = (
                        digest(actual_tail) == forward_hash
                        or digest(_without_backlinks(actual_tail)) == forward_hash
                    )
                else:
                    generated_context = digest(actual_tail) == prev
                if not generated_context:
                    issues.append(
                        "引用区已修改，保留原文件，请把修改移到引用区上方 " + str(p)
                    )
                    continue
        if ext:
            token = digest(str(x["rev"]) + str(s))
            if decision.get("id") == k and decision.get("token") == token:
                if decision["use"] == "merge":
                    nx = dict(
                        x,
                        text=decision["text"],
                        title=decision["title"],
                        deleted=False,
                    )
                    if s is not None:
                        nx["frontmatter"] = frontmatter
                    x = add(db, nx)
                elif decision["use"] == "external":
                    nx = dict(x, text=body, title=title, deleted=s is None)
                    if s is not None:
                        nx["frontmatter"] = frontmatter
                    x = add(db, nx)
            elif layer.get("locked"):
                issues.append("图层已锁定，未导入 " + str(p))
                continue
            elif x["rev"] != r or x.get("deleted") or s is None:
                conflicts.append(
                    {
                        "id": k,
                        "token": token,
                        "title": title,
                        "text": body,
                        "deleted": s is None,
                        "path": str(p),
                    }
                )
                continue
            elif s is not None and (
                title != x["title"]
                or body != (x.get("text") or "")
                or frontmatter != (x.get("frontmatter") or "")
            ):
                nx = dict(x, title=title, text=body, frontmatter=frontmatter)
                x = add(db, nx)
        docs[k] = x
        if x.get("deleted"):
            if s is not None:
                dest = VAULT / ".trash" / (uid() + "-" + p.name)
                dest.parent.mkdir(exist_ok=True)
                if not under(dest):
                    raise ValueError("路径越界")
                p.replace(dest)
            db.execute("delete from files where id=?", (k,))
            db.execute("delete from sync_context where id=?", (k,))
            continue
        active[k] = (x, p, s)
    paths = {}
    for k, (x, p, s) in active.items():
        new = encode(x, docs, targets)
        if new != s:
            if (read(p) if p.exists() else None) != s:
                raise ValueError("文件正在编辑，请重试")
            write(p, new)
            changed += 1
            s = new
        track(k, p, s, x["rev"], digest(_context_tail(new)))
        paths[k] = p
    groups = {"首页": [], "05-待重新关联/待确认": []}
    for k, p in paths.items():
        x = docs[k]
        ref = (
            "[["
            + p.relative_to(VAULT).with_suffix("").as_posix()
            + "|"
            + x["title"]
            + "]]"
        )
        groups["首页"].append(ref)
        if x.get("chapter"):
            groups.setdefault(
                "01-原文摘录/"
                + safe(x["book"])
                + "/"
                + safe(x["chapterTitle"])
                + "-"
                + x["chapter"],
                [],
            ).append(ref + "\n\n> " + x.get("quote", "").replace("\n", "\n> "))
        for tag in sorted(tags(x)):
            groups.setdefault("04-标签索引/" + safe(tag), []).append(ref)
        if x.get("pending"):
            groups["05-待重新关联/待确认"].append(ref)
    for key in generated:
        groups.setdefault(Path(key).with_suffix("").as_posix(), [])
    for name, lines in groups.items():
        p = VAULT / (name + ".md")
        key = str(p.relative_to(VAULT))
        if not under(p):
            raise ValueError("路径越界")
        new = "# " + p.stem + "\n\n" + "\n\n".join(lines) + "\n"
        if p.exists():
            old = read(p)
            if old == new:
                continue
            if digest(old) != generated.get(key):
                issues.append("索引已被修改，跳过 " + key)
                continue
        write(p, new)
        changed += 1
        db.execute("insert or replace into generated values(?,?)", (key, digest(new)))
    return {"changed": changed, "conflicts": conflicts, "issues": issues}


_last_sync = None


def sync_stamp(db):
    seq = db.execute("select coalesce(max(seq),0) from versions").fetchone()[0]
    return (
        EPOCH,
        seq,
        tuple(
            sorted(
                (str(p), p.stat().st_mtime_ns, p.stat().st_size)
                for p in VAULT.rglob("*.md")
                if not any(c.startswith(".") for c in p.relative_to(VAULT).parts)
            )
        ),
    )


def api(a):
    global EPOCH, _last_sync
    op = a["op"]
    if op == "state_set":
        mode = a.get("mode")
        return state_set(a.get("patch"), "replace" if mode is None else mode)
    if op == "repo":
        return imports.stage_repo(a["url"])
    if op in ("import", "update", "metadata", "archive"):
        with closing(sqlite3.connect(DB)) as db, db:
            return imports.save_book(db, a, add, backup)
    if op == "search":
        with closing(sqlite3.connect(DB)) as db:
            return library.query(ROOT, a, db, imports.catalog(db))
    if op == "chapters":
        _, bodies, _ = library.library(ROOT)
        result = {k: bodies[k] for k in a["ids"] if k in bodies}
        with closing(sqlite3.connect(DB)) as db:
            for k in a["ids"]:
                if k not in result:
                    row = db.execute(
                        "select body from chapters where id=?", (k,)
                    ).fetchone()
                    if row:
                        result[k] = row[0]
        return result
    if op in ("verify", "restore"):
        p = config() / a["name"]
        if p.parent != config() or p.suffix != ".db" or not p.is_file():
            raise ValueError("无效备份")
        verify(p)
        if op == "restore":
            backup("before-restore-" + str(time.time_ns()))
            with closing(sqlite3.connect(p)) as src, closing(sqlite3.connect(DB)) as dst:
                src.backup(dst)
            with closing(sqlite3.connect(DB)) as dst, dst:
                imports.init(dst)
                dst.execute("update files set rev=-1")
            upgrade_db()
            EPOCH = uuid.uuid4().hex
    if op == "portable":
        name = "portable-" + str(time.time_ns())
        snap = config() / backup(name)
        dst = snap.with_suffix(".zip")
        with zipfile.ZipFile(dst, "x", zipfile.ZIP_DEFLATED) as z:
            z.write(snap, "data/ismism.db")
            for f in [
                ROOT / "template.html",
                ROOT / "启动阅读器.bat",
                ROOT / "使用说明.md",
                APP / "server.py",
                APP / "library.py",
                APP / "imports.py",
                *(
                    p
                    for p in (APP / "python_lib").rglob("*")
                    if "__pycache__" not in p.parts
                ),
                *APP.glob("modules/*.js"),
                APP / "reader.js",
                APP / "reader.css",
                *APP.glob("vendor/*"),
                *ROOT.glob("ismism-*/*.html"),
            ]:
                if f.is_file():
                    z.write(f, f.relative_to(ROOT))
            for f in VAULT.rglob("*"):
                if (
                    f.is_file()
                    and under(f)
                    and not f.resolve().is_relative_to(config().resolve())
                ):
                    z.write(f, Path("vault") / f.relative_to(VAULT))
        with zipfile.ZipFile(dst) as z:
            if z.testzip():
                raise ValueError("压缩包校验失败")
        return {"path": str(dst)}
    if op == "backup":
        backup("manual-" + datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
    if op == "path":
        p = Path(a["path"])
        if not p.is_absolute():
            raise ValueError("请使用绝对路径")
        p.mkdir(parents=True, exist_ok=True)
        write(DATA / "backup-path.txt", str(p))
        backup("manual-" + str(time.time_ns()))
    if op in ("list", "backup", "path", "verify"):
        return {
            "path": str(config()),
            "files": [
                p.name
                for p in sorted(config().glob("*.db"), key=lambda p: -p.stat().st_mtime)
            ],
            "vault": str(VAULT),
        }
    with closing(sqlite3.connect(DB)) as db, db:
        extra = {}
        if op == "save":
            db.execute("BEGIN IMMEDIATE")
            docs = latest(db)
            validate_layers(docs, a["items"])
            for x in a["items"]:
                old = docs.get(x.get("id"), {})
                if x["kind"] == "note" and any(
                    docs.get(l, {}).get("locked")
                    for l in [old.get("layer"), x.get("layer")]
                ):
                    raise ValueError("请先解锁图层")
                y = add(db, x)
                docs[y["id"]] = y
                extra["saved"] = y["id"]
        if op == "sync":
            stamp = sync_stamp(db)
            if a.get("automatic") and stamp == _last_sync:
                extra = dict(changed=0, issues=[], conflicts=[])
            else:
                extra = sync(db, a.get("decision", {}))
                _last_sync = (
                    stamp
                    if not extra["issues"]
                    and not extra["conflicts"]
                    and sync_stamp(db) == stamp
                    else None
                )
        if op == "save" or op == "sync" and _last_sync is None:
            if op == "sync":
                docs = latest(db)
            names = {x["title"] for x in docs.values() if x["kind"] == "concept"}
            candidates = a["items"] if op == "save" else docs.values()
            for x in candidates:
                if not x.get("deleted"):
                    for name in concepts(x) - names:
                        add(db, {"kind": "concept", "title": name, "text": ""})
                        names.add(name)
        cursor = db.execute("select coalesce(max(seq),0) from versions").fetchone()[0]
        start = int(a.get("since", 0)) if a.get("epoch") == EPOCH else 0
        if not 0 <= start <= cursor:
            start = 0
        return dict(
            cursor=cursor,
            epoch=EPOCH,
            reset=start == 0,
            history=[
                json.loads(s)
                for (s,) in db.execute(
                    "select doc from versions where seq>? order by seq", (start,)
                )
            ],
            state=read_state(db),
            **extra,
        )


def page():
    template = (ROOT / "template.html").read_text("utf8")
    with closing(sqlite3.connect(DB)) as db:
        books = [
            dict(x, series="主义主义", category="哲学", order=i + 1)
            for i, x in enumerate(library.library(ROOT)[0])
        ] + imports.catalog(db)
    return (
        template.split("function shelf(){")[0]
        .replace("${books[c.v].name}", "${esc(books[c.v].name)}")
        .replace("${c.title}", "${esc(c.title)}")
        .replace("/*BOOKS*/", dump(books).replace("<", "\\u003c"))
        + """</script><link rel="stylesheet" href="/reader.css"><script src="/bundle.js"></script><script>boot()</script></html>"""
    ).encode()


class ReaderHTTPServer(ThreadingHTTPServer):
    request_queue_size = 48


# Only independent catalog and chapter reads may overlap writes.
write_lock = threading.RLock()

SCRIPTS = [APP / "vendor/markdown-it.min.js", APP / "reader.js"] + [
    APP / "modules" / (name + ".js")
    for name in (
        "navigation",
        "knowledge",
        "experience",
        "statistics",
        "layers",
        "highlights",
        "history",
        "books",
    )
]


@lru_cache(maxsize=8)
def asset_bytes(stamps, compressed):
    data = b"\n;\n".join(p.read_bytes() for p, _, _ in stamps)
    return gzip.compress(data, compresslevel=3) if compressed else data


class Handler(BaseHTTPRequestHandler):
    timeout = 12

    def asset(self, f):
        files = SCRIPTS if f is None else [f]
        stamps = tuple(
            (p, info.st_mtime_ns, info.st_size) for p in files if (info := p.stat())
        )
        compressed = "gzip" in self.headers.get("Accept-Encoding", "")
        etag = (
            '"' + hashlib.sha256(repr((stamps, compressed)).encode()).hexdigest() + '"'
        )
        cached = self.headers.get("If-None-Match") == etag
        body = b"" if cached else asset_bytes(stamps, compressed)
        self.send_response(304 if cached else 200)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "private, no-cache")
        self.send_header("Vary", "Accept-Encoding")
        if not cached:
            if compressed:
                self.send_header("Content-Encoding", "gzip")
            self.send_header(
                "Content-Type",
                ("text/css" if f and f.suffix == ".css" else "application/javascript")
                + "; charset=utf-8",
            )
            self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def send(self, body, kind="application/json", code=200):
        self.send_response(code)
        self.send_header("Content-Type", kind + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.headers.get("Host") != HOST:
            return self.send_error(403)
        path = unquote(self.path.split("?")[0])
        if path.startswith("/cover/"):
            with closing(sqlite3.connect(DB)) as db:
                row = db.execute(
                    "select cover from books where id=?", (path[7:],)
                ).fetchone()
                if row and row[0]:
                    header, blob = row[0].split(",", 1)
                    return self.send(base64.b64decode(blob), header.split(";")[0][5:])
            return self.send_error(404)
        if path == "/bundle.js":
            return self.asset(None)
        if path == "/":
            return self.send(page(), "text/html")
        if path == "/favicon.ico":
            return self.send(b"", "image/x-icon", 204)
        if path == "/health":
            return self.send(b"ismism-reader", "text/plain")
        if path == "/reader.css":
            return self.asset(APP / "reader.css")
        for f in [
            APP / "reader.js",
            APP / "reader.css",
            *APP.glob("vendor/*.js"),
            *APP.glob("modules/*.js"),
            *ROOT.glob("ismism-*/*.html"),
        ]:
            if path == "/" + (
                f.relative_to(ROOT).as_posix() if f.suffix == ".html" else f.name
            ):
                if f.suffix in (".js", ".css"):
                    return self.asset(f)
                return self.send(
                    f.read_bytes(),
                    {
                        ".js": "application/javascript",
                        ".css": "text/css",
                        ".html": "text/html",
                    }[f.suffix],
                )
        self.send_error(404)

    def do_POST(self):
        if (
            self.path != "/api"
            or self.headers.get("Origin") != BASE
            or self.headers.get("Host") != HOST
            or self.headers.get("Content-Type") != "application/json"
        ):
            return self.send_error(403)
        try:
            length = int(self.headers["Content-Length"])
            if not 0 < length < 96 * 1024 * 1024:
                raise ValueError("请求过大，单次导入请控制在 64 MB 内")
            args = json.loads(self.rfile.read(length))
            if args.get("op") in ("search", "chapters"):
                data = api(args)
            else:
                with write_lock:
                    data = api(args)
            self.send(dump(data).encode())
        except (
            ValueError,
            TypeError,
            KeyError,
            OSError,
            sqlite3.Error,
            zipfile.BadZipFile,
        ) as e:
            self.send(dump({"error": str(e)}).encode(), code=400)


if __name__ == "__main__":
    import urllib.request

    try:
        server = ReaderHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:
        if urllib.request.urlopen(BASE + "/health").read() == b"ismism-reader":
            webbrowser.open(BASE)
        else:
            raise
    else:
        init()
        server.timeout = 2
        if not os.getenv("ISM_HOME"):
            threading.Thread(target=webbrowser.open, args=(BASE,), daemon=True).start()
        last = time.time()
        while True:
            server.handle_request()
            if time.time() - last > 1800:
                try:
                    with write_lock:
                        scheduled()
                except (
                    ValueError,
                    TypeError,
                    KeyError,
                    OSError,
                    sqlite3.Error,
                    zipfile.BadZipFile,
                ) as e:
                    print(e)
                last = time.time()
