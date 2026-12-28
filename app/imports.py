"""Local book ingestion. Imported markup is rebuilt with a small, passive tag set."""

import subprocess, tempfile, shutil, os
import base64, hashlib, html, io, json, posixpath, re, sys, uuid, zipfile, time
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request
from urllib.error import URLError
import xml.etree.ElementTree as ET
from collections import Counter

sys.path.insert(0, str(Path(__file__).parent / "python_lib"))
try:
    import mistune
except ModuleNotFoundError as error:
    if error.name != "mistune":
        raise
    raise ModuleNotFoundError(
        "缺少 Markdown 解析依赖。请在项目根目录运行 python -m pip install -r requirements.txt --target app/python_lib"
    ) from error

LIMIT = 64 * 1024 * 1024
EXT = {".html", ".htm", ".xhtml", ".md", ".markdown", ".txt", ".epub"}


def uid():
    return uuid.uuid4().hex


def sha(b):
    return hashlib.sha256(b).hexdigest()


def ext(p):
    return PurePosixPath(p).suffix.lower()


def natural(s):
    return [
        (0, int(a)) if a.isdigit() and len(a) < 15 else (1, a.casefold())
        for a in re.split(r"(\d+)", s)
    ]


def decode(b):
    for enc in (["utf-16"] if b.startswith((b"\xff\xfe", b"\xfe\xff")) else []) + [
        "utf-8-sig",
        "gb18030",
        "big5",
    ]:
        try:
            return b.decode(enc)
        except UnicodeError:
            pass
    raise ValueError("文件编码无法识别，请另存为 UTF-8")


def unpack(b):
    if len(b) > LIMIT:
        raise ValueError("压缩文件超过 64 MB")
    try:
        f = zipfile.ZipFile(io.BytesIO(b))
        if (
            len(f.infolist()) > 8000
            or sum(x.file_size for x in f.infolist()) > 160 * 1024 * 1024
        ):
            raise ValueError("压缩包内容过大")
        return f
    except zipfile.BadZipFile as e:
        raise ValueError("不是有效的 EPUB 或 ZIP") from e


def raster(data):
    if not data or len(data) > 3 * 1024 * 1024:
        return ""
    for sig, t in [
        (b"\x89PNG\r\n\x1a\n", "png"),
        (b"\xff\xd8\xff", "jpeg"),
        (b"GIF8", "gif"),
        (b"RIFF", "webp"),
    ]:
        if data.startswith(sig):
            return "data:image/" + t + ";base64," + base64.b64encode(data).decode()
    return ""


def plain(s):
    return html.unescape(re.sub(r"<[^>]*>", "", s)).strip()


def inline_data_image(used_ref, limit=40 * 1024 * 1024):
    def resolve(src):
        src = (src or "").strip()
        m = re.match(
            r"^data:image/(?:png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/=\s]+)$",
            src,
            re.I,
        )
        if not m or used_ref[0] > limit:
            return ""
        try:
            raw = base64.b64decode(m[1], validate=False)
        except (ValueError, TypeError):
            return ""
        val = raster(raw)
        if not val or used_ref[0] + len(val) > limit:
            return ""
        used_ref[0] += len(val)
        return val

    return resolve


def _norm_heading(s):
    return " ".join(s.split()).casefold()


def _base_heading(s):
    s = re.sub(r"[（(][^）)]{1,80}[）)]", "", s)
    return _norm_heading(s)


def _heading_matches(a, b):
    na, nb = _norm_heading(a), _norm_heading(b)
    if not na or not nb:
        return False
    if na == nb:
        return True
    ba, bb = _base_heading(a), _base_heading(b)
    return bool(ba and bb and (ba == bb or ba == nb or na == bb))


def _strip_leading_dup_heading(content, title):
    m = re.search(r"<h([1-3])>(.*?)</h\1>", content, re.S)
    if m and _heading_matches(plain(m[2]), title):
        before = content[: m.start()]
        if not re.search(r"<(?:p|ul|ol|pre|table|blockquote|img)\b", before, re.I):
            return (before + content[m.end() :]).strip()
    return content


def _make_chapter(name, content, source, fallback):
    name = " ".join((name or fallback).split())[:240]
    body = (
        '<section class="chapter-section"><h1 class="chapter-title">'
        + html.escape(name)
        + "</h1>\n"
        + content
        + "</section>"
    )
    return dict(
        title=name,
        source=source,
        body=body,
        text=plain(body),
        checksum=sha(body.encode()),
    )


class Clean(HTMLParser):
    allowed = set(
        "h1 h2 h3 h4 h5 h6 p ul ol li em strong b i u s sup sub table tbody thead tr td th pre code blockquote br hr small figure figcaption".split()
    )
    ignore = set(
        "script style iframe object head nav aside footer template noscript form audio video".split()
    )
    void = set("area base br col embed hr img input link meta param source track wbr".split())

    def __init__(self, images=None):
        super().__init__()
        self.muted = []
        self.items = []
        self.images = images
        self.ids = set()

    def _should_ignore(self, tag, d):
        if tag in self.ignore:
            return True
        if "hidden" in d:
            return True
        cls = set((d.get("class") or "").lower().split())
        el_id = (d.get("id") or "").lower()
        if el_id == "search-empty":
            return True
        if tag == "header" and "web-topbar" in cls:
            return True
        if tag in ("h1", "h2", "h3") and cls & {"brand-title", "site-title", "nav-title"}:
            return True
        return False

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if self.muted:
            if tag not in self.void:
                self.muted.append(tag)
            return
        if self._should_ignore(tag, d):
            if tag not in self.void:
                self.muted.append(tag)
            return
        if tag in ("img", "image") and self.images:
            url = self.images(
                d.get("src") or d.get("xlink:href") or d.get("href") or ""
            )
            if url:
                self.items.append('<img loading="lazy" src="' + url + '">')
        elif tag in self.allowed:
            self.items.append('<p class="body-p">' if tag == "p" else "<" + tag + ">")
        elif tag in ("div", "section", "article"):
            self.items.append("\n")

    def handle_startendtag(self, tag, attrs):
        d = dict(attrs)
        if self.muted or self._should_ignore(tag, d):
            return
        if tag in ("img", "image") and self.images:
            url = self.images(
                d.get("src") or d.get("xlink:href") or d.get("href") or ""
            )
            if url:
                self.items.append('<img loading="lazy" src="' + url + '">')
        elif tag in ("br", "hr"):
            self.items.append("<" + tag + ">")

    def handle_endtag(self, tag):
        if self.muted:
            if tag == self.muted[-1]:
                self.muted.pop()
            return
        if tag in self.allowed and tag not in ("br", "hr"):
            self.items.append("</" + tag + ">")
        if tag in ("div", "section", "article", "p", "li", "tr", "br"):
            self.items.append("\n")

    def handle_data(self, data):
        if not self.muted:
            self.items.append(html.escape(data.replace("\x00", ""), quote=False))


class HtmlStructureParser(Clean):
    chapter_title_classes = {"chapter-title", "chap-title", "article-title", "entry-title", "post-title"}

    def __init__(self, images=None):
        super().__init__(images)
        self.preamble = []
        self.containers = []
        self._container = None
        self._container_depth = 0
        self._explicit_heading_tag = None
        self._explicit_heading_buf = None
        self._in_explicit_split = None
        self._explicit_split_buf = None

    def _target(self):
        return self._container["items"] if self._container is not None else self.preamble

    def _is_chapter_container(self, tag, d):
        if tag == "article":
            return True
        if tag == "section":
            cls = (d.get("class") or "").lower()
            el_id = (d.get("id") or "").lower()
            if re.search(r"\b(?:chapter|chap|book-chapter|part)\b", cls):
                return True
            if re.match(r"^(?:chap|chapter|ch)-", el_id):
                return True
        return False

    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if self.muted:
            if tag not in self.void:
                self.muted.append(tag)
            return
        if self._should_ignore(tag, d):
            if tag not in self.void:
                self.muted.append(tag)
            return
        if self._container is None and self._is_chapter_container(tag, d):
            self._container = dict(
                tag=tag,
                hint=(d.get("data-title") or d.get("aria-label") or "").strip(),
                title="",
                items=[],
            )
            self._container_depth = 1
            return
        if self._container is not None:
            if tag not in self.void:
                self._container_depth += 1
        cls = set((d.get("class") or "").lower().split())
        if tag in ("h1", "h2", "h3") and (cls & self.chapter_title_classes):
            if self._container is not None and not self._container["title"]:
                self._explicit_heading_tag = tag
                self._explicit_heading_buf = []
                return
            if self._container is None:
                self._in_explicit_split = tag
                self._explicit_split_buf = []
                return
        if self._explicit_heading_tag or self._in_explicit_split:
            return
        target = self._target()
        if tag in ("img", "image") and self.images:
            url = self.images(
                d.get("src") or d.get("xlink:href") or d.get("href") or ""
            )
            if url:
                target.append('<img loading="lazy" src="' + url + '">')
        elif tag in self.allowed:
            target.append('<p class="body-p">' if tag == "p" else "<" + tag + ">")
        elif tag in ("div", "section", "article"):
            target.append("\n")

    def handle_startendtag(self, tag, attrs):
        d = dict(attrs)
        if self.muted or self._should_ignore(tag, d):
            return
        if self._explicit_heading_tag or self._in_explicit_split:
            return
        target = self._target()
        if tag in ("img", "image") and self.images:
            url = self.images(
                d.get("src") or d.get("xlink:href") or d.get("href") or ""
            )
            if url:
                target.append('<img loading="lazy" src="' + url + '">')
        elif tag in ("br", "hr"):
            target.append("<" + tag + ">")

    def handle_endtag(self, tag):
        if self.muted:
            if tag == self.muted[-1]:
                self.muted.pop()
            return
        if self._explicit_heading_tag:
            if tag == self._explicit_heading_tag:
                self._container["title"] = plain("".join(self._explicit_heading_buf))
                self._explicit_heading_tag = None
                self._explicit_heading_buf = None
            if self._container is not None and tag not in self.void:
                self._container_depth -= 1
                if self._container_depth <= 0:
                    self.containers.append(self._container)
                    self._container = None
            return
        if self._in_explicit_split:
            if tag == self._in_explicit_split:
                title = plain("".join(self._explicit_split_buf))
                self.preamble.append(
                    f"<!--CHAPTER_SPLIT:{html.escape(title)}-->"
                )
                self._in_explicit_split = None
                self._explicit_split_buf = None
            return
        if self._container is not None:
            if tag not in self.void:
                self._container_depth -= 1
                if self._container_depth <= 0:
                    self.containers.append(self._container)
                    self._container = None
                    return
        target = self._target()
        if tag in self.allowed and tag not in ("br", "hr"):
            target.append("</" + tag + ">")
        if tag in ("div", "section", "article", "p", "li", "tr", "br"):
            target.append("\n")

    def handle_data(self, data):
        if self.muted:
            return
        text = html.escape(data.replace("\x00", ""), quote=False)
        if self._explicit_heading_buf is not None:
            self._explicit_heading_buf.append(text)
        elif self._explicit_split_buf is not None:
            self._explicit_split_buf.append(text)
        else:
            self._target().append(text)


def html_sections(raw, source, fallback, images=None, single_chapter=False):
    if single_chapter:
        parser = Clean(images)
        parser.feed(raw)
        parser.close()
        s = "".join(parser.items).strip()
        if not plain(s) and "<img" not in s:
            return []
        m = re.match(r"^\s*<h([1-3])>(.*?)</h\1>\s*", s, re.S)
        name = plain(m[2]) if m and plain(m[2]) else fallback
        content = s[m.end() :].lstrip() if m and _heading_matches(plain(m[2]), name) else _strip_leading_dup_heading(s, name)
        return [_make_chapter(name, content, source, fallback)]

    parser = HtmlStructureParser(images)
    parser.feed(raw)
    parser.close()
    valid_containers = [
        c
        for c in parser.containers
        if plain("".join(c["items"])) or "<img" in "".join(c["items"])
    ]
    if len(valid_containers) >= 2:
        out = []
        pre = "".join(parser.preamble).strip()
        if plain(pre) or "<img" in pre:
            m = re.search(r"<h([1-3])>(.*?)</h\1>", pre, re.S)
            if m and plain(m[2]):
                pre_title = plain(m[2])
                pre_body = (pre[: m.start()] + pre[m.end() :]).strip()
            else:
                pre_title = fallback
                pre_body = pre
            if plain(pre_body) or "<img" in pre_body:
                out.append(_make_chapter(pre_title, pre_body, source, fallback))
        for idx, c in enumerate(valid_containers, 1):
            body = "".join(c["items"]).strip()
            title = c["title"]
            if not title:
                m = re.search(r"<h([1-3])>(.*?)</h\1>", body, re.S)
                if m and plain(m[2]):
                    title = plain(m[2])
                    body = (body[: m.start()] + body[m.end() :]).strip()
                else:
                    title = c["hint"] or f"{fallback} {idx}"
            body = _strip_leading_dup_heading(body, title)
            out.append(_make_chapter(title, body, source, fallback))
        return out

    # Explicit chapter-title headings without multi-article wrapper
    joined = "".join(parser.preamble).strip()
    splits = list(re.finditer(r"<!--CHAPTER_SPLIT:(.*?)-->", joined, re.S))
    if len(splits) >= 2:
        out = []
        pre = joined[: splits[0].start()].strip()
        if plain(pre) or "<img" in pre:
            m = re.search(r"<h([1-3])>(.*?)</h\1>", pre, re.S)
            pre_title = plain(m[2]) if m and plain(m[2]) else fallback
            pre_body = (pre[: m.start()] + pre[m.end() :]).strip() if m and plain(m[2]) else pre
            if plain(pre_body) or "<img" in pre_body:
                out.append(_make_chapter(pre_title, pre_body, source, fallback))
        for i, sp in enumerate(splits):
            stop = splits[i + 1].start() if i + 1 < len(splits) else len(joined)
            title = html.unescape(sp[1]).strip() or fallback
            content = _strip_leading_dup_heading(joined[sp.end() : stop].strip(), title)
            if plain(content) or "<img" in content:
                out.append(_make_chapter(title, content, source, fallback))
        if out:
            return out

    # Conservative heading fallback for plain HTML: never promote h2 when a single h1 exists
    parser2 = Clean(images)
    parser2.feed(raw)
    parser2.close()
    s = "".join(parser2.items).strip()
    if not plain(s) and "<img" not in s:
        return []
    heads = list(re.finditer(r"<h([1-3])>(.*?)</h\1>", s, re.S))
    level = min((int(m[1]) for m in heads), default=1)
    top = [m for m in heads if int(m[1]) == level]
    if len(top) <= 1:
        if len(top) == 1 and plain(top[0][2]):
            title = plain(top[0][2])
            before = s[: top[0].start()].strip()
            after = _strip_leading_dup_heading(s[top[0].end() :].strip(), title)
            content = (before + "\n" + after).strip() if (plain(before) or "<img" in before) else after
            return [_make_chapter(title, content, source, fallback)]
        return [_make_chapter(fallback, s, source, fallback)]
    points = [(m.start(), m.end(), plain(m[2])) for m in top]
    if plain(s[: points[0][0]]) or "<img" in s[: points[0][0]]:
        points.insert(0, (0, 0, fallback))
    else:
        points[0] = (0, points[0][1], points[0][2])
    out = []
    for i, (start, end, name) in enumerate(points):
        stop = points[i + 1][0] if i + 1 < len(points) else len(s)
        content = _strip_leading_dup_heading(s[end:stop].strip(), name or fallback)
        if not plain(content) and "<img" not in content:
            continue
        out.append(_make_chapter(name, content, source, fallback))
    return out or [_make_chapter(fallback, s, source, fallback)]


def sections(raw, source, fallback, images=None):
    parser = Clean(images)
    parser.feed(raw)
    parser.close()
    s = "".join(parser.items).strip()
    heads = list(re.finditer(r"<h([1-3])>(.*?)</h\1>", s, re.S))
    level = min((int(m[1]) for m in heads), default=1)
    top = [m for m in heads if int(m[1]) == level]
    if len(top) <= 1 and sum(int(m[1]) == level + 1 for m in heads) > 1:
        top = [m for m in heads if int(m[1]) <= level + 1]
    points = [(m.start(), m.end(), plain(m[2])) for m in top]
    if not points or plain(s[: points[0][0]]):
        points.insert(0, (0, 0, fallback))
    else:
        points[0] = (0, points[0][1], points[0][2])
    out = []
    for i, (start, end, name) in enumerate(points):
        stop = points[i + 1][0] if i + 1 < len(points) else len(s)
        content = s[end:stop].strip()
        if not plain(content) and end == start and "<img" not in content:
            continue
        out.append(_make_chapter(name, content, source, fallback))
    return out


def xml(b):
    if len(b) > 6 * 1024 * 1024 or b"<!ENTITY" in b.upper():
        raise ValueError("电子书目录 XML 内容异常")
    return ET.fromstring(b)


def relative(path, href):
    return posixpath.normpath(
        posixpath.join(posixpath.dirname(path), unquote(href.split("#")[0]))
    )


def epub_target(path, href):
    try:
        url = urlsplit(href)
        target = unquote(url.path, errors="strict")
        anchor = unquote(url.fragment, errors="strict")
    except (UnicodeError, ValueError):
        return None
    if url.scheme or url.netloc or "?" in href.split("#", 1)[0] or target.startswith("/"):
        return None
    target = posixpath.normpath(posixpath.join(posixpath.dirname(path), target)) if target else path
    if target in (".", "..") or target.startswith("../") or "\\" in target:
        return None
    return target, anchor


class EpubContent(Clean):
    allowed = Clean.allowed | set("a aside caption col colgroup dl dt dd div ruby rt rp span tfoot section article hgroup header footer".split())
    ignore = Clean.ignore - {"aside", "footer"} | {"svg", "math", "select", "button"}
    void = {"br", "hr", "col"}

    def __init__(self, image, link):
        super().__init__(image)
        self.link = link
        self.targets = []
        self.open_tags = []
        self.rules = {}

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag != "img":
            self.handle_endtag(tag)

    def handle_starttag(self, tag, attrs):
        if tag == "image" and self.muted == ["svg"]:
            d = dict(attrs)
            self.append_image(d.get("href") or d.get("xlink:href") or "", "", {})
            return
        if tag in self.ignore or self.muted:
            super().handle_starttag(tag, attrs)
            return
        d = dict(attrs)
        if tag not in self.allowed and tag != "img":
            return
        props = {}
        selectors = [tag]
        for name in (d.get("class") or "").split():
            selectors.extend(("."+name,tag+"."+name))
        style = ";".join([self.rules.get(s,"") for s in selectors]+[d.get("style") or ""]) if self.rules else d.get("style") or ""
        style = style.strip(";")
        if d.get("align"):
            style = "text-align:" + d["align"] + ";" + style
        if style and tag != "a":
            props["data-epub-style"] = style[:1024]
        anchor = d.get("id") or (d.get("name") if tag == "a" else "")
        if anchor and anchor not in self.ids:
            self.ids.add(anchor)
            props["data-epub-anchor"] = anchor
        if tag == "a" and d.get("href"):
            target = self.link(d["href"])
            if target is not None:
                props["data-epub-pending"] = str(len(self.targets))
                self.targets.append(target)
        if tag == "p":
            props["class"] = "body-p"
        if tag == "img":
            self.append_image(d.get("src") or "", d.get("alt") or "", props)
            return
        for key in ("colspan", "rowspan"):
            if tag in {"td", "th"} and re.fullmatch(r"[1-9][0-9]{0,2}", d.get(key) or ""):
                props[key] = d[key]
        attributes = "".join(f' {key}="{html.escape(value)}"' for key, value in props.items())
        self.items.append(f"<{tag}{attributes}>")
        if tag not in self.void:
            self.open_tags.append(tag)

    def append_image(self, href, alt, props):
        digest = self.images(href)
        if digest:
            props.update(alt=alt, loading="lazy")
            props["data-epub-image"] = digest
            attributes = "".join(f' {key}="{html.escape(value)}"' for key, value in props.items())
            self.items.append(f"<img{attributes}>")
        elif "data-epub-anchor" in props:
            self.items.append('<span data-epub-anchor="' + html.escape(props["data-epub-anchor"]) + '"></span>')

    def handle_endtag(self, tag):
        if self.muted:
            super().handle_endtag(tag)
        elif tag in self.open_tags:
            while self.open_tags:
                name = self.open_tags.pop()
                self.items.append(f"</{name}>" + ("\n" if name in {"p", "li", "tr", "div"} else ""))
                if name == tag:
                    break

    def close(self):
        super().close()
        self.muted.clear()
        while self.open_tags:
            self.handle_endtag(self.open_tags[-1])


def epub_toc(z, manifest, paths, anchors, warn, ncx_id):
    def entry(path, href, title, depth):
        target = epub_target(path, href)
        if not title or target is None:
            return None
        file, anchor = target
        if file not in paths or (anchor and anchor not in anchors[paths[file]]):
            warn("目录项无法定位：" + title[:120])
            return None
        return dict(title=title[:240], chapter=paths[file], anchor=anchor, depth=min(depth, 12))

    def nav_entries(tree, path):
        def items(lst, depth):
            for li in lst.findall("{*}li"):
                a = li.find("{*}a")
                if a is not None:
                    item = entry(path, a.get("href", ""), " ".join("".join(a.itertext()).split()), depth)
                    if item:
                        yield item
                for child in li.findall("{*}ol") + li.findall("{*}ul"):
                    yield from items(child, depth + 1)

        nav = next((n for n in tree.iter("{http://www.w3.org/1999/xhtml}nav") if "toc" in n.get("{http://www.idpf.org/2007/ops}type", "").split()), None)
        if nav is None:
            nav = next((n for n in tree.findall(".//{*}nav") if n.get("role") == "doc-toc" or "toc" in n.get("{http://www.idpf.org/2007/ops}type", "").split()), None)
        if nav is None:
            nav = tree.find(".//{*}nav")
        if nav is not None:
            for lst in nav.findall("{*}ol") + nav.findall("{*}ul"):
                yield from items(lst, 0)

    def ncx_entries(node, path, depth):
        for point in node.findall("{*}navPoint"):
            target = point.find("{*}content")
            if target is not None:
                item = entry(path, target.get("src", ""), (point.findtext("{*}navLabel/{*}text") or "").strip(), depth)
                if item:
                    yield item
            yield from ncx_entries(point, path, depth + 1)

    ncx = manifest.get(ncx_id, ("", ""))[0]
    candidates = sorted(manifest.values(), key=lambda m: (0 if "nav" in m[1].split() else 1 if m[0] == ncx else 2))
    for path, props in candidates:
        navigation = "nav" in props.split()
        if not path or (not navigation and path != ncx and ext(path) != ".ncx"):
            continue
        try:
            tree = xml(z.read(path))
            if navigation:
                entries = list(nav_entries(tree, path))
            else:
                nmap = tree.find(".//{*}navMap")
                entries = list(ncx_entries(nmap, path, 0)) if nmap is not None else []
            if entries:
                return entries
        except (ET.ParseError, KeyError, ValueError, RecursionError):
            warn("无法读取原书目录：" + path)
    return []


def read_epub(data, source, meta):
    z = unpack(data)
    package = xml(z.read("META-INF/container.xml")).find(".//{*}rootfile").get("full-path")
    opf = xml(z.read(package))
    if any(n.get("property") == "rendition:layout" and (n.text or "").strip() == "pre-paginated"
           for n in opf.findall(".//{*}metadata/{*}meta")):
        raise ValueError("当前仅支持可重排 EPUB")
    items = opf.findall(".//{*}manifest/{*}item")
    manifest = {}
    text_files = set()
    for item in items:
        key = item.get("id")
        if not key or key in manifest:
            raise ValueError("EPUB 资源编号缺失或重复，无法确定阅读顺序")
        href = item.get("href")
        target = epub_target(package, href) if href else None
        path = target[0] if target else ""
        props = item.get("properties", "")
        manifest[key] = path, props
        if (path in z.NameToInfo and "nav" not in props.split()
                and item.get("media-type") in ("application/xhtml+xml", "text/html")):
            text_files.add(path)
    for key, tag in [("name", "title"), ("author", "creator"), ("publisher", "publisher")]:
        val = opf.findtext(".//{*}metadata/{*}" + tag)
        if val and val.strip():
            meta[key] = val.strip()[:200]
    cover = next((m.get("content") for m in opf.findall(".//{*}meta") if m.get("name") == "cover"), None)
    for key, (path, props) in manifest.items():
        if (key == cover or "cover-image" in props.split() or PurePosixPath(path).stem.lower() == "cover") and path in z.NameToInfo:
            if data_uri := raster(z.read(path)):
                meta["cover"] = data_uri
                break

    primary, supplementary = [], []
    warnings = []

    def warn(message):
        if len(warnings) < 60 and message not in warnings:
            warnings.append(message)

    reading_order = opf.find(".//{*}spine")
    for ref in reading_order.findall("{*}itemref"):
        item = manifest.get(ref.get("idref"))
        auxiliary = ref.get("linear") == "no"
        if not item or item[0] not in z.NameToInfo:
            if auxiliary:
                warn("缺少辅助文档：" + str(ref.get("idref")))
                continue
            raise ValueError("EPUB 缺少正文文档：" + str(ref.get("idref")))
        path, props = item
        if "nav" in props.split():
            continue
        (supplementary if auxiliary else primary).append(path)
    # Keep the first linear occurrence even if an auxiliary reference comes first.
    primary = list(dict.fromkeys(primary))
    spine = list(dict.fromkeys(primary + supplementary))
    if not primary or len(spine) > 4000:
        raise ValueError("EPUB 正文为空或超出章节上限")
    paths = {p: i for i, p in enumerate(spine)}
    result, fragments, outgoing = [], [], []
    used = 0
    resources = {}
    image_keys = {}

    for path in spine:
        def image(href):
            nonlocal used
            target = epub_target(path, href) if href else None
            value = ""
            if target and target[0] in z.NameToInfo:
                if target[0] in image_keys:
                    return image_keys[target[0]]
                info = z.getinfo(target[0])
                if info.file_size <= 3 * 1024 * 1024 and not info.flag_bits & 1:
                    value = raster(z.read(info))
            if not value or used + len(value) > 20 * 1024 * 1024:
                warn(path + "：图片无法显示或超出大小限制")
                return ""
            digest = sha(value.encode())
            if digest not in resources:
                resources[digest] = value
                used += len(value)
            image_keys[target[0]] = digest
            return digest

        def link(href):
            target = epub_target(path, href)
            if target is None:
                return None
            if target[0] not in paths and target[0] in text_files and len(spine) < 4000:
                paths[target[0]] = len(spine)
                spine.append(target[0])
            if target[0] not in paths:
                warn(path + "：有书内链接指向未导入的文档")
                return None
            return paths[target[0]], target[1]

        parser = EpubContent(image, link)
        raw = decode(z.read(path))
        sheets = re.findall(r"<style\b[^>]*>(.*?)</style>",raw,re.I|re.S)
        for link_tag in re.findall(r"<link\b[^>]*>",raw,re.I):
            if "stylesheet" not in link_tag.lower():
                continue
            href = re.search(r"""href\s*=\s*['"]([^'"]+)""",link_tag,re.I)
            target = href and epub_target(path,href[1])
            try:
                if not target or z.getinfo(target[0]).file_size > 512*1024:
                    raise ValueError()
                sheets.insert(0,decode(z.read(target[0])))
            except (KeyError,ValueError,RuntimeError,zipfile.BadZipFile):
                warn(path+"：样式表缺失或无法读取")
        for sheet in sheets:
            for names,declarations in re.findall(r"([^{}]+)\{([^{}]*)\}",re.sub(r"/\*.*?\*/","",sheet,flags=re.S)):
                for selector in names.split(","):
                    key=selector.strip()
                    if re.fullmatch(r"[\w.-]+",key):
                        parser.rules[key]=(parser.rules.get(key,"")+";"+declarations)[:1024]
        parser.feed(raw)
        parser.close()
        markup = "".join(parser.items).strip()
        heading = re.search(r"<h[1-3]\b[^>]*>(.*?)</h[1-3]>", markup, re.S)
        title = " ".join(plain(heading[1]).split())[:240] if heading else PurePosixPath(path).stem
        body = '<section class="chapter-section epub-content">' + markup + '</section>'
        if not plain(markup) and "<img " not in markup:
            if paths[path] < len(primary):
                raise ValueError("EPUB 正文文档为空或无法识别：" + path)
            warn(path + "：辅助文档没有可显示内容")
        result.append(dict(title=title or PurePosixPath(path).stem, source=source + "!" + path,
                           body=body, text=plain(body)))
        fragments.append(parser.ids)
        outgoing.append(parser.targets)
    for path, part, targets in zip(spine, result, outgoing):
        def resolve_link(match):
            prefix, index = match.groups()
            chapter, anchor = targets[int(index)]
            if anchor and anchor not in fragments[chapter]:
                warn(path + "：有脚注或链接无法定位到原文")
                return prefix
            link = html.escape(json.dumps([chapter, anchor], ensure_ascii=False))
            return f'{prefix} href="#" data-epub-link="{link}"'

        part["body"] = re.sub(r'(<a(?: data-epub-anchor="[^"]*")?) data-epub-pending="(\d+)"', resolve_link, part["body"])
        part["checksum"] = sha(part["body"].encode())
    toc = epub_toc(z, manifest, paths, fragments, warn, reading_order.get("toc"))[:16000]
    if not toc:
        toc = [dict(title=chapter["title"], chapter=i, anchor="", depth=0) for i, chapter in enumerate(result[:len(primary)])]
    meta["_resources"] = resources
    meta["epub"] = dict(version=1, toc=toc, warnings=warnings, primary=len(primary))
    return result


def epub(data, source, meta):
    z = unpack(data)
    package = (
        xml(z.read("META-INF/container.xml")).find(".//{*}rootfile").get("full-path")
    )
    opf = xml(z.read(package))
    manifest = {
        m.get("id"): (relative(package, m.get("href", "")), m.get("properties", ""))
        for m in opf.findall(".//{*}manifest/{*}item")
    }
    for key, attr in [
        ("name", "title"),
        ("author", "creator"),
        ("publisher", "publisher"),
    ]:
        val = opf.findtext(".//{*}metadata/{*}" + attr)
        if val:
            meta[key] = val.strip()[:200]
    cover = next(
        (
            m.get("content")
            for m in opf.findall(".//{*}meta")
            if m.get("name") == "cover"
        ),
        None,
    )
    for k, (p, props) in manifest.items():
        if (
            k == cover
            or "cover-image" in props
            or PurePosixPath(p).stem.lower() == "cover"
        ) and p in z.NameToInfo:
            meta["cover"] = raster(z.read(p))
            if meta["cover"]:
                break
    labels = {}
    for path, props in manifest.values():
        if path not in z.NameToInfo:
            continue
        if ext(path) == ".ncx":
            for pt in xml(z.read(path)).findall(".//{*}navPoint"):
                target = pt.find("{*}content")
                if target is not None:
                    labels.setdefault(
                        relative(path, target.get("src", "")),
                        pt.findtext("{*}navLabel/{*}text"),
                    )
        if "nav" in props.split():
            for href, label in re.findall(
                r'<a\b[^>]*href=["\x27](.*?)["\x27][^>]*>(.*?)</a>',
                decode(z.read(path)),
                re.S | re.I,
            ):
                labels.setdefault(relative(path, href), plain(label))
    out = []
    used = 0
    for ref in opf.findall(".//{*}spine/{*}itemref"):
        path, props = manifest[ref.get("idref")]
        if "nav" in props.split() or ref.get("linear") == "no":
            continue

        def image(href):
            nonlocal used
            p = relative(path, href)
            if p not in z.NameToInfo or used > 20 * 1024 * 1024:
                return ""
            val = raster(z.read(p))
            used += len(val)
            return val

        if z.getinfo(path).flag_bits & 1:
            raise ValueError("不支持加密 EPUB")
        raw = decode(z.read(path))
        out.extend(
            sections(
                raw,
                source + "!" + path,
                labels.get(path) or PurePosixPath(path).stem,
                image,
            )
        )
        if len(out) > 4000:
            raise ValueError("章节数超出限制")
    return out


def parse_files(files, enhanced_epub=True, single_chapter=False):
    out = []
    meta = {}
    total = 0
    img_used = [0]
    for path, buf in sorted(files.items(), key=lambda pair: natural(pair[0])):
        total += len(buf)
        if total > LIMIT:
            raise ValueError("每次导入的原文件总计不能超过 64 MB")
        typ = ext(path)
        if typ not in EXT:
            raise ValueError("不支持该文件类型")
        fallback = PurePosixPath(path).stem
        if typ == ".epub":
            try:
                parse_epub = read_epub if enhanced_epub and len(files) == 1 else epub
                out.extend(parse_epub(buf, path, meta))
            except (
                AttributeError,
                ET.ParseError,
                KeyError,
                zipfile.BadZipFile,
                RuntimeError,
            ) as e:
                raise ValueError("EPUB 目录异常或文件已加密") from e
            continue
        text = decode(buf).replace("\r\n", "\n").replace("\r", "\n")
        if typ in (".md", ".markdown"):
            text = mistune.create_markdown(
                escape=True, plugins=["table", "strikethrough"]
            )(text)
            out.extend(sections(text, path, fallback))
        elif typ == ".txt":

            def para(line):
                heading = re.match(
                    r"^(?:第[零〇一二三四五六七八九十百千万两\d]+[部篇卷章节回讲]|chapter\s+\d+|序言|前言|后记|尾声|\d+[.、]\s*)",
                    line,
                    re.I,
                )
                tag = "h1" if heading and len(line) < 100 else "p"
                return f"<{tag}>" + html.escape(line) + f"</{tag}>"

            text = "\n".join(
                para(line.strip()) for line in text.splitlines() if line.strip()
            )
            out.extend(sections(text, path, fallback))
        else:
            title = re.search(r"<title[^>]*>(.*?)</title>", text, re.I | re.S)
            if title and len(files) == 1:
                meta["name"] = plain(title[1])[:150]
            if '<section id="chap-' in text:
                text = (
                    text[
                        text.index('<section id="chap-') : text.rindex("</section>")
                        + 10
                    ]
                    if "</section>" in text
                    else text
                )
            main = re.search(r"<main\b[^>]*>(.*?)</main>", text, re.I | re.S)
            if main:
                text = main[1]
            out.extend(
                html_sections(
                    text,
                    path,
                    meta.get("name") or fallback,
                    images=inline_data_image(img_used),
                    single_chapter=single_chapter,
                )
            )
    if not out:
        raise ValueError("未识别到可阅读的正文")
    if len(out) > 4000 or sum(len(c["body"].encode()) for c in out) > 120 * 1024 * 1024:
        raise ValueError("图书过大，请分卷导入")
    return meta, out


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("不支持重定向，请使用仓库的当前地址")


def fetch_repo(url, etag=""):
    m = re.fullmatch(
        r"https://github\.com/([a-zA-Z0-9-]+)/([a-zA-Z0-9_][\w.-]*)/?",
        url.strip(),
        re.ASCII,
    )
    if not m:
        raise ValueError("请输入公开 GitHub 仓库地址 https://github.com/作者/仓库")
    slug = m[1] + "/" + m[2].removesuffix(".git")
    target = "https://codeload.github.com/" + slug + "/zip/HEAD"
    exe = shutil.which("curl.exe" if os.name == "nt" else "curl")
    if exe:
        with tempfile.TemporaryDirectory() as tmp:
            headers = Path(tmp) / "headers"
            dest = Path(tmp) / "download"
            args = [
                exe,
                "-q",
                "--proto",
                "=https",
                "--fail",
                "--silent",
                "--show-error",
                "--max-time",
                "65",
                "--connect-timeout",
                "12",
                "--retry",
                "1",
                "--max-filesize",
                str(LIMIT),
                "-D",
                str(headers),
                "-o",
                str(dest),
            ]

            def get(head):
                res = subprocess.run(
                    args + (["-I"] if head else []) + [target],
                    capture_output=True,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                if res.returncode:
                    raise ValueError(
                        "GitHub 下载失败。请检查网络和公开仓库地址，压缩包须小于 64 MB。"
                        + res.stderr.decode("utf8", "replace")[-140:]
                    )
                m = re.findall("(?im)^etag: *([^\\r\\n]+)", headers.read_text("latin1"))
                return m[-1].strip() if m else ""

            if etag and get(True) == etag:
                return None
            etag = get(False)
            data = dest.read_bytes()
    else:
        data, etag = download(target, etag)
        if data is None:
            return None
    z = unpack(data)
    paths = {
        i.filename.partition("/")[2]: i.filename
        for i in z.infolist()
        if not i.is_dir()
        and ext(i.filename) in EXT
        and not any(x.startswith(".") for x in i.filename.split("/"))
    }
    if not paths:
        raise ValueError("仓库中没有支持的图书文件")
    return z, paths, etag


def download(target, etag):
    client = build_opener(NoRedirect())
    try:
        if etag:
            with client.open(Request(target, method="HEAD"), timeout=15) as r:
                if r.headers.get("ETag") == etag:
                    return None, etag
        with client.open(
            Request(target, headers={"User-Agent": "Ismism-Local-Reader"}), timeout=45
        ) as r:
            data = r.read(LIMIT + 1)
            etag = r.headers.get("ETag", "")
    except (URLError, OSError) as e:
        raise ValueError(
            "无法下载仓库，请检查地址和网络，或改用本地文件。" + str(e)
        ) from e
    return data, etag


def init(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS books (id TEXT PRIMARY KEY,meta TEXT NOT NULL,cover TEXT,source TEXT,etag TEXT,selection TEXT,stamp TEXT);
    CREATE TABLE IF NOT EXISTS chapters (id TEXT PRIMARY KEY,book TEXT NOT NULL,ord INTEGER,title TEXT,source TEXT,checksum TEXT,body TEXT,plain TEXT);
    CREATE INDEX IF NOT EXISTS book_chapters ON chapters(book,ord);
    """)


def catalog(db):
    by_book = {}
    for book, key, title in db.execute(
        "select book,id,title from chapters order by book,ord"
    ):
        by_book.setdefault(book, []).append(dict(id=key, title=title))
    result = []
    for key, meta, source, stamp, cover in db.execute(
        "select id,meta,source,stamp,length(cover) from books order by rowid"
    ):
        m = json.loads(meta)
        result.append(
            dict(
                m,
                slug=key,
                scope=key,
                label=m.get("series") or m.get("format", "图书"),
                repo=source,
                stamp=stamp,
                hasCover=bool(cover),
                chapters=by_book.get(key, []),
            )
        )
    return result


cache = {}


def stage_repo(url):
    result = fetch_repo(url)
    cache.clear()
    token = uid()
    cache[token] = (url, result)
    return {"token": token, "files": sorted(result[1], key=natural)}


def local_files(data):
    return {x["path"]: base64.b64decode(x["data"], validate=True) for x in data}


def signature(files):
    return sha(
        json.dumps(
            [(k, sha(v)) for k, v in sorted(files.items())], ensure_ascii=False
        ).encode()
    )


def reconcile(db, key, parts, plan=None, add=None):
    old = db.execute(
        "select id,title,source,checksum,ord from chapters where book=? order by ord",
        (key,),
    ).fetchall()
    remaining = {x[0] for x in old}
    match = {}
    if plan:
        for i, cid in enumerate(plan["ids"]):
            if cid:
                match[i] = next(r for r in old if r[0] == cid)
                remaining.remove(cid)
    # Match content before title; never recycle a position for different text.
    for old_id, new_id in [] if plan else [
        (lambda r: r[3], lambda c: c["checksum"]),
        (lambda r: (r[2], r[1]), lambda c: (c["source"], c["title"])),
        (lambda r: r[1], lambda c: c["title"]),
    ]:
        buckets = {}
        for r in old:
            if r[0] in remaining:
                buckets.setdefault(old_id(r), []).append(r)
        counts = Counter(new_id(c) for i, c in enumerate(parts) if i not in match)
        for i, c in enumerate(parts):
            if i in match:
                continue
            k = new_id(c)
            rows = buckets.get(k, [])
            if len(rows) == counts[k] == 1:
                match[i] = rows[0]
                remaining.remove(rows[0][0])
    changes = dict(added=0, modified=0, removed=len(remaining), unchanged=0)
    for k in remaining:
        db.execute("delete from chapters where id=?", (k,))
    for i, c in enumerate(parts):
        r = match.get(i)
        if r and r[3] == c["checksum"]:
            changes["unchanged"] += 1
            if i != r[4] or c["source"] != r[2]:
                db.execute(
                    "update chapters set ord=?,source=? where id=?",
                    (i, c["source"], r[0]),
                )
            continue
        changes["modified" if r else "added"] += 1
        cid = r[0] if r else key + "_" + uid()
        db.execute(
            "insert or replace into chapters values (?,?,?,?,?,?,?,?)",
            (cid, key, i, c["title"], c["source"], c["checksum"], c["body"], c["text"]),
        )
    if plan:
        ids = [row[0] for row in db.execute("select id from chapters where book=? order by ord",(key,))]
        apply_upgrade(db, key, plan, ids, parts, add)
    return changes


def apply_upgrade(db, key, plan, ids, parts, add):
    docs = {k:json.loads(s) for k,s,_ in db.execute("select id,doc,max(seq) from versions group by id")}
    for change in plan["changes"]:
        note = docs[change["id"]]
        index = change["index"]
        if note["rev"] != change["rev"] or docs[note["layer"]].get("locked"):
            raise ValueError("批注已变更或图层锁定，请重新预览")
        note.update(chapter=ids[index],chapterTitle=parts[index]["title"],pending=change["start"]<0,
                    start=max(0,change["start"]),original=note.get("original") or note["quote"])
        add(db,note)
    redirect = {k:ids[i] for k,i in plan["redirects"].items() if k not in ids}
    for name,raw in db.execute("select key,val from app_state").fetchall():
        value=json.loads(raw)
        if name=="progress":
            for old,new in redirect.items():
                if old in value:
                    value[new]=max(value.get(new,0),value.pop(old))
        elif name=="favorites":
            value=list(dict.fromkeys(redirect.get(k,k) for k in value))
        elif name=="last_read":
            for obj in (value,value.get("byBook",{})):
                for k,v in obj.items():
                    if isinstance(v,str) and v in redirect:
                        obj[k]=redirect[v]
        else:
            continue
        db.execute("update app_state set val=?,updated_at=? where key=?", (json.dumps(value),int(time.time()*1000),name))


def fields(a):
    return {
        k: str(a[k]).strip()[:180]
        for k in (
            "name",
            "author",
            "series",
            "tags",
            "publisher",
            "category",
            "status",
            "order",
        )
        if a.get(k) is not None
    }


def save_book(db, a, add, backup):
    op = a["op"]
    key = a.get("id")
    row = db.execute(
        "select meta,source,etag,selection,stamp from books where id=?", (key,)
    ).fetchone()
    if (op not in ("import", "preview_epub") or key) and not row:
        raise ValueError("该书不存在")
    if op == "import" and key:
        raise ValueError("新书不能指定已有 ID")
    if op in ("metadata", "archive"):
        m = json.loads(row[0])
        m.update(fields(a))
        if not m["name"]:
            raise ValueError("请填写书名")
        if op == "archive":
            m["archived"] = bool(a["archive"])
        db.execute("update books set meta=? where id=?", (json.dumps(m), key))
        if a.get("cover"):
            image = raster(base64.b64decode(a["cover"], validate=True))
            if not image:
                raise ValueError("封面请使用 3 MB 以内的 PNG、JPEG、GIF 或 WebP 文件")
            db.execute("update books set cover=? where id=?", (image, key))
        return dict(id=key)
    if row and json.loads(row[0]).get("pdf"):
        raise ValueError("PDF 不支持替换原件，请另行导入")
    url = etag = ""
    paths = []
    upgrade = op == "upgrade" or (op=="preview_epub" and row and a.get("files"))
    if upgrade:
        if not row or json.loads(row[0]).get("format","").upper()!="EPUB":
            raise ValueError("仅支持单本 EPUB 升级")
        if op=="upgrade" and (a.get("previous")!=row[4] or not a.get("plan") or a.get("revision")!=db.execute("select max(seq) from versions").fetchone()[0]):
            raise ValueError("书库已变更，请重新预览")
        etag=row[2]
    if op == "update" or (op == "preview_epub" and row and not upgrade):
        _, url, etag, selection, stamp = row
        if a.get("previous") and a["previous"] != stamp:
            raise ValueError("图书已变更，请刷新后重试")
        if not url:
            raise ValueError("本地图书没有远程更新源")
        result = fetch_repo(url, etag)
        if result is None:
            return dict(id=key, unchanged=True)
        paths = json.loads(selection)
    elif a.get("token"):
        if a["token"] not in cache:
            raise ValueError("仓库预览已过期，请重新读取")
        url, result = cache[a["token"]]
        paths = a.get("paths") or []
        if not paths:
            raise ValueError("请选择要导入的文件")
    if url:
        z, names, etag = result
        if any(p not in names for p in paths):
            raise ValueError("选定文件已移动，保留现有图书，请检查仓库")
        files = {p: z.read(names[p]) for p in paths}
    else:
        files = local_files(a["files"])
    if upgrade and (len(files)!=1 or ext(next(iter(files)))!=".epub"):
        raise ValueError("请选择一个 EPUB")
    if op == "preview_epub":
        if len(files) != 1 or ext(next(iter(files))) != ".epub":
            raise ValueError("请选择一个 EPUB 预览")
        sig = signature(files)
        if row and not upgrade and sig == row[4]:
            return dict(id=key, unchanged=True)
        meta, parts = parse_files(files)
        extra={}
        if upgrade:
            extra["old"]=[dict(id=k,title=t,source=s,text=p) for k,t,s,p in db.execute("select id,title,source,plain from chapters where book=? order by ord",(key,))]
            extra["parts"]=[dict(source=p["source"],text=p["text"]) for p in parts]
            extra["revision"]=db.execute("select max(seq) from versions").fetchone()[0]
        return dict(**extra,epub=meta["epub"], title=meta.get("name", ""), chapters=len(parts),
                    excerpt=" ".join(parts[0]["text"].split())[:240], stamp=sig,
                    previous=row[4] if row else None)
    sig = signature(files)
    if a.get("epubPreviewStamp") and a["epubPreviewStamp"] != sig:
        raise ValueError("预览的 EPUB 已变更，请重新预览")
    if row and not upgrade and sig == row[4]:
        db.execute("update books set etag=? where id=?", (etag, key))
        return dict(id=key, unchanged=True)
    if not row and db.execute("select 1 from books where stamp=?", (sig,)).fetchone():
        raise ValueError("相同文件已经导入，请在图书馆或已归档中查看")
    previous_meta = json.loads(row[0]) if row else {}
    meta, parts = parse_files(
        files,
        enhanced_epub=upgrade or not row or bool(previous_meta.get("epub")),
        single_chapter=bool(a.get("singleChapter")),
    )
    resources = meta.pop("_resources", {})
    if meta.get("epub", {}).get("warnings") and a.get("confirmEpubWarnings") is not True:
        raise ValueError("此 EPUB 有导入提示，请预览并确认后再导入")
    if not row:
        key = "b" + uid()
        cover = meta.pop("cover", "")
        meta.update({k: v for k, v in fields(a).items() if v})
        meta.setdefault(
            "format", ext(next(iter(files)))[1:].upper() if len(files) == 1 else "合集"
        )
        meta["name"] = meta.get("name") or PurePosixPath(next(iter(files))).stem
        if a.get("cover"):
            cover = raster(base64.b64decode(a["cover"], validate=True))
            if not cover:
                raise ValueError("封面格式无效")
        db.execute(
            "insert into books values(?,?,?,?,?,?,?)",
            (key, json.dumps(meta), cover, url, etag, json.dumps(paths), sig),
        )
        add(
            db,
            dict(
                kind="layer",
                scope=key,
                title="第一遍阅读",
                order=0,
                visible=True,
                opacity=80,
            ),
        )
    else:
        backup("before-update-" + str(time.time_ns()))
        if "epub" in meta:
            previous_meta["epub"] = meta["epub"]
        db.execute("update books set etag=?,stamp=?,meta=? where id=?", (etag, sig, json.dumps(previous_meta), key))
    if "epub" in meta:
        db.execute("CREATE TABLE IF NOT EXISTS epub_images(book TEXT, digest TEXT, uri TEXT, PRIMARY KEY(book,digest))")
        db.execute("DELETE FROM epub_images WHERE book=?", (key,))
        db.executemany("INSERT INTO epub_images VALUES(?,?,?)", ((key,k,v) for k,v in resources.items()))
        if a.get("keepOriginal"):
            db.execute("CREATE TABLE IF NOT EXISTS epub_originals(book TEXT PRIMARY KEY, content BLOB)")
            db.execute("INSERT OR REPLACE INTO epub_originals VALUES(?,?)", (key,next(iter(files.values()))))
    return dict(id=key, **reconcile(db, key, parts, a["plan"] if upgrade else None, add))
