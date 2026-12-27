// A PDF has no stable DOM. Index the exact sequence used by the selectable
// layer, with one output string for each PDF.js text item. Canvas pixels
// and glyph positions stay independent of the search normalization.
globalThis.pdfTextMap = (() => {
  const eastAsian = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

  function normalize(items) {
    const parts = items.map(item => (item.str || "").replace(/\u00ad/g, "").replace(/[\r\n\t]/g, " "));
    let last = -1, newline = false;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i]) {
        if (last >= 0 && newline) {
          const previous = parts[last], next = parts[i];
          if (/\p{Script=Latin}[-\u2010]$/u.test(previous) && /^\p{Ll}/u.test(next)) {
            parts[last] = previous.slice(0, -1);
          } else if (/\S$/u.test(previous) && /^\S/u.test(next) &&
                     !eastAsian.test(previous.at(-1)) && !eastAsian.test(next[0])) {
            parts[last] += " ";
          }
        }
        newline = false;
        last = i;
      }
      newline ||= !!items[i].hasEOL;
    }
    return parts;
  }

  // PDF page text is immutable. An exact offset disambiguates repeated lines
  // even if the preceding and following 32 characters also match elsewhere.
  function exactOffset(text, {start, quote, prefix="", suffix=""}) {
    if (!quote || !Number.isSafeInteger(start) || start < 0 ||
        !text.startsWith(quote,start) || !text.slice(0,start).endsWith(prefix) ||
        !text.startsWith(suffix,start+quote.length)) return -1;
    return start;
  }

  function layerFor(root, id) {
    if (!root?.classList.contains("pdfRoot")) return root;
    return root.querySelector('.pdfPage[data-key="' + CSS.escape(id) + '"] .pdfText');
  }

  function coords(surface, x, y) {
    const b = surface.getBoundingClientRect();
    const u = Math.min(1, Math.max(0, (x-b.left) / b.width));
    const v = Math.min(1, Math.max(0, (y-b.top) / b.height));
    switch (Number(surface.dataset.rotation)) {
      case 90: return [v, 1-u];
      case 180: return [1-u, 1-v];
      case 270: return [1-v, u];
      default: return [u, v];
    }
  }

  function bounds([x, y], [u, v]) {
    return [Math.min(x,u), Math.min(y,v), Math.abs(u-x), Math.abs(v-y)]
      .map(value => Math.round(value * 1000000) / 1000000);
  }

  function rectangles(layer, range) {
    const surface = layer.closest(".pdfSurface");
    const boxes = [];
    if (!surface) return boxes;
    for (const b of range.getClientRects()) {
      if (!b.width || !b.height) continue;
      const rect = bounds(coords(surface,b.left,b.top), coords(surface,b.right,b.bottom));
      if (rect[2] && rect[3] && boxes.at(-1)?.join() !== rect.join()) boxes.push(rect);
      if (boxes.length >= 1024) break;
    }
    return boxes;
  }

  function rangeAt(layer, start, end) {
    if (!layer || start < 0 || end <= start) return null;
    const walker = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
    let offset = 0;
    const range = document.createRange();
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (start >= offset && start < offset + text.length) range.setStart(text, start-offset);
      if (end > offset && end <= offset + text.length) {
        range.setEnd(text,end-offset);
        return range;
      }
      offset += text.length;
    }
    return null;
  }

  function anchorFor(book, index, layer, start, end) {
    const chapter = book.chapters[index], text = layer.textContent;
    const range = rangeAt(layer,start,end);
    return {
      chapter:chapter.id, chapterTitle:chapter.title, book:book.name, start,
      quote:text.slice(start,end), prefix:text.slice(Math.max(0,start-32),start),
      suffix:text.slice(end,end+32), pdfBoxes:range ? rectangles(layer,range) : [],
    };
  }

  function selection(root, range, book) {
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;
    const anchors = [];
    for (const layer of root.querySelectorAll(".pdfPage .pdfText")) {
      if (!range.intersectsNode(layer)) continue;
      const sub = document.createRange();
      sub.selectNodeContents(layer);
      if (layer.contains(range.startContainer)) sub.setStart(range.startContainer, range.startOffset);
      if (layer.contains(range.endContainer)) sub.setEnd(range.endContainer, range.endOffset);
      if (!sub.toString().trim()) continue;
      const pre = sub.cloneRange();
      pre.selectNodeContents(layer);
      pre.setEnd(sub.startContainer,sub.startOffset);
      const start = pre.toString().length;
      const index = Number(layer.closest(".pdfPage").dataset.pdfPage) - 1;
      anchors.push(anchorFor(book, index, layer, start, start + sub.toString().length));
    }
    if (!anchors.length) return;
    const [first, ...rest] = anchors;
    if (rest.length) {
      first.pdfGroup = crypto.randomUUID();
      first.pdfParts = rest;
    }
    return first;
  }

  // Save all parts in one normal note transaction; no DOM references are stored.
  function expand(doc) {
    if (!doc.pdfParts?.length) return [doc];
    const {pdfParts, ...first} = doc;
    return [first, ...pdfParts.map(part => ({
      ...first, ...part, id:crypto.randomUUID(), links:[],
    }))];
  }

  function pageLinks(doc, dest) {
    return Promise.resolve(typeof dest === "string" ? doc.getDestination(dest) : dest)
      .then(async values => {
        if (!Array.isArray(values) || values[0] == null) return null;
        const index = Number.isInteger(values[0]) ? values[0] : await doc.getPageIndex(values[0]);
        if (index < 0 || index >= doc.numPages) return null;
        const kind = values[1]?.name;
        const top = kind === "XYZ" ? values[3] : ["FitH","FitBH"].includes(kind) ? values[2] : null;
        return {index, top:Number.isFinite(top) ? top : null};
      });
  }

  return {normalize, exactOffset, layerFor, selection, expand, rangeAt, anchorFor, pageLinks, coords, bounds};
})();
