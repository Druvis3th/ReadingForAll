"""In-memory chapter catalog. Rebuild when manifest or source file metadata changes."""

from functools import lru_cache
import hashlib, re, html, json, sqlite3


def load_manifest(root):
    manifest_path = root / "books" / "manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"缺少内置书目清单：{manifest_path}")
    data = json.loads(manifest_path.read_text("utf8"))
    if not isinstance(data.get("books"), list) or not data["books"]:
        raise ValueError("books/manifest.json 缺少有效的 books 列表")
    return data


def series_meta(root):
    data = load_manifest(root)
    series = data.get("series") or "红色经典"
    default_scope = data.get("defaultScope") or "ismism"
    aliases = set(data.get("legacySeriesAliases") or [])
    aliases.update({default_scope, series, "ismism", "主义主义"})
    return {
        "series": series,
        "category": data.get("category") or "马克思主义与革命文献",
        "defaultScope": default_scope,
        "legacySeriesAliases": sorted(aliases),
    }


def library(root):
    manifest_path = root / "books" / "manifest.json"
    manifest = load_manifest(root)
    m_stat = manifest_path.stat()
    entries = []
    for entry in manifest["books"]:
        p = root / entry["file"]
        st = p.stat()
        entries.append((p, st.st_mtime_ns, st.st_size))
    return parse(root, m_stat.st_mtime_ns, m_stat.st_size, tuple(entries))


@lru_cache(maxsize=1)
def parse(root, _manifest_mtime_ns, _manifest_size, files):
    manifest = load_manifest(root)
    series = manifest.get("series") or "红色经典"
    category = manifest.get("category") or "马克思主义与革命文献"
    books = []
    bodies = {}
    texts = {}
    for i, (entry, (p, _, _)) in enumerate(zip(manifest["books"], files)):
        raw_bytes = p.read_bytes()
        expected_sha = str(entry.get("htmlSha256") or "").strip().upper()
        if not re.fullmatch(r"[0-9A-F]{64}", expected_sha):
            raise ValueError(f"内置书目缺少有效的 htmlSha256 摘要：{entry['file']}")
        actual_sha = hashlib.sha256(raw_bytes).hexdigest().upper()
        if actual_sha != expected_sha:
            raise ValueError(f"内置书目校验失败：{entry['file']} 摘要不匹配")
        s = raw_bytes.decode("utf8")
        chapters = []
        for body in re.split(
            '(?=<section id="chap-)', s[: s.rindex("</section>") + 10]
        )[1:]:
            key, title = re.search(
                '<h1 id="([^"]+)" class="chapter-title">(.+?)</h1>', body
            ).groups()
            if key in bodies:
                raise ValueError("重复章节 " + key)
            bodies[key] = body
            texts[key] = html.unescape(re.sub("<[^>]+>", "", body))
            chapters.append(dict(id=key, title=title))
        if not chapters or len(chapters) != s.count('class="chapter-title"'):
            raise ValueError(p)
        books.append(
            dict(
                slug=entry["slug"],
                file=p.relative_to(root).as_posix(),
                chapters=chapters,
                name=entry["name"],
                label=entry["label"],
                author=entry.get("author", ""),
                series=series,
                category=category,
                order=i + 1,
            )
        )
    return books, bodies, texts


def query(root, request, db):
    books, _, texts = library(root)
    q = request["q"].strip()[:160]
    if not q:
        return dict(hits=[], total=0, counts={})
    pattern = re.compile(re.escape(q), re.I)
    offset = max(0, int(request.get("offset", 0)))
    # str.count/find avoid per-match objects for common Chinese and ASCII terms.
    literal = all(c.lower() == c.upper() and ord(c) > 127 for c in q)
    ascii_ci = not literal and q.isascii()
    q_lower = q.lower() if ascii_ci else ""
    has_fold_alias = ascii_ci and ("i" in q_lower or "k" in q_lower or "s" in q_lower)
    permitted = set(request["ids"]) if request.get("ids") is not None else None
    allowed_books = set(request["books"]) if request.get("books") is not None else None
    want_book = request.get("bookId") or ""
    want_vol = request.get("volume", "")
    hits = []
    total = 0
    counts = {}

    def scan(vol, key, s):
        nonlocal total
        if permitted is not None and key not in permitted:
            return
        if literal:
            count = s.count(q)
            if count and len(hits) < 60 and total + count > offset:
                at = 0
                for n in range(count):
                    if len(hits) >= 60:
                        break
                    pos = s.find(q, at)
                    at = pos + len(q)
                    if total + n >= offset:
                        hits.append(
                            dict(id=key, n=n, snippet=s[max(0, pos - 32) : at + 52])
                        )
        elif ascii_ci and "\u0130" not in s and (
            not has_fold_alias
            or ("\u0131" not in s and "\u017f" not in s and "\u212a" not in s)
        ):
            # U+0130 is the only Unicode char whose .lower() changes length;
            # U+0131 (ı), U+017F (ſ), and U+212A (K) are the non-ASCII re.I aliases for ASCII.
            low = s.lower()
            count = low.count(q_lower)
            if count and len(hits) < 60 and total + count > offset:
                at = 0
                for n in range(count):
                    if len(hits) >= 60:
                        break
                    pos = low.find(q_lower, at)
                    at = pos + len(q_lower)
                    if total + n >= offset:
                        hits.append(
                            dict(id=key, n=n, snippet=s[max(0, pos - 32) : at + 52])
                        )
        else:
            count = 0
            for n, m in enumerate(pattern.finditer(s)):
                if offset <= total + n < offset + 60:
                    hits.append(
                        dict(
                            id=key,
                            n=n,
                            snippet=s[max(0, m.start() - 32) : m.end() + 52],
                        )
                    )
                count += 1
        if count:
            total += count
            counts[vol] = counts.get(vol, 0) + count

    for i, b in enumerate(books):
        if b.get("archived"):
            continue
        if want_book and want_book != b["slug"]:
            continue
        if allowed_books is not None and b["slug"] not in allowed_books:
            continue
        if want_vol not in ("", str(i)):
            continue
        for c in b["chapters"]:
            scan(i, c["id"], texts[c["id"]])

    # Search needs book identity and ordering, not every chapter title or cover.
    # Old SQLite builds may not have the JSON extension.
    has_json = True
    try:
        rows = db.execute("select id, json_extract(meta, '$.archived') from books order by rowid")
        extra = [(key, bool(archived)) for key, archived in rows]
    except sqlite3.OperationalError as e:
        if "no such function: json_extract" not in str(e):
            raise
        has_json = False
        extra = [
            (key, bool(json.loads(meta).get("archived")))
            for key, meta in db.execute("select id,meta from books order by rowid")
        ]
    selected = []
    for offset_idx, (slug, archived) in enumerate(extra):
        vol = len(books) + offset_idx
        if archived:
            continue
        if want_book and want_book != slug:
            continue
        if allowed_books is not None and slug not in allowed_books:
            continue
        if want_vol not in ("", str(vol)):
            continue
        selected.append((vol, slug))

    if len(selected) == 1:
        vol, slug = selected[0]
        for key, s in db.execute(
            "select id,plain from chapters where book=? order by ord", (slug,)
        ):
            scan(vol, key, s)
    elif selected:
        vol_by_book = {slug: vol for vol, slug in selected}
        sql = (
            "select c.book,c.id,c.plain from chapters c join books b on b.id=c.book "
            + ("where coalesce(json_extract(b.meta,'$.archived'),0)!=1 " if has_json else "")
            + "order by b.rowid,c.ord"
        )
        for slug, key, s in db.execute(sql):
            vol = vol_by_book.get(slug)
            if vol is not None:
                scan(vol, key, s)
    return dict(hits=hits, total=total, counts=counts)
