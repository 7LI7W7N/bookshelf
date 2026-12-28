"""Personal book library: page-exact search, verified quotes, reading progress.

Core used by mcp_server.py; also a CLI: `uv run bookshelf.py --help`.
Every chunk lives on exactly one PDF page, so every quote maps to one page.
"""
import argparse
import bisect
import hashlib
import json
import os
import random
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import unicodedata
import webbrowser
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pymupdf

ROOT = Path(__file__).parent
DB_PATH = Path(os.environ.get("BOOKSHELF_DB", ROOT / "library.db"))
BOOKS_DIR = Path(os.environ.get("BOOKS_DIR", ROOT / "books"))
BOOK_TYPES = (".pdf", ".epub", ".mobi")
TESSERACT = os.environ.get("TESSERACT") or "tesseract"
FIGURES_DIR = ROOT / "figures"
COVERS_DIR = ROOT / "covers"  # covers you chose, named after the book file, so they survive rebuilds
EMBED_MODEL = "BAAI/bge-small-en-v1.5"
RERANK_MODEL = "Xenova/ms-marco-MiniLM-L-6-v2"  # same MS MARCO scores as L-12 at ~60% of the search time (measured)
CHUNK_CHARS = 1200  # ~300 tokens
MIN_PAGES = 5  # skips covers and one-page inserts

INSTRUCTIONS = """Personal book library with exact text and page numbers.
Rules:
- Never quote a book from memory. Quote only text copied verbatim from a tool result, and cite it as (Title, p. N) using the page shown in that result.
- Before presenting any sentence as a quote, it must appear in a tool result; if unsure, call find_quote. If find_quote says NOT FOUND, do not present it as a quote.
- Paraphrase is fine, but label it as paraphrase and still give the page.
- For journal entries: call search with the entry's key themes (one call per theme) and refer the user to specific pages.
- For quizzes: use read_page on pages the user has already read (see resume) so you never spoil later chapters.
- When the user says where they are in a book (any medium), call log_progress. Prefer a phrase from the page over a page number: printed editions differ.
- Passages marked (OCR) come from scanned pages and may contain recognition errors; say so when quoting them, and offer page_image so the user can check the original.
- Charts, diagrams, tables and notation are stored as images: use find_figures, then show_figure to look at one. Search results list the figures on each page.
- The user's highlights and notes: my_notes (search them), save_highlight (exact words from the book), add_note. Books have categories (list_books); search accepts category."""

SCHEMA = """
CREATE TABLE IF NOT EXISTS books(
  id INTEGER PRIMARY KEY, path TEXT UNIQUE, title TEXT, author TEXT, pages INT, ocr_pages INT, digest TEXT,
  figures_done INT);
CREATE TABLE IF NOT EXISTS chunks(
  id INTEGER PRIMARY KEY, book_id INT REFERENCES books, page INT, label TEXT, text TEXT, ocr INT, vec BLOB);
CREATE INDEX IF NOT EXISTS chunks_book_page ON chunks(book_id, page);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  text, content=chunks, content_rowid=id, tokenize='porter unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS progress(
  id INTEGER PRIMARY KEY, book_id INT REFERENCES books, page INT, chunk_id INT, medium TEXT, note TEXT,
  at TEXT DEFAULT (datetime('now', 'localtime')));
CREATE TABLE IF NOT EXISTS figures(
  id INTEGER PRIMARY KEY, book_id INT REFERENCES books, page INT, path TEXT, caption TEXT, labels TEXT);
CREATE INDEX IF NOT EXISTS figures_book_page ON figures(book_id, page);
CREATE VIRTUAL TABLE IF NOT EXISTS figures_fts USING fts5(
  caption, labels, content=figures, content_rowid=id, tokenize='porter unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS ignored(
  path TEXT PRIMARY KEY, title TEXT, reason TEXT, at TEXT DEFAULT (datetime('now', 'localtime')));
CREATE TABLE IF NOT EXISTS page_words(book_id INT, page INT, data TEXT, PRIMARY KEY(book_id, page));
"""


NOTES_PATH = Path(os.environ.get("BOOKSHELF_NOTES", ROOT / "notes.db"))  # yours; never rebuilt with the index
NOTES_SCHEMA = """
CREATE TABLE IF NOT EXISTS n.annotations(
  id INTEGER PRIMARY KEY, book_path TEXT, page INT, quote TEXT, prefix TEXT, note TEXT, color TEXT,
  created TEXT DEFAULT (datetime('now', 'localtime')), updated TEXT, due TEXT, interval INT DEFAULT 0, vec BLOB);
CREATE INDEX IF NOT EXISTS n.annotations_book_page ON annotations(book_path, page);
"""


def db() -> sqlite3.Connection:
    con = sqlite3.connect(DB_PATH, timeout=30)
    con.execute("PRAGMA journal_mode=WAL")  # readers (MCP server) never block on an ingest
    con.row_factory = sqlite3.Row
    con.executescript(SCHEMA)
    if "category" not in {r["name"] for r in con.execute("PRAGMA table_info(books)")}:
        con.execute("ALTER TABLE books ADD COLUMN category TEXT")
    con.execute("ATTACH DATABASE ? AS n", (str(NOTES_PATH),))
    con.execute("PRAGMA n.journal_mode=WAL")
    con.executescript(NOTES_SCHEMA)
    return con


# ---------- ingest ----------

def _clean_block(text: str) -> str:
    """Join wrapped prose lines; keep line breaks for verse (lines clearly shorter than the block's longest)."""
    lines = [l.strip() for l in unicodedata.normalize("NFKC", text).splitlines() if l.strip()]
    if not lines:
        return ""
    width = max(len(l) for l in lines)
    out = lines[0]
    for prev, line in zip(lines, lines[1:]):
        if prev.endswith("-") and line[:1].islower():  # OCR text keeps line-end hyphens
            out = out[:-1] + line
        else:
            out += "\n" + line if len(prev) < 0.7 * width else " " + line
    return _fix_splits(out)


def _fix_splits(text: str) -> str:
    """Rejoin words broken by ligature glyphs or kerning ("diff erent", "Wh at") when the joined word is real
    English and more common than the right half alone, so "staff member" stays two words."""
    from wordfreq import zipf_frequency as z

    def join(m: re.Match) -> str:
        left, right = m.group(1), m.group(2)
        joined = z((left + right).lower(), "en")
        suspicious = z(left.lower(), "en") < (5 if left[-2:].lower() in ("ff", "fi", "fl", "ft") else 2.5)
        return left if suspicious and joined >= 3 and joined > z(right, "en") else left + " "

    text = re.sub(r"\b([A-Za-z]+) (?=([a-z]+)\b)", join, text)
    return re.sub(r"(?<=[A-Za-z])- (?=[a-z])", "-", text)  # "Post- it" -> "Post-it"


def _split_long(text: str) -> list[str]:
    if len(text) <= 2 * CHUNK_CHARS:
        return [text]
    parts, cur = [], ""
    for sentence in re.split(r"(?<=[.!?])\s+", text):
        if cur and len(cur) + len(sentence) > CHUNK_CHARS:
            parts.append(cur)
            cur = ""
        cur = f"{cur} {sentence}".strip()
    return parts + [cur] if cur else parts


def _needs_ocr(page: pymupdf.Page) -> bool:
    """No text layer but something drawn: a scan (image) or text drawn as vector outlines.
    Ink sampling missed faint scans at low resolution, so check the page content instead."""
    return len(page.get_text().strip()) < 50 and bool(page.get_images() or page.get_cdrawings())


_warned_tesseract = False


def _tesseract(page: pymupdf.Page, *args: str) -> str:
    """Tesseract CLI on the page at 300 dpi with automatic layout (psm 3): measured 2-4x fewer word errors than
    MuPDF's built-in OCR. Same input for text and word boxes, so both see the same words.
    Returns "" when Tesseract is missing, fails or takes over 120 s."""
    global _warned_tesseract
    png = page.get_pixmap(dpi=300, colorspace=pymupdf.csGRAY).tobytes("png")
    try:
        r = subprocess.run([TESSERACT, "stdin", "stdout", "--psm", "3", *args], input=png, capture_output=True,
                           env={**os.environ, "OMP_THREAD_LIMIT": "1"}, timeout=120)
    except FileNotFoundError:
        if not _warned_tesseract:
            _warned_tesseract = True
            print("Tesseract not found: scanned pages get no text. Install it, or set TESSERACT.", file=sys.stderr)
        return ""
    except subprocess.TimeoutExpired:
        return ""
    return r.stdout.decode("utf-8", "replace") if r.returncode == 0 else ""


def _ocr(page: pymupdf.Page) -> list[str]:
    return [t for b in re.split(r"\n\s*\n", _tesseract(page)) if (t := _clean_block(b))]


def _read_pages(job: tuple[str, int, int]) -> list[tuple]:
    """Worker: (page, label, text blocks, is_ocr) for pages [start, end). OCRs pages with ink but no text layer
    (scans, and text drawn as vector outlines)."""
    path, start, end = job
    doc = pymupdf.open(path)
    flags = pymupdf.TEXTFLAGS_BLOCKS | pymupdf.TEXT_DEHYPHENATE
    is_pdf = path.lower().endswith(".pdf")
    pages = []
    for i in range(start, end):
        page = doc[i]
        if is_pdf and _needs_ocr(page):
            texts, ocr = _ocr(page), 1
        else:
            blocks = page.get_text("blocks", flags=flags, sort=True)
            texts, ocr = [t for b in blocks if b[6] == 0 and (t := _clean_block(b[4]))], 0
        label = page.get_label().lstrip("\ufeff") if is_pdf else ""
        pages.append((i + 1, label or None, texts, ocr))
    return pages


def _chunk(pages: list) -> list[tuple[int, str | None, str, int]]:
    """Paragraph-aligned chunks that never cross a page. Drops running heads/footers and page numbers.
    A page without a PDF label takes its printed number from its running head (scanned books), or from its
    neighbours when the pages on both sides agree on the PDF-to-print offset."""
    norm = lambda t: re.sub(r"\d+", "", t.lower()).strip()
    counts = Counter(norm(t) for _, _, texts, _ in pages for t in set(texts) if len(t) < 100)
    repeated = {k for k, n in counts.items() if n >= max(4, len(pages) * 0.03)}

    def is_head(t: str) -> bool:  # chapter heads repeat on few pages, so a number next to the text lowers the bar
        if re.fullmatch(r"\d+|[ivxlc]+", t.lower()):
            return True
        return len(t) < 100 and (norm(t) in repeated or
                                 (bool(re.search(r"^\d{1,4}\b|\b\d{1,4}$", t)) and counts[norm(t)] >= 3))

    parsed = []
    for number, label, texts, ocr in pages:
        dropped = [t for t in texts if is_head(t)]
        keep = []
        for t in texts:
            if t in dropped:
                continue
            if keep and t[:1].islower() and not re.search(r"[.!?:;\"”’]$", keep[-1]):  # sentence split across blocks
                keep[-1] = keep[-1][:-1] + t if keep[-1].endswith("-") else f"{keep[-1]} {t}"
            else:
                keep.append(t)
        if not label and (m := re.search(r"^\d{1,4}\b|\b\d{1,4}$", " ".join(dropped))):
            label = m.group()
        parsed.append([number, label, keep, ocr])

    # OCR misreads page numbers ("700" for 100) and some pages have none: when the nearest labelled pages on
    # both sides agree on the PDF-to-print offset, that offset wins.
    offsets = {p[0]: int(p[1]) - p[0] for p in parsed if p[1] and p[1].isdigit()}
    known = sorted(offsets)
    for p in parsed:
        if p[1] and not p[1].isdigit():
            continue  # roman numerals etc. from the PDF's own labels
        i, j = bisect.bisect_left(known, p[0]), bisect.bisect_right(known, p[0])
        before = known[i - 1] if i > 0 else None
        after = known[j] if j < len(known) else None
        if before is not None and after is not None and offsets[before] == offsets[after]:
            p[1] = str(p[0] + offsets[before])

    chunks = []
    for number, label, keep, ocr in parsed:
        cur = ""
        for t in (p for t in keep for p in _split_long(t)):
            if cur and len(cur) + len(t) > CHUNK_CHARS:
                chunks.append((number, label, cur, ocr))
                cur = ""
            cur = f"{cur}\n\n{t}" if cur else t
        if cur:
            if len(cur) < 200 and chunks and chunks[-1][0] == number:
                chunks[-1] = (number, label, chunks[-1][2] + "\n\n" + cur, ocr)
            else:
                chunks.append((number, label, cur, ocr))
    return chunks


def _title(stem: str) -> str:
    stem = re.sub(r"\s*-\s*libgen\.li$", "", stem)
    return stem.split(" -- ")[0].replace("_", ":").strip()


def _load_titles() -> dict:
    path = ROOT / "titles.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def apply_titles() -> None:
    """Clean display titles/authors/categories from titles.json ({file name: [title, author, category]}); file
    names and PDF metadata are often junk ("libgen.li", "PDF Candy Desktop")."""
    overrides = _load_titles()
    con = db()
    for r in con.execute("SELECT id, path FROM books").fetchall():
        if (o := overrides.get(Path(r["path"]).name)):
            con.execute("UPDATE books SET title=?, author=?, category=coalesce(?, category) WHERE id=?",
                        (o[0], o[1], o[2] if len(o) > 2 else None, r["id"]))
    con.commit()


def set_meta(book_id: int, title: str, author: str | None, category: str | None) -> None:
    """Rename/recategorize a book in the database and in titles.json, so a rebuild keeps it."""
    con = db()
    b = find_book(con, book_id)
    con.execute("UPDATE books SET title=?, author=?, category=? WHERE id=?", (title, author, category, b["id"]))
    con.commit()
    titles = _load_titles()
    titles[Path(b["path"]).name] = [title, author, category]
    path = ROOT / "titles.json"
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(dict(sorted(titles.items())), indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def auto_categorize(report=print) -> None:
    """Give each uncategorized book the category of the categorized books its text is closest to on average."""
    con = db()
    ids, books, m = _matrix(con)
    cats = dict(con.execute("SELECT id, category FROM books WHERE category IS NOT NULL").fetchall())
    if not cats:
        return
    means = {bid: m[books == bid].mean(axis=0) for bid in set(books.tolist())}
    centroids = {}
    for cat in set(cats.values()):
        vecs = [means[bid] for bid, c in cats.items() if c == cat and bid in means]
        if vecs:
            v = np.mean(vecs, axis=0)
            centroids[cat] = v / np.linalg.norm(v)
    for r in con.execute("SELECT id, title FROM books WHERE category IS NULL").fetchall():
        if r["id"] in means:
            best = max(centroids, key=lambda c: float(centroids[c] @ means[r["id"]]))
            con.execute("UPDATE books SET category=? WHERE id=?", (best, r["id"]))
            report(f"category: {r['title']} -> {best}")
    con.commit()


def _name_key(path: Path) -> str:
    return re.sub(r"[^a-z0-9]", "", path.stem.lower())[:25]


def _ignore(con: sqlite3.Connection, path: Path, reason: str) -> None:
    con.execute("INSERT OR REPLACE INTO ignored(path, title, reason) VALUES (?,?,?)", (str(path), _title(path.stem), reason))
    con.commit()


def ingest(files: list[Path] | None = None, report=print) -> list[dict]:
    """Index new books. `files=None` scans BOOKS_DIR and skips anything in `ignored` (removed books, known
    duplicates); explicit `files` are always tried. Returns one {path, status, bookId, message} per file tried."""
    con = db()
    known = {r["path"] for r in con.execute("SELECT path FROM books")}
    seen_names = {_name_key(Path(p)): p for p in known}
    seen_text = {r["digest"]: r["id"] for r in con.execute("SELECT id, digest FROM books")}
    if files is None:
        skip = {r["path"] for r in con.execute("SELECT path FROM ignored")}
        files = [p for p in BOOKS_DIR.rglob("*") if str(p) not in skip]
    results: list[dict] = []

    def skipped(p: Path, reason: str, retry: bool = False) -> None:
        report(f"skip ({reason}): {p.name}")
        if not retry:  # transient failures stay out of `ignored` so a later scan tries again
            _ignore(con, p, reason)
        results.append({"path": str(p), "status": "skipped", "bookId": None, "message": reason})

    books = []
    for p in sorted(files, key=lambda p: (p.suffix.lower() != ".pdf", str(p))):  # PDFs win duplicates
        if p.suffix.lower() not in BOOK_TYPES or str(p) in known:
            continue
        if (twin := seen_names.get(_name_key(p))):
            skipped(p, f"duplicate of {Path(twin).name}")
            continue
        try:
            doc = pymupdf.open(p)
        except Exception as e:  # damaged or DRM-protected file
            skipped(p, f"cannot open: {e}", retry=True)
            continue
        if doc.needs_pass:
            skipped(p, "password-protected or DRM")
            continue
        if doc.page_count < MIN_PAGES:
            skipped(p, f"under {MIN_PAGES} pages")
            continue
        seen_names[_name_key(p)] = str(p)
        step = 20 if p.suffix.lower() == ".pdf" else doc.page_count  # EPUB re-layout per worker is costly
        jobs = [(str(p), s, min(s + step, doc.page_count)) for s in range(0, doc.page_count, step)]
        books.append((p, doc.page_count, (doc.metadata or {}).get("author") or None, jobs))

    with ProcessPoolExecutor(max_workers=max(1, (os.cpu_count() or 2) - 2)) as pool:
        futures = [(p, n, author, [pool.submit(_read_pages, j) for j in jobs]) for p, n, author, jobs in books]
        for i, (p, n, author, parts) in enumerate(futures, 1):
            report(f"reading {p.name} ({i}/{len(futures)})")
            try:
                pages = [pg for f in parts for pg in f.result()]
            except Exception as e:
                skipped(p, f"read failed: {e}", retry=True)
                continue
            ocr = sum(pg[3] for pg in pages)
            chunks = _chunk(pages)
            if not chunks:
                skipped(p, "no text found", retry=not shutil.which(TESSERACT))
                continue
            mid = len(chunks) // 2  # middle chunks: covers/front matter differ between copies of one book
            digest = hashlib.sha1("".join(c[2] for c in chunks[mid:mid + 10]).encode()).hexdigest()
            if digest in seen_text:
                twin = con.execute("SELECT title FROM books WHERE id=?", (seen_text[digest],)).fetchone()
                skipped(p, f"same text as {twin['title'] if twin else 'a book in this run'}")
                continue
            cur = con.execute("INSERT INTO books(path, title, author, pages, ocr_pages, digest) VALUES (?,?,?,?,?,?)",
                              (str(p), _title(p.stem), author, n, ocr, digest))
            seen_text[digest] = cur.lastrowid
            con.executemany("INSERT INTO chunks(book_id, page, label, text, ocr) VALUES (?,?,?,?,?)",
                            [(cur.lastrowid, *c) for c in chunks])
            con.execute("DELETE FROM ignored WHERE path=?", (str(p),))
            con.commit()
            report(f"+ {p.name}: {n} pages, {len(chunks)} chunks, {ocr} OCR pages")
            results.append({"path": str(p), "status": "added", "bookId": cur.lastrowid,
                            "message": f"{n} pages" + (f", {ocr} scanned" if ocr else "")})
    con.execute("INSERT INTO chunks_fts(chunks_fts) VALUES ('rebuild')")
    con.commit()
    apply_titles()
    embed_missing(con, report)
    auto_categorize(report)
    extract_figures(report)
    fetch_covers(book_ids=[r["bookId"] for r in results if r["status"] == "added"], report=report)
    return results


def remove_book(book_id: int) -> str:
    """Take a book out of the library: its text, figures, cover and progress. The file stays on disk and is
    listed in `ignored` so folder scans skip it; `ingest([path])` brings it back."""
    con = db()
    b = find_book(con, book_id)
    for table in ("chunks", "figures", "progress", "page_words"):
        con.execute(f"DELETE FROM {table} WHERE book_id=?", (b["id"],))
    con.execute("DELETE FROM books WHERE id=?", (b["id"],))
    con.execute("INSERT OR REPLACE INTO ignored(path, title, reason) VALUES (?,?,?)", (b["path"], b["title"], "removed"))
    con.execute("INSERT INTO chunks_fts(chunks_fts) VALUES ('rebuild')")
    con.execute("INSERT INTO figures_fts(figures_fts) VALUES ('rebuild')")
    _bump_vectors(con)
    con.commit()
    shutil.rmtree(FIGURES_DIR / str(b["id"]), ignore_errors=True)
    _cover_cache(b["id"]).unlink(missing_ok=True)
    return b["title"]


def embed_missing(con: sqlite3.Connection, report=print) -> None:
    rows = con.execute("SELECT id, text FROM chunks WHERE vec IS NULL").fetchall()
    for i in range(0, len(rows), 1024):  # commit per batch so an interrupted run resumes
        batch = rows[i:i + 1024]
        for r, v in zip(batch, _embedder().passage_embed([r["text"] for r in batch], batch_size=64)):
            con.execute("UPDATE chunks SET vec=? WHERE id=?", (np.asarray(v, np.float32).tobytes(), r["id"]))
        _bump_vectors(con)
        con.commit()
        report(f"embedded {i + len(batch)}/{len(rows)} passages")


# ---------- figures ----------

CAPTION_RE = re.compile(r"\s*(fig\.?|figure|chart|table|exhibit|diagram|illustration|plate|example)\b", re.I)


def _caption(blocks: list, r: pymupdf.Rect) -> str:
    """Text block within 40pt above/below the figure; prefer one that reads like a caption ("Figure 3.2 ...")."""
    near = [b for b in blocks if b[6] == 0 and b[2] > r.x0 and b[0] < r.x1
            and (0 <= b[1] - r.y1 <= 40 or 0 <= r.y0 - b[3] <= 40)]
    near.sort(key=lambda b: (not CAPTION_RE.match(b[4]), b[1] < r.y1))  # captions first, then below before above
    return _clean_block(near[0][4]) if near else ""


def _page_figures(job: tuple[str, int, int, int]) -> list[tuple]:
    """Worker: render every figure region of pages [start, end) to JPEG. A region is an embedded image or a
    cluster of vector drawings (charts, tables, notation), at least 1 inch square and 4% of the page.
    Scanned pages are skipped: the whole page is one image, so use page_image for those."""
    path, book_id, start, end = job
    doc = pymupdf.open(path)
    folder = FIGURES_DIR / str(book_id)
    folder.mkdir(parents=True, exist_ok=True)
    out = []
    for i in range(start, end):
        page = doc[i]
        if len(page.get_text().strip()) < 50:
            continue
        area = page.rect.get_area()
        rects = [pymupdf.Rect(x["bbox"]) & page.rect for x in page.get_image_info()] + page.cluster_drawings()
        merged: list[pymupdf.Rect] = []
        for r in sorted((r for r in rects if r.width >= 72 and r.height >= 72 and 0.04 * area <= r.get_area() <= 0.9 * area),
                        key=lambda r: -r.get_area()):
            for m in merged:
                if m.intersects(r):
                    m |= r
                    break
            else:
                merged.append(pymupdf.Rect(r))
        blocks = page.get_text("blocks")
        for n, r in enumerate(merged):
            labels = re.sub(r"\s+", " ", page.get_text(clip=r)).strip()
            if len(labels) > 800:  # a shaded sidebar or text box, not a figure
                continue
            file = folder / f"p{i + 1}_{n}.jpg"
            page.get_pixmap(dpi=150, clip=r).save(file, jpg_quality=80)
            out.append((book_id, i + 1, str(file), _caption(blocks, r), labels[:500]))
    return out


def extract_figures(report=print) -> None:
    """Save charts/diagrams/tables of every book not yet processed to figures/<book_id>/ and index their captions."""
    con = db()
    books = con.execute("SELECT id, path, pages, title FROM books WHERE figures_done IS NULL").fetchall()
    with ProcessPoolExecutor(max_workers=max(1, (os.cpu_count() or 2) - 2)) as pool:
        futures = []
        for b in books:
            step = 20 if b["path"].lower().endswith(".pdf") else b["pages"]
            futures.append((b, [pool.submit(_page_figures, (b["path"], b["id"], s, min(s + step, b["pages"])))
                                for s in range(0, b["pages"], step)]))
        for b, parts in futures:
            try:
                rows = [row for f in parts for row in f.result()]
            except Exception as e:
                report(f"figures failed, will retry: {b['title'][:60]}: {e}")
                continue
            con.executemany("INSERT INTO figures(book_id, page, path, caption, labels) VALUES (?,?,?,?,?)", rows)
            con.execute("UPDATE books SET figures_done=1 WHERE id=?", (b["id"],))
            con.commit()
            report(f"figures: {b['title'][:60]}: {len(rows)}")
    con.execute("INSERT INTO figures_fts(figures_fts) VALUES ('rebuild')")
    con.commit()


def find_figures(query: str = "", book: str | None = None, page: int | None = None, k: int = 10) -> list[sqlite3.Row]:
    """Figures whose caption or in-figure labels match the query; or all figures of a book/page."""
    con = db()
    book_id = find_book(con, book)["id"] if book else None
    words = _words(query)
    if words:  # captions outweigh in-figure labels
        sql = ("SELECT f.*, b.title FROM figures_fts x JOIN figures f ON f.id=x.rowid JOIN books b ON b.id=f.book_id "
               "WHERE figures_fts MATCH ?")
        args: list = [" OR ".join(f'"{w}"' for w in words)]
    else:
        sql, args = "SELECT f.*, b.title FROM figures f JOIN books b ON b.id=f.book_id WHERE 1", []
    if book_id:
        sql += " AND f.book_id=?"
        args.append(book_id)
    if page:
        sql += " AND f.page=?"
        args.append(page)
    if words:
        order = " ORDER BY bm25(figures_fts, 10.0, 1.0)"
    elif book_id:
        order = " ORDER BY f.page"
    else:  # whole library: captioned figures first, books mixed by a fixed hash so "show more" keeps the order
        order = " ORDER BY f.caption = '', (f.id * 2654435761) % 4294967296"
    return con.execute(sql + order + " LIMIT ?", (*args, k)).fetchall()


def figure_path(figure_id: int) -> str:
    row = db().execute("SELECT path FROM figures WHERE id=?", (figure_id,)).fetchone()
    if not row:
        raise ValueError(f"No figure #{figure_id}.")
    return row["path"]


def page_image(book: str, page: int, dpi: int = 110) -> bytes:
    """PNG of a whole page, rendered from the original file (for scans and checking OCR)."""
    b = find_book(db(), book)
    return pymupdf.open(b["path"])[page - 1].get_pixmap(dpi=dpi).tobytes("png")


# ---------- covers ----------

def _cover_cache(book_id: int) -> Path:
    return FIGURES_DIR / "covers" / f"{book_id}.jpg"


def _mobi_cover(path: str) -> bytes | None:
    """The image a MOBI marks as its cover (EXTH record 201); its first page is usually the copyright page."""
    import struct
    try:
        raw = Path(path).read_bytes()
        n = struct.unpack(">H", raw[76:78])[0]
        offsets = [struct.unpack(">I", raw[78 + 8 * i:82 + 8 * i])[0] for i in range(n)] + [len(raw)]
        rec0 = raw[offsets[0]:offsets[1]]
        first_image = struct.unpack(">I", rec0[16 + 0x5C:16 + 0x60])[0]
        exth = rec0[16 + struct.unpack(">I", rec0[20:24])[0]:]
        if exth[:4] != b"EXTH":
            return None
        pos = 12
        for _ in range(struct.unpack(">I", exth[8:12])[0]):
            kind, length = struct.unpack(">II", exth[pos:pos + 8])
            if kind == 201:
                i = first_image + struct.unpack(">I", exth[pos + 8:pos + 12])[0]
                return raw[offsets[i]:offsets[i + 1]]
            pos += length
    except (struct.error, IndexError, OSError):
        return None
    return None


def _to_jpeg(data: bytes, width: int = 1200) -> bytes:
    """Any image (JPEG, PNG, WebP, GIF...) as an RGB JPEG at most `width` pixels wide."""
    pix = pymupdf.Pixmap(data)
    if pix.n != 3 or pix.alpha:
        pix = pymupdf.Pixmap(pymupdf.csRGB, pix)
    if pix.width > width:
        pix = pymupdf.Pixmap(pix, width, round(pix.height * width / pix.width), None)
    return pix.tobytes("jpeg", jpg_quality=85)


def _own_cover(path: str) -> bytes:
    """The cover inside the file: a MOBI's embedded cover, else the first page (an EPUB's cover image) at ~900px."""
    if path.lower().endswith(".mobi") and (embedded := _mobi_cover(path)):
        return _to_jpeg(embedded)
    page = pymupdf.open(path)[0]
    zoom = min(4.0, 900 / page.rect.width)
    return page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom)).tobytes("jpeg", jpg_quality=85)


def cover_path(book_id: int) -> Path:
    """Cached cover file: the cover you (or fetch_cover) chose, else the cover inside the book file."""
    cache = _cover_cache(book_id)
    if not cache.exists():
        b = find_book(db(), book_id)
        chosen = COVERS_DIR / f"{Path(b['path']).name}.jpg"
        data = chosen.read_bytes() if chosen.exists() else _own_cover(b["path"])
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_bytes(data)
    return cache


def set_cover(book_id: int, image: bytes | None = None, page: int | None = None) -> None:
    """Use an uploaded image or one of the book's pages as its cover; with neither, go back to the file's own."""
    b = find_book(db(), book_id)
    chosen = COVERS_DIR / f"{Path(b['path']).name}.jpg"
    if image is not None:
        data = _to_jpeg(image)
    elif page is not None:
        data = pymupdf.open(b["path"])[page - 1].get_pixmap(dpi=110).tobytes("jpeg", jpg_quality=85)
    else:
        data = None
    if data:
        COVERS_DIR.mkdir(exist_ok=True)
        chosen.write_bytes(data)
    else:
        chosen.unlink(missing_ok=True)
    _cover_cache(b["id"]).unlink(missing_ok=True)


def _http(url: str) -> bytes:
    import urllib.request
    req = urllib.request.Request(url, headers={"User-Agent": "bookshelf/1.0 (personal library)"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read()


def _cover_ok(data: bytes) -> bool:
    """A real front cover: at least 200px wide and book-shaped (rejects placeholders and scanned spreads)."""
    try:
        pix = pymupdf.Pixmap(data)
    except Exception:
        return False
    return pix.width >= 200 and 0.5 <= pix.width / pix.height <= 0.85


def _thumb(data: bytes) -> np.ndarray:
    """24x36 grayscale pixels (0-255): enough to compare cover designs and spot near-blank pages."""
    pix = pymupdf.Pixmap(data)
    if pix.n != 1 or pix.alpha:
        pix = pymupdf.Pixmap(pymupdf.csGRAY, pix)
    return np.frombuffer(pymupdf.Pixmap(pix, 24, 36, None).samples, np.uint8).astype(float)


def _same_design(a: bytes, b: bytes) -> bool:
    x, y = _thumb(a), _thumb(b)
    x, y = (x - x.mean()) / (x.std() + 1e-6), (y - y.mean()) / (y.std() + 1e-6)
    return float((x * y).mean()) >= 0.6  # measured: same design 0.68-1.0, other editions below 0.3


def _looks_like_cover(data: bytes) -> bool:
    """False for blank, title and copyright pages: almost no dark pixels."""
    return (_thumb(data) < 200).mean() >= 0.08


def _cover_candidates(title: str, author: str | None, file_name: str):
    """Cover image URLs, best first: Apple Books artwork (HD), Open Library by the ISBN in the file name, Open
    Library by title and author. A result's main title (before ':' or '.') must have the same words as ours, and
    Apple results must also name the author."""
    import urllib.parse
    main_of = lambda t: re.split(r"[:.(\[]", t or "")[0]
    words = lambda s: set(re.findall(r"[a-z0-9]+", (s or "").lower())) - {"the", "a", "an", "of", "and", "to", "in", "for", "on"}
    main = main_of(title).strip()
    surname = re.sub(r"\(.*?\)", "", author or "").split(",")[0].split()[-1:]
    if surname:
        term = urllib.parse.urlencode({"term": f"{main} {surname[0]}", "entity": "ebook", "limit": 8})
        try:
            for it in json.loads(_http(f"https://itunes.apple.com/search?{term}"))["results"]:
                if words(main_of(it.get("trackName"))) == words(main) and surname[0].lower() in it.get("artistName", "").lower():
                    yield "Apple Books", re.sub(r"/\d+x\d+bb\.", "/1600x1600bb.", it["artworkUrl100"])
        except Exception:  # offline or rate-limited: try the next source
            pass
    if (m := re.search(r"isbn13 (\d{13})", file_name)):
        yield "Open Library", f"https://covers.openlibrary.org/b/isbn/{m.group(1)}-L.jpg?default=false"
    query = urllib.parse.urlencode({"title": main, "author": " ".join(surname), "fields": "title,cover_i", "limit": 5})
    try:
        for d in json.loads(_http(f"https://openlibrary.org/search.json?{query}"))["docs"]:
            if d.get("cover_i") and words(main_of(d.get("title"))) == words(main):
                yield "Open Library", f"https://covers.openlibrary.org/b/id/{d['cover_i']}-L.jpg?default=false"
    except Exception:
        pass


def fetch_cover(book_id: int, force: bool = False) -> str:
    """Pick and save a book's cover. force=True takes the first online match (the user asked for it). Otherwise
    the file's own cover wins unless the online one is the same design in HD, or the file's first page is not a
    cover at all; EPUB/MOBI covers are always the file's own. Returns what was chosen, for the log."""
    b = find_book(db(), book_id)
    own = _own_cover(b["path"])
    embedded = b["path"].lower().endswith((".epub", ".mobi"))
    if not force and embedded:
        set_cover(b["id"], own)
        return "cover inside the file"
    for source, url in _cover_candidates(b["title"], b["author"], Path(b["path"]).name):
        try:
            data = _http(url)
        except Exception:
            continue
        if not _cover_ok(data):
            continue
        hd = pymupdf.Pixmap(data).width >= 600
        if force or not _looks_like_cover(own) or (hd and _same_design(own, data)):
            set_cover(b["id"], data)
            return source + (" (HD)" if hd else "")
        set_cover(b["id"], own)
        return f"your edition's own cover ({source} only has another edition)"
    if force:
        raise LookupError("No matching cover found online.")
    set_cover(b["id"], own)
    return "your edition's own cover (none online)"


def fetch_covers(all_books: bool = False, book_ids: list[int] | None = None, report=print) -> None:
    """Choose covers for books without one yet (or the given books; all_books=True redoes every book)."""
    import time
    con = db()
    for b in con.execute("SELECT id, title, path FROM books ORDER BY title").fetchall():
        todo = b["id"] in book_ids if book_ids is not None else (
            all_books or not (COVERS_DIR / f"{Path(b['path']).name}.jpg").exists())
        if todo:
            report(f"cover: {b['title'][:50]}: {fetch_cover(b['id'])}")
            time.sleep(0.3)  # both APIs rate-limit bursts


def format_figures(rows) -> str:
    if not rows:
        return "NO FIGURES FOUND."
    return "\n".join(f"[figure {r['id']}] {r['title']}, p. {r['page']}: {r['caption'] or '(no caption)'}"
                     + (f" | labels: {r['labels'][:120]}" if r["labels"] else "") for r in rows)



# ---------- retrieval ----------

_models: dict = {}


def _load_model(cls, name: str):
    """Cached files first: a normal load contacts the hub on every start, which can take tens of seconds."""
    try:
        return cls(name, local_files_only=True)
    except Exception:
        return cls(name)


def _embedder():
    if "embed" not in _models:
        from fastembed import TextEmbedding
        _models["embed"] = _load_model(TextEmbedding, EMBED_MODEL)
    return _models["embed"]


def _reranker():
    if "rerank" not in _models:
        from fastembed.rerank.cross_encoder import TextCrossEncoder
        _models["rerank"] = _load_model(TextCrossEncoder, RERANK_MODEL)
    return _models["rerank"]


def _bump_vectors(con: sqlite3.Connection) -> None:
    """Generation counter for which chunks have vectors; call inside the write's transaction, before commit."""
    con.execute(f"PRAGMA user_version = {con.execute('PRAGMA user_version').fetchone()[0] + 1}")


def _matrix(con: sqlite3.Connection):
    # ponytail: whole-library brute-force cosine in RAM (~1.5 KB/chunk); move to sqlite-vec past ~1M chunks.
    # Generation in PRAGMA user_version, bumped by every write that changes chunk vectors, so other processes
    # (MCP server) notice too.
    key = con.execute("PRAGMA user_version").fetchone()[0]
    if _models.get("matrix_key") != key:
        rows = con.execute("SELECT id, book_id, vec FROM chunks WHERE vec IS NOT NULL").fetchall()
        m = np.frombuffer(b"".join(r["vec"] for r in rows), np.float32).reshape(len(rows), -1 if rows else 384)
        _models["matrix"] = (np.array([r["id"] for r in rows]), np.array([r["book_id"] for r in rows]),
                             m / np.linalg.norm(m, axis=1, keepdims=True))
        _models["matrix_key"] = key
    return _models["matrix"]


def find_book(con: sqlite3.Connection, query: str | int) -> sqlite3.Row:
    if str(query).isdigit():
        row = con.execute("SELECT * FROM books WHERE id=?", (int(query),)).fetchone()
        if row:
            return row
    words = re.findall(r"\w+", str(query).lower())
    rows = [r for r in con.execute("SELECT * FROM books")
            if all(w in f"{r['title']} {r['author'] or ''}".lower() for w in words)]
    if len(rows) == 1:
        return rows[0]
    if not rows:
        raise ValueError(f"No book matches {query!r}. Use list_books.")
    raise ValueError(f"{query!r} is ambiguous: " + "; ".join(f"[{r['id']}] {r['title']}" for r in rows))


def _scope(con, book: str | None, category: str | None) -> list[int] | None:
    """Book ids a search is limited to (one book, or every book in a category); None = whole library."""
    if book:
        return [find_book(con, book)["id"]]
    if category:
        ids = [r[0] for r in con.execute("SELECT id FROM books WHERE category=? COLLATE NOCASE", (category,))]
        if not ids:
            raise ValueError(f"No category {category!r}. Categories: " +
                             ", ".join(r[0] for r in con.execute("SELECT DISTINCT category FROM books WHERE category IS NOT NULL")))
        return ids
    return None


def _fts(con, match: str, book_ids: list[int] | None, limit: int) -> list[int]:
    sql = "SELECT c.id FROM chunks_fts f JOIN chunks c ON c.id=f.rowid WHERE chunks_fts MATCH ?"
    args: list = [match]
    if book_ids:
        sql += f" AND c.book_id IN ({','.join('?' * len(book_ids))})"
        args += book_ids
    return [r[0] for r in con.execute(sql + " ORDER BY bm25(chunks_fts) LIMIT ?", (*args, limit))]


def _words(text: str) -> list[str]:
    return re.findall(r"\w+", text)


def _rows(con, ids: list[int]) -> list[sqlite3.Row]:
    by_id = {r["id"]: r for r in con.execute(
        f"SELECT c.id, c.book_id, c.page, c.label, c.text, c.ocr, b.title, b.pages FROM chunks c JOIN books b ON b.id=c.book_id "
        f"WHERE c.id IN ({','.join('?' * len(ids))})", ids)}
    return [by_id[i] for i in ids if i in by_id]


def search(query: str, book: str | None = None, k: int = 8, category: str | None = None) -> list[sqlite3.Row]:
    """Hybrid search: BM25 + embeddings fused with reciprocal rank fusion, then cross-encoder rerank."""
    con = db()
    book_ids = _scope(con, book, category)
    words = _words(query)
    if not words:
        return []
    keyword = _fts(con, " OR ".join(f'"{w}"' for w in words), book_ids, 50)
    ids, books, m = _matrix(con)
    sims = m @ next(iter(_embedder().query_embed([query])))
    cand = np.flatnonzero(np.isin(books, book_ids)) if book_ids else np.arange(len(ids))
    semantic = ids[cand[np.argsort(-sims[cand])[:50]]].tolist()
    fused: Counter = Counter()
    for ranking in (keyword, semantic):
        for rank, cid in enumerate(ranking):
            fused[cid] += 1 / (60 + rank)
    rows = _rows(con, [cid for cid, _ in fused.most_common(30)])
    scores = list(_reranker().rerank(query, [r["text"] for r in rows]))
    return [r for _, r in sorted(zip(scores, rows), key=lambda x: -x[0])][:k]


def find_quote(text: str, book: str | None = None, category: str | None = None) -> list[sqlite3.Row]:
    """Exact phrase match (case, punctuation and whitespace insensitive). Empty list = quote not in library."""
    con = db()
    book_ids = _scope(con, book, category)
    words = _words(text)
    if not words:
        return []
    # FTS stems words ('runs' matches 'running'), so keep only chunks that contain the exact words.
    rows = _rows(con, _fts(con, '"' + " ".join(words) + '"', book_ids, 20))
    return [r for r in rows if _locate(r["text"], text)][:5]


def read_page(book: str, page: int, printed: bool = False) -> list[sqlite3.Row]:
    con = db()
    b = find_book(con, book)
    col = "label" if printed else "page"
    ids = [r[0] for r in con.execute(f"SELECT id FROM chunks WHERE book_id=? AND {col}=? ORDER BY id",
                                     (b["id"], str(page) if printed else page))]
    return _rows(con, ids)


def random_passage(book: str | None = None) -> sqlite3.Row | None:
    """A prose-looking passage: long enough, mostly letters (skips TOCs, indexes, tables)."""
    con = db()
    where, args = ("WHERE book_id=?", [find_book(con, book)["id"]]) if book else ("", [])
    ids = [r[0] for r in con.execute(f"SELECT id FROM chunks {where} ORDER BY random() LIMIT 100", args)]
    for r in _rows(con, ids):
        t = r["text"]
        if len(t) >= 400 and sum(c.isalpha() or c.isspace() for c in t) / len(t) > 0.9:
            return r
    return None


def log_progress(book: str, page: int | None = None, phrase: str | None = None,
                 medium: str = "paper", note: str | None = None) -> str:
    con = db()
    b = find_book(con, book)
    chunk_id = None
    if phrase:
        hits = find_quote(phrase, str(b["id"]))
        if not hits:
            near = search(phrase, str(b["id"]), k=3)
            return "Phrase not found exactly. Closest pages: " + ", ".join(f"p. {r['page']}" for r in near) + \
                ". Call again with page=N."
        page, chunk_id = hits[0]["page"], hits[0]["id"]
    if page is None:
        raise ValueError("Give page or phrase.")
    if not 1 <= page <= b["pages"]:
        raise ValueError(f"{b['title']} has pages 1-{b['pages']}.")
    con.execute("INSERT INTO progress(book_id, page, chunk_id, medium, note) VALUES (?,?,?,?,?)",
                (b["id"], page, chunk_id, medium, note))
    con.commit()
    return f"Logged {b['title']}: p. {page}/{b['pages']} ({100 * page // b['pages']}%) on {medium}."


def reading_status() -> list[sqlite3.Row]:
    """Latest progress entry per started book, most recent first."""
    return db().execute(
        "SELECT b.id, b.title, b.author, b.pages, p.page, p.chunk_id, p.medium, p.at, "
        "julianday('now','localtime')-julianday(p.at) AS days "
        "FROM progress p JOIN books b ON b.id=p.book_id WHERE p.id IN (SELECT max(id) FROM progress GROUP BY book_id) "
        "ORDER BY p.at DESC").fetchall()


def resume(book: str | None = None) -> str:
    con = db()
    if not book:
        rows = reading_status()
        if not rows:
            return "No progress logged yet."
        return "\n".join(f"[{r['id']}] {r['title']}: p. {r['page']}/{r['pages']} ({100 * r['page'] // r['pages']}%), "
                         f"{r['medium']}, {int(r['days'])} days ago" for r in rows)
    b = find_book(con, book)
    p = con.execute("SELECT * FROM progress WHERE book_id=? ORDER BY id DESC LIMIT 1", (b["id"],)).fetchone()
    if not p:
        return f"No progress logged for {b['title']}."
    anchor = p["chunk_id"] or con.execute("SELECT min(id) FROM chunks WHERE book_id=? AND page>=?",
                                          (b["id"], p["page"])).fetchone()[0]
    header = f"{b['title']}: you were on p. {p['page']}/{b['pages']} ({p['medium']}, {p['at']})."
    if anchor is None:  # logged page is past the last page with text
        return header
    ids = [r[0] for r in con.execute("SELECT id FROM chunks WHERE book_id=? AND id BETWEEN ? AND ? ORDER BY id",
                                     (b["id"], anchor - 1, anchor + 1))]
    return header + "\n\n" + format_rows(_rows(con, ids))


def list_books() -> str:
    rows = db().execute("SELECT id, title, author, pages, ocr_pages, category FROM books "
                        "ORDER BY category, title").fetchall()
    return "\n".join(f"[{r['id']}] {r['title']}" + (f" — {r['author']}" if r["author"] else "") +
                     f" ({r['category'] or 'uncategorized'}; {r['pages']} pages"
                     f"{', scanned/OCR' if r['ocr_pages'] > r['pages'] // 2 else ''})" for r in rows)


def format_rows(rows) -> str:
    if not rows:
        return "NOT FOUND."
    con = db()
    out = []
    for r in rows:
        figs = con.execute("SELECT id, caption FROM figures WHERE book_id=? AND page=?", (r["book_id"], r["page"])).fetchall()
        out.append(f"[chunk {r['id']}] {r['title']}, p. {r['page']}" + (f" (printed {r['label']})" if r["label"] else "")
                   + (" (OCR)" if r["ocr"] else "") + f"\n{r['text']}"
                   + "".join(f"\n[figure {f['id']} on this page: {f['caption'][:80] or 'no caption'}]" for f in figs))
    return "\n\n---\n\n".join(out)


# ---------- highlights and notes ----------
# Stored in notes.db by book file path + page + exact quote (+ a little preceding text to tell repeats apart), so
# they survive index rebuilds and removing/re-adding a book. A note without a quote is a page or book note.

COLORS = ("yellow", "green", "blue", "pink")
ANNOTATION_COLS = ("a.id, a.page, a.quote, a.prefix, a.note, a.color, a.created, a.updated, a.due, a.interval, "
                   "a.book_path, b.id AS book_id, b.title, b.category")


def _locate(text: str, phrase: str) -> re.Match | None:
    """`phrase` inside `text`, ignoring case, punctuation and line breaks between its words."""
    words = _words(phrase)
    return re.search(r"\b" + r"\W+".join(map(re.escape, words)) + r"\b", text, re.I) if words else None


def _embed_note(quote: str | None, note: str | None) -> bytes | None:
    text = "\n".join(t for t in (quote, note) if t)
    return np.asarray(next(iter(_embedder().passage_embed([text]))), np.float32).tobytes() if text else None


def add_annotation(book: str | int, page: int | None = None, quote: str | None = None, prefix: str = "",
                   note: str | None = None, color: str = "yellow") -> int:
    """Save a highlight (quote) and/or note. page=None means a note about the whole book."""
    if color not in COLORS:
        raise ValueError(f"Color must be one of {', '.join(COLORS)}.")
    if not (quote or note):
        raise ValueError("A highlight needs text, or a note needs content.")
    con = db()
    b = find_book(con, book)
    if page is not None and not 1 <= page <= b["pages"]:
        raise ValueError(f"{b['title']} has pages 1-{b['pages']}.")
    cur = con.execute("INSERT INTO annotations(book_path, page, quote, prefix, note, color, vec) VALUES (?,?,?,?,?,?,?)",
                      (b["path"], page, quote, prefix[-40:], note, color, _embed_note(quote, note)))
    con.commit()
    return cur.lastrowid


def capture(book: str | int, phrase: str, note: str | None = None, color: str = "yellow") -> int | None:
    """Highlight words typed from a book (e.g. a paper copy): finds the exact passage and page. None = not found."""
    con = db()
    b = find_book(con, book)
    for hit in find_quote(phrase, str(b["id"])):
        if (m := _locate(hit["text"], phrase)):
            return add_annotation(b["id"], hit["page"], m.group(), hit["text"][:m.start()], note, color)
    return None


def update_annotation(annotation_id: int, note: str | None = None, color: str | None = None) -> None:
    con = db()
    row = con.execute("SELECT quote, note, color FROM annotations WHERE id=?", (annotation_id,)).fetchone()
    if not row:
        raise ValueError(f"No highlight or note #{annotation_id}.")
    if color is not None and color not in COLORS:
        raise ValueError(f"Color must be one of {', '.join(COLORS)}.")
    note = row["note"] if note is None else (note.strip() or None)
    if not (row["quote"] or note):
        raise ValueError("A note without a highlight cannot be empty; delete it instead.")
    con.execute("UPDATE annotations SET note=?, color=?, vec=?, updated=datetime('now','localtime') WHERE id=?",
                (note, color or row["color"], _embed_note(row["quote"], note), annotation_id))
    con.commit()


def delete_annotation(annotation_id: int) -> None:
    con = db()
    con.execute("DELETE FROM annotations WHERE id=?", (annotation_id,))
    con.commit()


def annotations(book: str | int | None = None, page: int | None = None, query: str = "",
                category: str | None = None, color: str | None = None, limit: int = 300) -> list[sqlite3.Row]:
    """Highlights and notes, newest first; with a query, best matches first (meaning + exact words)."""
    con = db()
    sql = f"SELECT {ANNOTATION_COLS}, a.vec FROM annotations a LEFT JOIN books b ON b.path=a.book_path WHERE 1"
    args: list = []
    if book is not None:
        sql += " AND a.book_path=?"
        args.append(find_book(con, book)["path"])
    if page is not None:
        sql += " AND a.page=?"
        args.append(page)
    if category:
        sql += " AND b.category=? COLLATE NOCASE"
        args.append(category)
    if color:
        sql += " AND a.color=?"
        args.append(color)
    rows = con.execute(sql + " ORDER BY a.id DESC", args).fetchall()
    if query.strip():
        # ponytail: brute-force cosine over all notes in RAM; fine for tens of thousands of notes.
        q = np.asarray(next(iter(_embedder().query_embed([query]))), np.float32)
        words = [w.lower() for w in _words(query)]

        def score(r) -> float:
            text = f"{r['quote'] or ''} {r['note'] or ''}".lower()
            exact = sum(w in text for w in words) / max(1, len(words))
            v = np.frombuffer(r["vec"], np.float32) if r["vec"] else None
            return exact + (float(v @ q / np.linalg.norm(v) / np.linalg.norm(q)) if v is not None else 0)

        rows = sorted(rows, key=score, reverse=True)
    return rows[:limit]


def format_annotations(rows) -> str:
    if not rows:
        return "NO HIGHLIGHTS OR NOTES."
    out = []
    for r in rows:
        where = f"{r['title'] or Path(r['book_path']).stem + ' (removed)'}" + (f", p. {r['page']}" if r["page"] else ", whole book")
        kind = f"highlight {r['id']}, {r['color']}" if r["quote"] else f"note {r['id']}, written by the user (no quoted text)"
        out.append(f"[{kind}] {where} ({r['created'][:10]})"
                   + (f"\n> {r['quote']}" if r["quote"] else "") + (f"\nUser's note: {r['note']}" if r["note"] else ""))
    return "\n\n".join(out)


def export_markdown(book: str | int | None = None) -> str:
    """All highlights and notes as Markdown, grouped by category and book, in page order."""
    rows = sorted(annotations(book, limit=10**9), key=lambda r: (r["category"] or "~", r["title"] or "", r["page"] or 0, r["id"]))
    lines = ["# Highlights and notes", ""]
    category = title = None
    for r in rows:
        if r["category"] != category:
            category = r["category"]
            lines += [f"## {category or 'Uncategorized'}", ""]
        if r["title"] != title:
            title = r["title"]
            lines += [f"### {title or Path(r['book_path']).stem}", ""]
        if r["quote"]:
            lines += [f"> {line}" for line in r["quote"].splitlines()]
            lines.append(f"> — p. {r['page']}")
        else:
            lines.append(f"**Note{f' (p. {r['page']})' if r['page'] else ''}:**")
        if r["note"]:
            lines += ["", r["note"]]
        lines.append("")
    return "\n".join(lines)


# ---------- highlights on the original page ----------
# Words with their boxes (PDF points) per page: from the text layer, or from Tesseract for scanned pages (cached,
# ~1 s per scanned page the first time). Highlights are matched to words by their letters and digits only, so
# spacing, punctuation, hyphenation and line breaks between the stored text and the page do not matter.

def page_words(book: str | int, page: int) -> dict:
    """{"w", "h": page size in points, "words": [[x0, y0, x1, y1, text, line], ...]} in reading order."""
    con = db()
    b = find_book(con, book)
    if (row := con.execute("SELECT data FROM page_words WHERE book_id=? AND page=?", (b["id"], page)).fetchone()):
        return json.loads(row["data"])
    pg = pymupdf.open(b["path"])[page - 1]
    words = []
    if b["path"].lower().endswith(".pdf") and _needs_ocr(pg):
        scale = 72 / 300
        for line in _tesseract(pg, "tsv").splitlines()[1:]:
            f = line.split("\t")
            if len(f) == 12 and f[0] == "5" and f[11].strip():
                x, y, w, h = (int(v) * scale for v in f[6:10])
                words.append([x, y, x + w, y + h, f[11], f"{f[2]}.{f[3]}.{f[4]}"])
    else:
        words = [[x0, y0, x1, y1, t, f"{blk}.{ln}"] for x0, y0, x1, y1, t, blk, ln, _ in pg.get_text("words", sort=True)]
    data = {"w": round(pg.rect.width, 1), "h": round(pg.rect.height, 1),
            "words": [[round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1), t, ln] for x0, y0, x1, y1, t, ln in words]}
    con.execute("INSERT OR REPLACE INTO page_words VALUES (?,?,?)", (b["id"], page, json.dumps(data)))
    con.commit()
    return data


def _alnum(text: str) -> tuple[str, list[int]]:
    """Lowercase letters and digits of `text`, with each one's position in the (NFKC-normalized) text."""
    chars, pos = [], []
    for i, ch in enumerate(unicodedata.normalize("NFKC", text)):
        if ch.isalnum():
            chars.append(ch.lower())
            pos.append(i)
    return "".join(chars), pos


def _find(haystack: str, needle: str, before: str) -> int:
    """First occurrence of needle, preferring one preceded by `before` (the text just ahead of a highlight)."""
    first, at = -1, haystack.find(needle)
    while at >= 0:
        if first < 0:
            first = at
        if before and haystack[:at].endswith(before):
            return at
        at = haystack.find(needle, at + 1)
    return first


def _line_rects(words: list, indices: list[int]) -> list[list[float]]:
    """One box per line covering the given words."""
    rects: list[list[float]] = []
    last_line = None
    for i in indices:
        x0, y0, x1, y1, _, line = words[i]
        if line == last_line:
            r = rects[-1]
            r[:] = [min(r[0], x0), min(r[1], y0), max(r[2], x1), max(r[3], y1)]
        else:
            rects.append([x0, y0, x1, y1])
        last_line = line
    return rects


def page_highlights(book: str | int, page: int) -> dict:
    """Word boxes for the page plus where each of its highlights sits on it."""
    data = page_words(book, page)
    words = data["words"]
    owner: list[int] = []
    for i, w in enumerate(words):
        owner += [i] * len(_alnum(w[4])[0])
    text = _alnum("".join(w[4] for w in words))[0]
    highlights = []
    for a in annotations(book, page):
        quote = _alnum(a["quote"] or "")[0]
        if not quote or (at := _find(text, quote, _alnum(a["prefix"] or "")[0][-20:])) < 0:
            continue
        indices = sorted(set(owner[at:at + len(quote)]))
        highlights.append({"id": a["id"], "color": a["color"], "note": bool(a["note"]), "words": indices,
                           "rects": _line_rects(words, indices)})
    return {**data, "highlights": highlights}


def annotate_words(book: str | int, page: int, start: int, end: int, color: str = "yellow",
                   note: str | None = None) -> int:
    """Highlight words start..end (inclusive) as selected on the original page. Saves the matching stored text
    (so it also shows in Text view, search and review); words that are not in the stored text, like running
    heads, are saved as they appear on the page."""
    words = page_words(book, page)["words"]
    if not 0 <= start <= end < len(words):
        raise ValueError("Those words are not on this page.")
    picked = _alnum("".join(w[4] for w in words[start:end + 1]))[0]
    before = _alnum("".join(w[4] for w in words[max(0, start - 6):start]))[0]
    for r in read_page(str(find_book(db(), book)["id"]), page):
        s, pos = _alnum(r["text"])
        if picked and (at := _find(s, picked, before)) >= 0:
            a, z = pos[at], pos[at + len(picked) - 1] + 1
            return add_annotation(book, page, r["text"][a:z], r["text"][max(0, a - 40):a], note, color)
    return add_annotation(book, page, " ".join(w[4] for w in words[start:end + 1]), "", note, color)


def cloze(quote: str) -> dict | None:
    """Hide the quote's most distinctive word (rarest in English) for a recall question; None if too short."""
    from wordfreq import zipf_frequency
    candidates = [m for m in re.finditer(r"[A-Za-z][A-Za-z'-]{4,}", quote)]
    if len(_words(quote)) < 6 or not candidates:
        return None
    m = min(candidates, key=lambda m: zipf_frequency(m.group().lower(), "en") or 9)
    return {"before": quote[:m.start()], "answer": m.group(), "after": quote[m.end():]}


def next_review() -> sqlite3.Row | None:
    """One highlight that is due (never reviewed, or its interval has passed), picked at random among the due."""
    return db().execute(
        f"SELECT {ANNOTATION_COLS} FROM annotations a JOIN books b ON b.path=a.book_path "
        "WHERE a.quote IS NOT NULL AND (a.due IS NULL OR a.due <= date('now','localtime')) "
        "ORDER BY a.due IS NOT NULL, random() LIMIT 1").fetchone()


def answer_review(annotation_id: int, remembered: bool) -> int:
    """Spaced repetition, Leitner style: remembered doubles the gap (1, 2, 4... up to 180 days), missed resets it."""
    con = db()
    row = con.execute("SELECT interval FROM annotations WHERE id=?", (annotation_id,)).fetchone()
    if not row:
        raise ValueError(f"No highlight #{annotation_id}.")
    days = min(180, max(1, row["interval"] * 2)) if remembered else 1
    con.execute("UPDATE annotations SET interval=?, due=date('now','localtime',?) WHERE id=?",
                (days, f"+{days} days", annotation_id))
    con.commit()
    return days


# ---------- self-check ----------

def selfcheck(n: int = 30) -> None:
    """Sample real sentences; each must be found verbatim on its own page, and hybrid search should rank it top 3."""
    con = db()
    exact = top3 = tried = 0
    for r in con.execute("SELECT id, page, text FROM chunks WHERE length(text) > 600 ORDER BY random() LIMIT ?", (n,)):
        sentences = [s for s in re.split(r"(?<=[.!?])\s+", r["text"]) if len(_words(s)) >= 8]
        if not sentences:
            continue
        s = random.choice(sentences)
        tried += 1
        exact += any(h["id"] == r["id"] and h["page"] == r["page"] for h in find_quote(s))
        top3 += r["id"] in [h["id"] for h in search(s, k=3)]
    print(f"exact quote -> correct page: {exact}/{tried}; search top-3: {top3}/{tried}")
    assert exact == tried, "find_quote must locate every stored sentence on its page"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("ingest", help="index new PDFs/EPUBs under BOOKS_DIR")
    ad = sub.add_parser("add", help="index specific files (also restores removed books)"); ad.add_argument("files", nargs="+")
    rm = sub.add_parser("remove", help="take a book out of the library (the file stays)"); rm.add_argument("book")
    sub.add_parser("books")
    s = sub.add_parser("search"); s.add_argument("query"); s.add_argument("--book"); s.add_argument("-k", type=int, default=5)
    q = sub.add_parser("quote"); q.add_argument("text"); q.add_argument("--book")
    p = sub.add_parser("page"); p.add_argument("book"); p.add_argument("page", type=int); p.add_argument("--printed", action="store_true")
    r = sub.add_parser("random"); r.add_argument("--book")
    lg = sub.add_parser("log"); lg.add_argument("book"); lg.add_argument("--page", type=int); lg.add_argument("--phrase")
    lg.add_argument("--medium", default="paper", choices=["paper", "pdf", "kindle"])
    rs = sub.add_parser("resume"); rs.add_argument("book", nargs="?")
    sub.add_parser("selfcheck")
    sub.add_parser("figures", help="extract charts/diagrams for books not yet processed")
    sub.add_parser("titles", help="apply titles.json to the database")
    cv = sub.add_parser("covers", help="download HD covers (books without a chosen cover; --all refetches every book)")
    cv.add_argument("--all", action="store_true")
    fg = sub.add_parser("fig", help="find figures"); fg.add_argument("query", nargs="?", default="")
    fg.add_argument("--book"); fg.add_argument("--page", type=int)
    sh = sub.add_parser("show", help="open a figure in the default image viewer"); sh.add_argument("id", type=int)
    pi = sub.add_parser("pageimg", help="open a rendered page"); pi.add_argument("book"); pi.add_argument("page", type=int)
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")
    match a.cmd:
        case "ingest": ingest()
        case "add": ingest([Path(f).resolve() for f in a.files])
        case "remove": print(f"Removed {remove_book(a.book)}")
        case "books": print(list_books())
        case "search": print(format_rows(search(a.query, a.book, a.k)))
        case "quote": print(format_rows(find_quote(a.text, a.book)))
        case "page": print(format_rows(read_page(a.book, a.page, a.printed)))
        case "random": print(format_rows([x] if (x := random_passage(a.book)) else []))
        case "log": print(log_progress(a.book, a.page, a.phrase, a.medium))
        case "resume": print(resume(a.book))
        case "selfcheck": selfcheck()
        case "figures": extract_figures()
        case "titles": apply_titles()
        case "covers": fetch_covers(a.all)
        case "fig": print(format_figures(find_figures(a.query, a.book, a.page, k=30)))
        case "show": webbrowser.open(Path(figure_path(a.id)).resolve().as_uri())
        case "pageimg":
            out = Path(tempfile.gettempdir()) / "_page.png"
            out.write_bytes(page_image(a.book, a.page))
            webbrowser.open(out.resolve().as_uri())


if __name__ == "__main__":
    main()
