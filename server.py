"""HTTP API for the web UI: library data from bookshelf.py, chat through an omp RPC session.

Run: uv run server.py   (serves web/dist at http://127.0.0.1:8741 when built; `bun run dev` in web/ for development)
"""
import asyncio
import itertools
import functools
import json
import re
import shutil
import subprocess
import threading
from pathlib import Path
from queue import Queue
from typing import Literal
from urllib.parse import urlsplit

import pymupdf
import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

import bookshelf as b

ROOT = Path(__file__).parent
UPLOADS = b.BOOKS_DIR / "Added"  # inside BOOKS_DIR, so folder scans and rebuilds keep uploaded books
app = FastAPI(title="Bookshelf")
LOCAL_HOSTS = {"127.0.0.1", "localhost"}


def _hostname(value: str) -> str | None:
    try:
        return urlsplit(value if "//" in value else "//" + value).hostname
    except ValueError:
        return None


@app.middleware("http")
async def local_only(request: Request, call_next):
    """Block DNS rebinding (Host) and cross-site writes (Sec-Fetch-Site, else Origin). Scripts send neither header."""
    h = request.headers
    ok = _hostname(h.get("host", "")) in LOCAL_HOSTS
    if ok and request.method not in ("GET", "HEAD", "OPTIONS"):
        if site := h.get("sec-fetch-site"):
            ok = site in ("same-origin", "none")
        elif origin := h.get("origin"):
            ok = _hostname(origin) in LOCAL_HOSTS
    if not ok:
        return JSONResponse({"detail": "Forbidden."}, status_code=403)
    response = await call_next(request)
    response.headers["Content-Security-Policy"] = "img-src 'self' data: blob:"
    return response


class Jobs:
    """Library changes run one at a time on a background thread (they write the database and the FTS index)."""

    def __init__(self) -> None:
        self.items: dict[int, dict] = {}
        self.ids = itertools.count(1)
        self.queue: Queue = Queue()
        threading.Thread(target=self._run, daemon=True).start()

    def submit(self, kind: str, label: str, fn) -> dict:
        job = {"id": next(self.ids), "kind": kind, "label": label, "state": "queued", "detail": "", "results": []}
        self.items[job["id"]] = job
        self.queue.put((job, fn))
        return job

    def _run(self) -> None:
        while True:
            job, fn = self.queue.get()
            job["state"] = "running"
            try:
                job["results"] = fn(lambda text: job.__setitem__("detail", text)) or []
                job["state"], job["detail"] = "done", ""
            except Exception as e:  # surfaced in the UI; the worker keeps serving later jobs
                job["state"], job["detail"] = "error", str(e)


jobs = Jobs()


def _book(book_id: int):
    try:
        return b.find_book(b.db(), book_id)
    except ValueError as e:
        raise HTTPException(404, str(e)) from e


def _passage(r) -> dict:
    return {"id": r["id"], "bookId": r["book_id"], "title": r["title"], "page": r["page"], "label": r["label"],
            "text": r["text"], "ocr": bool(r["ocr"])}



# ---------- adding and removing books ----------

@app.get("/api/jobs")
def list_jobs():
    return sorted(jobs.items.values(), key=lambda j: -j["id"])[:20]


@app.post("/api/books/upload")
def upload(files: list[UploadFile] = File(...), title: str = Form(""), author: str = Form(""),
           category: str = Form("")):
    """Save books into BOOKS_DIR/Added and index them. Title/author apply when one file is uploaded; category to all
    (blank = picked automatically from the closest books)."""
    UPLOADS.mkdir(parents=True, exist_ok=True)
    targets: list[tuple[UploadFile, Path]] = []
    for f in files:
        name = Path(f.filename or "").name
        if not name or ":" in name or Path(name).suffix.lower() not in b.BOOK_TYPES:
            raise HTTPException(422, f"{name or 'File'}: only PDF, EPUB and MOBI files can be added.")
        dest = UPLOADS / name
        if dest.exists() or any(dest == t for _, t in targets):
            raise HTTPException(409, f"{name} is already in your books folder. If you removed that book, use "
                                     "“Add back” below; otherwise rename the file and upload again.")
        targets.append((f, dest))
    saved: list[Path] = []
    for f, dest in targets:
        part = dest.with_name(dest.name + ".part")
        with part.open("wb") as out:
            shutil.copyfileobj(f.file, out, 1 << 20)
        part.rename(dest)
        saved.append(dest)

    def run(report):
        results = b.ingest(saved, report)
        con = b.db()
        for r in (r for r in results if r["status"] == "added"):
            book = con.execute("SELECT * FROM books WHERE id=?", (r["bookId"],)).fetchone()
            one = len(saved) == 1 and title.strip()
            if one or category.strip():
                b.set_meta(book["id"], title.strip() if one else book["title"],
                           (author.strip() or None) if one else book["author"], category.strip() or book["category"])
        return results

    label = saved[0].name if len(saved) == 1 else f"{len(saved)} files"
    return jobs.submit("add", label, run)


@app.post("/api/books/scan")
def scan():
    return jobs.submit("scan", f"Scan {b.BOOKS_DIR}", lambda report: b.ingest(None, report))


@app.delete("/api/books/{book_id}")
def remove(book_id: int):
    title = _book(book_id)["title"]

    def run(report):
        report("removing")
        b.remove_book(book_id)
        return [{"path": "", "status": "removed", "bookId": book_id, "message": title}]

    return jobs.submit("remove", title, run)


@app.get("/api/books/ignored")
def ignored():
    rows = b.db().execute("SELECT path, title, reason, at FROM ignored ORDER BY at DESC").fetchall()
    return [{**dict(r), "exists": Path(r["path"]).exists()} for r in rows]


class RestoreIn(BaseModel):
    path: str


@app.post("/api/books/restore")
def restore(body: RestoreIn):
    row = b.db().execute("SELECT title FROM ignored WHERE path=?", (body.path,)).fetchone()
    if not row:
        raise HTTPException(404, "That file is not in the removed list.")
    if not Path(body.path).exists():
        raise HTTPException(404, "The file is no longer on disk.")
    return jobs.submit("add", row["title"], lambda report: b.ingest([Path(body.path)], report))


class BookIn(BaseModel):
    title: str = Field(min_length=1, max_length=300)
    author: str | None = Field(None, max_length=300)
    category: str | None = Field(None, max_length=100)


@app.patch("/api/books/{book_id}")
def update_book(book_id: int, body: BookIn):
    _book(book_id)
    b.set_meta(book_id, body.title.strip(), (body.author or "").strip() or None, (body.category or "").strip() or None)
    return {"ok": True}


# ---------- library ----------

@app.get("/api/books")
def books():
    status = {r["id"]: r for r in b.reading_status()}
    rows = b.db().execute("SELECT id, title, author, pages, ocr_pages, category FROM books ORDER BY title").fetchall()
    return [{"id": r["id"], "title": r["title"], "author": r["author"], "pages": r["pages"], "category": r["category"],
             "scanned": r["ocr_pages"] > r["pages"] // 2,
             "progress": {"page": s["page"], "medium": s["medium"], "at": s["at"]} if (s := status.get(r["id"])) else None}
            for r in rows]


@app.get("/api/books/{book_id}/cover.jpg")
def cover(book_id: int):
    _book(book_id)
    return FileResponse(b.cover_path(book_id), headers={"Cache-Control": "no-cache"})  # covers change; ids get reused


@app.post("/api/books/{book_id}/cover")
async def set_cover(book_id: int, image: UploadFile | None = File(None), page: int | None = Form(None)):
    """Upload an image, or send `page` to use one of the book's pages, as the cover."""
    book = _book(book_id)
    if image is None and page is None:
        raise HTTPException(422, "Send an image or a page.")
    if page is not None and not 1 <= page <= book["pages"]:
        raise HTTPException(422, f"{book['title']} has pages 1-{book['pages']}.")
    data = await image.read() if image is not None else None
    if data is not None and len(data) > 20 << 20:
        raise HTTPException(413, "Cover images must be under 20 MB.")
    try:
        b.set_cover(book_id, data, page)
    except (RuntimeError, ValueError) as e:  # PyMuPDF could not read the image
        raise HTTPException(422, f"Could not read that image: {e}") from e
    return {"ok": True}


@app.post("/api/books/{book_id}/cover/fetch")
def fetch_cover(book_id: int):
    """Look the book up on Apple Books and Open Library and use the first matching HD cover, even if it is
    another edition (the user asked for it; Reset cover goes back to the file's own)."""
    _book(book_id)
    try:
        return {"source": b.fetch_cover(book_id, force=True)}
    except LookupError as e:
        raise HTTPException(404, f"{e} Upload one, or use a page.") from e


@app.delete("/api/books/{book_id}/cover")
def reset_cover(book_id: int):
    _book(book_id)
    b.set_cover(book_id)
    return {"ok": True}


@app.get("/api/books/{book_id}/pages/{page:int}")
def page(book_id: int, page: int):
    book = _book(book_id)
    if not 1 <= page <= book["pages"]:
        raise HTTPException(404, f"{book['title']} has pages 1-{book['pages']}.")
    rows = b.read_page(str(book_id), page)
    figures = b.find_figures(book=str(book_id), page=page, k=50)
    return {"book": {"id": book["id"], "title": book["title"], "author": book["author"], "pages": book["pages"],
                     "category": book["category"]}, "page": page,
            "label": rows[0]["label"] if rows else None, "passages": [_passage(r) for r in rows],
            "figures": [{"id": f["id"], "caption": f["caption"]} for f in figures],
            "annotations": [_annotation(a) for a in b.annotations(book_id, page)]}


@app.get("/api/books/{book_id}/pages/{page}.png")
def page_png(book_id: int, page: int, dpi: int = Query(130, ge=40, le=200)):
    book = _book(book_id)
    if not 1 <= page <= book["pages"]:
        raise HTTPException(404, "No such page.")
    return Response(b.page_image(str(book_id), page, dpi), media_type="image/png",
                    headers={"Cache-Control": "no-cache"})


@app.get("/api/search")
def search(q: str, mode: Literal["meaning", "exact"] = "meaning", book: int | None = None, k: int = 12,
           category: str | None = None):
    book_q = str(book) if book else None
    try:
        rows = b.search(q, book_q, k, category) if mode == "meaning" else b.find_quote(q, book_q, category)
    except ValueError as e:
        raise HTTPException(404, str(e)) from e
    return [_passage(r) for r in rows]


@app.get("/api/random")
def random(book: int | None = None):
    row = b.random_passage(str(book) if book else None)
    if not row:
        raise HTTPException(404, "No prose passage found.")
    return _passage(row)


@app.get("/api/today")
def today():
    con = b.db()
    reading = []
    for s in b.reading_status():
        anchor = s["chunk_id"] or con.execute("SELECT min(id) FROM chunks WHERE book_id=? AND page>=?",
                                              (s["id"], s["page"])).fetchone()[0]
        text = con.execute("SELECT text FROM chunks WHERE id=?", (anchor,)).fetchone() if anchor else None
        reading.append({"id": s["id"], "title": s["title"], "author": s["author"], "pages": s["pages"],
                        "page": s["page"], "medium": s["medium"], "days": int(s["days"]),
                        "excerpt": text["text"][:320] if text else ""})
    days = con.execute("SELECT count(DISTINCT date(at)) FROM progress WHERE at >= datetime('now','localtime','-6 days','start of day')").fetchone()[0]
    return {"reading": reading, "daysThisWeek": days}


class ProgressIn(BaseModel):
    bookId: int
    page: int | None = Field(None, ge=1)
    phrase: str | None = Field(None, min_length=3, max_length=500)
    medium: Literal["paper", "pdf", "kindle"] = "paper"


@app.post("/api/progress")
def progress(body: ProgressIn):
    if body.page is None and not body.phrase:
        raise HTTPException(422, "Give a page or a phrase.")
    book = str(body.bookId)
    if body.phrase and not body.page and not b.find_quote(body.phrase, book):
        pages: dict[int, dict] = {}
        for r in b.search(body.phrase, book, k=6):
            pages.setdefault(r["page"], {"page": r["page"], "label": r["label"], "text": r["text"][:160]})
        raise HTTPException(404, {"message": "Those words are not on any page word for word. Closest pages:",
                                  "candidates": list(pages.values())[:3]})
    message = b.log_progress(book, body.page, body.phrase, body.medium)
    row = b.db().execute("SELECT page FROM progress WHERE book_id=? ORDER BY id DESC LIMIT 1", (body.bookId,)).fetchone()
    return {"message": message, "page": row["page"]}


# ---------- figures ----------

@functools.cache
def _size(path: str) -> tuple[int, int]:
    pix = pymupdf.Pixmap(path)
    return pix.width, pix.height


@app.get("/api/figures")
def figures(q: str = "", book: int | None = None, limit: int = Query(60, ge=1, le=500)):
    rows = b.find_figures(q, str(book) if book else None, None, limit)
    return [{"id": r["id"], "bookId": r["book_id"], "title": r["title"], "page": r["page"], "caption": r["caption"],
             "width": (s := _size(r["path"]))[0], "height": s[1]} for r in rows]


@app.get("/api/figures/{figure_id}.jpg")
def figure(figure_id: int):
    try:
        return FileResponse(b.figure_path(figure_id), headers={"Cache-Control": "no-cache"})
    except ValueError as e:
        raise HTTPException(404, str(e)) from e


# ---------- highlights, notes, review ----------

def _annotation(r) -> dict:
    return {"id": r["id"], "bookId": r["book_id"], "title": r["title"] or Path(r["book_path"]).stem + " (removed)",
            "category": r["category"], "page": r["page"], "quote": r["quote"], "prefix": r["prefix"] or "",
            "note": r["note"], "color": r["color"], "created": r["created"], "updated": r["updated"]}


def _one(annotation_id: int) -> dict:
    row = b.db().execute(f"SELECT {b.ANNOTATION_COLS} FROM annotations a LEFT JOIN books b ON b.path=a.book_path "
                         "WHERE a.id=?", (annotation_id,)).fetchone()
    if not row:
        raise HTTPException(404, f"No highlight or note #{annotation_id}.")
    return _annotation(row)


Color = Literal["yellow", "green", "blue", "pink"]


@app.get("/api/annotations")
def list_annotations(book: int | None = None, page: int | None = None, q: str = "", category: str | None = None,
                     color: Color | None = None):
    return [_annotation(r) for r in b.annotations(book, page, q, category, color)]


class AnnotationIn(BaseModel):
    bookId: int
    page: int | None = Field(None, ge=1)
    quote: str | None = Field(None, max_length=5000)
    prefix: str = Field("", max_length=200)
    note: str | None = Field(None, max_length=20000)
    color: Color = "yellow"


@app.post("/api/annotations")
def create_annotation(body: AnnotationIn):
    try:
        return _one(b.add_annotation(body.bookId, body.page, body.quote or None, body.prefix,
                                     (body.note or "").strip() or None, body.color))
    except ValueError as e:
        raise HTTPException(422, str(e)) from e


class CaptureIn(BaseModel):
    bookId: int
    phrase: str = Field(min_length=3, max_length=5000)
    note: str | None = Field(None, max_length=20000)
    color: Color = "yellow"


@app.get("/api/books/{book_id}/pages/{page:int}/words")
def page_words(book_id: int, page: int):
    """Word boxes and highlight positions for drawing and selecting on the original page image."""
    book = _book(book_id)
    if not 1 <= page <= book["pages"]:
        raise HTTPException(404, f"{book['title']} has pages 1-{book['pages']}.")
    return b.page_highlights(book_id, page)


class WordsIn(BaseModel):
    bookId: int
    page: int = Field(ge=1)
    start: int = Field(ge=0)
    end: int = Field(ge=0)
    color: Color = "yellow"
    note: str | None = Field(None, max_length=20000)


@app.post("/api/annotations/words")
def annotate_words(body: WordsIn):
    """Highlight a run of words selected on the original page image."""
    try:
        return _one(b.annotate_words(body.bookId, body.page, min(body.start, body.end), max(body.start, body.end),
                                     body.color, (body.note or "").strip() or None))
    except ValueError as e:
        raise HTTPException(422, str(e)) from e


@app.post("/api/annotations/capture")
def capture(body: CaptureIn):
    """Highlight words typed from a book (e.g. paper): exact match, else the closest pages to choose from."""
    note = (body.note or "").strip() or None
    if (annotation_id := b.capture(body.bookId, body.phrase, note, body.color)) is not None:
        return _one(annotation_id)
    pages: dict[int, dict] = {}
    for r in b.search(body.phrase, str(body.bookId), k=6):
        pages.setdefault(r["page"], {"page": r["page"], "label": r["label"], "text": r["text"][:160]})
    raise HTTPException(404, {"message": "Those words are not on any page word for word. Pick the page to save them on:",
                              "candidates": list(pages.values())[:3]})


class AnnotationPatch(BaseModel):
    note: str | None = Field(None, max_length=20000)
    color: Color | None = None


@app.patch("/api/annotations/{annotation_id}")
def update_annotation(annotation_id: int, body: AnnotationPatch):
    _one(annotation_id)
    try:
        b.update_annotation(annotation_id, body.note, body.color)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
    return _one(annotation_id)


@app.delete("/api/annotations/{annotation_id}")
def delete_annotation(annotation_id: int):
    _one(annotation_id)
    b.delete_annotation(annotation_id)
    return {"ok": True}


@app.get("/api/annotations/export.md")
def export_annotations(book: int | None = None):
    return Response(b.export_markdown(book), media_type="text/markdown; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="highlights-and-notes.md"'})


@app.get("/api/review")
def review():
    row = b.next_review()
    return {"annotation": _annotation(row), "cloze": b.cloze(row["quote"])} if row else None


class ReviewIn(BaseModel):
    remembered: bool


@app.post("/api/review/{annotation_id}")
def review_answer(annotation_id: int, body: ReviewIn):
    _one(annotation_id)
    return {"days": b.answer_review(annotation_id, body.remembered)}


# ---------- quote verification ----------

class VerifyIn(BaseModel):
    text: str = Field(min_length=1, max_length=5000)


CITATION = re.compile(r"\(\s*\*?(?:[^()]|\([^()]*\))*?\bp\.\s*\d+(?:[^()]|\([^()]*\))*\)\s*$")


@app.post("/api/verify")
def verify(body: VerifyIn):
    """A quote is verified when it, or every sentence of it (ellipses split it too), is in the library."""
    text = CITATION.sub("", body.text.strip()).strip().strip("\"“”'‘’ ")
    if hits := b.find_quote(text):
        return {"status": "verified", "hits": [_passage(h) for h in hits[:3]]}
    parts = [p for p in re.split(r"(?<=[.!?])\s+|\s*(?:\.\.\.|…)\s*", text) if len(b._words(p)) >= 4]
    found = [b.find_quote(p) for p in parts]
    if parts and all(found):
        return {"status": "verified", "hits": [_passage(f[0]) for f in found][:3]}
    return {"status": "partial" if any(found) else "not_found", "hits": [_passage(f[0]) for f in found if f][:3]}


# ---------- chat (omp RPC) ----------

class OmpChat:
    """One long-lived `omp --mode rpc` process. Only bookshelf MCP tools are enabled; omp handles accounts,
    rotation and retries. One prompt runs at a time."""

    def __init__(self) -> None:
        self.proc: subprocess.Popen | None = None
        self.pending: dict[str, asyncio.Future] = {}
        self.listener: tuple[asyncio.AbstractEventLoop, asyncio.Queue] | None = None
        self.lock = asyncio.Lock()
        self.seq = 0

    def _start(self) -> None:
        if self.proc and self.proc.poll() is None:
            return
        omp = shutil.which("omp")
        if not omp:
            raise HTTPException(503, "Chat in the app needs omp (https://omp.sh). Without it, chat with your books "
                                     "from Claude Desktop or Claude Code instead (see the README).")
        self.proc = subprocess.Popen(
            [omp, "--mode", "rpc", "--no-ui", "--no-tools", "--no-skills", "--no-rules", "--no-extensions",
             "--approval-mode", "write", "--session-dir", str(ROOT / ".chat"), "--continue",
             "--system-prompt", str(ROOT / "chat_prompt.md")],
            cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        threading.Thread(target=self._read, args=(self.proc,), daemon=True).start()

    def _read(self, proc: subprocess.Popen) -> None:
        assert proc.stdout
        for line in proc.stdout:
            try:
                frame = json.loads(line)
            except json.JSONDecodeError:
                continue
            fid = frame.get("id")
            if frame.get("type") == "response" and fid in self.pending:
                fut = self.pending.pop(fid)
                fut.get_loop().call_soon_threadsafe(self._resolve, fut, frame)
            if self.listener:
                loop, queue = self.listener
                loop.call_soon_threadsafe(queue.put_nowait, frame)
        # EOF: omp died. Release every waiter so the lock is not held forever.
        for fid, fut in list(self.pending.items()):
            self.pending.pop(fid, None)
            fut.get_loop().call_soon_threadsafe(self._resolve, fut, HTTPException(502, "omp stopped."))
        if self.listener:
            loop, queue = self.listener
            loop.call_soon_threadsafe(queue.put_nowait, {"type": "omp_exit"})

    @staticmethod
    def _resolve(fut: asyncio.Future, result) -> None:
        if fut.done():
            return
        if isinstance(result, Exception):
            fut.set_exception(result)
        else:
            fut.set_result(result)

    def _send(self, frame: dict) -> None:
        self._start()
        assert self.proc and self.proc.stdin
        try:
            self.proc.stdin.write((json.dumps(frame) + "\n").encode())
            self.proc.stdin.flush()
        except OSError as e:
            raise HTTPException(503, "omp is not running. Try again.") from e

    async def call(self, frame: dict) -> dict:
        self.seq += 1
        fid = f"c{self.seq}"
        fut = asyncio.get_running_loop().create_future()
        self.pending[fid] = fut
        try:
            self._send({**frame, "id": fid})
            resp = await asyncio.wait_for(fut, 60)
        except asyncio.TimeoutError:
            raise HTTPException(504, "omp did not answer.") from None
        finally:
            self.pending.pop(fid, None)
        if not resp.get("success", False):
            raise HTTPException(502, resp.get("error", "omp error"))
        return resp.get("data") or {}

    async def prompt(self, message: str):
        async with self.lock:
            queue: asyncio.Queue = asyncio.Queue()
            self.listener = (asyncio.get_running_loop(), queue)
            self.seq += 1
            pid = f"p{self.seq}"
            try:
                self._send({"id": pid, "type": "prompt", "message": message})
                while True:
                    frame = await queue.get()
                    if event := self._map(frame, pid):
                        yield event
                        if event["t"] == "done":
                            return
            finally:
                self.listener = None

    @staticmethod
    def _map(frame: dict, pid: str) -> dict | None:
        kind = frame.get("type")
        if kind == "message_start" and (frame.get("message") or {}).get("role") == "assistant":
            return {"t": "break"}
        if kind == "message_update":
            event = frame.get("assistantMessageEvent") or {}
            if event.get("type") == "text_delta":
                return {"t": "text", "d": event.get("delta", "")}
        if kind == "tool_execution_start":
            name, args = frame.get("toolName", ""), frame.get("args") or {}
            return {"t": "tool", "name": re.sub(r"^mcp__bookshelf_", "", name), "media": _media(name, args)}
        if kind == "omp_exit":
            return {"t": "done", "status": "error", "error": "omp stopped. Send the message again."}
        if kind == "prompt_result" and frame.get("id") == pid:
            return {"t": "done", "status": frame.get("status"), "error": (frame.get("error") or {}).get("message")}
        if kind == "response" and frame.get("id") == pid and not frame.get("success", True):
            return {"t": "done", "status": "error", "error": frame.get("error")}
        return None


chat_session = OmpChat()


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=20000)


@app.post("/api/chat")
async def chat(body: ChatIn):
    if chat_session.lock.locked():
        raise HTTPException(409, "A reply is still running.")

    async def stream():
        async for event in chat_session.prompt(body.message):
            yield f"data: {json.dumps(event)}\n\n"

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@app.post("/api/chat/abort")
async def chat_abort():
    await chat_session.call({"type": "abort"})
    return {"ok": True}


@app.post("/api/chat/new")
async def chat_new():
    if chat_session.lock.locked():
        raise HTTPException(409, "A reply is still running.")
    # Reuse the open chat while it is still empty, so repeated clicks don't pile up blank sessions.
    current = (await chat_session.call({"type": "get_state"})).get("sessionId")
    if any(_session_summary(p) for p in CHAT_DIR.glob(f"*{current}.jsonl")):
        await chat_session.call({"type": "new_session"})
    return {"ok": True}


CHAT_DIR = ROOT / ".chat"


def _session_summary(path: Path) -> dict | None:
    """Title (first question), last activity and size of one saved conversation; None if it has no messages yet."""
    title, updated, count = "", "", 0
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if entry.get("type") == "title" and entry.get("title"):
            title = entry["title"]
        message = entry.get("message") or {}
        if entry.get("type") == "message" and message.get("role") in ("user", "assistant"):
            count += 1
            updated = entry.get("timestamp") or updated
            if not title and message["role"] == "user":
                title = " ".join(_text(message.get("content")).split())
    if not count:
        return None
    return {"id": path.stem.rsplit("_", 1)[-1], "title": title[:90] or "Untitled chat", "updated": updated,
            "messages": count}


def _session_path(session_id: str) -> Path:
    matches = [p for p in CHAT_DIR.glob("*.jsonl") if p.stem.rsplit("_", 1)[-1] == session_id]
    if not matches:
        raise HTTPException(404, "That chat no longer exists.")
    return matches[0]


@app.get("/api/chat/sessions")
async def chat_sessions():
    """Saved conversations, newest activity first, and which one is open."""
    current = (await chat_session.call({"type": "get_state"})).get("sessionId")
    sessions = [s for p in CHAT_DIR.glob("*.jsonl") if (s := _session_summary(p))]
    sessions.sort(key=lambda s: s["updated"], reverse=True)
    return {"current": current, "sessions": sessions}


@app.post("/api/chat/sessions/{session_id}/open")
async def chat_open(session_id: str):
    if chat_session.lock.locked():
        raise HTTPException(409, "A reply is still running.")
    await chat_session.call({"type": "switch_session", "sessionPath": str(_session_path(session_id))})
    return {"ok": True}


@app.delete("/api/chat/sessions/{session_id}")
async def chat_delete(session_id: str):
    """Delete a saved conversation. Deleting the open one starts a new chat first."""
    if chat_session.lock.locked():
        raise HTTPException(409, "A reply is still running.")
    path = _session_path(session_id)
    if (await chat_session.call({"type": "get_state"})).get("sessionId") == session_id:
        await chat_session.call({"type": "new_session"})
    path.unlink(missing_ok=True)
    return {"ok": True}


def _text(content) -> str:
    if isinstance(content, str):
        return content
    return "\n\n".join(p.get("text", "") for p in content or [] if p.get("type") == "text")


def _media(name: str, args: dict) -> dict | None:
    """Figures and pages the agent opened; the UI shows them inline."""
    name = re.sub(r"^mcp__bookshelf_", "", name)
    if name == "show_figure" and "figure_id" in args:
        return {"kind": "figure", "id": args["figure_id"]}
    if name == "page_image" and "page" in args:
        try:
            return {"kind": "page", "bookId": b.find_book(b.db(), args.get("book", ""))["id"], "page": args["page"]}
        except ValueError:
            return None
    return None


@app.get("/api/chat/history")
async def chat_history():
    data = await chat_session.call({"type": "get_messages"})
    out: list[dict] = []
    for m in data.get("messages", []):
        role = m.get("role")
        if role not in ("user", "assistant"):
            continue
        text = _text(m.get("content")).strip()
        media = [x for p in (m.get("content") if isinstance(m.get("content"), list) else [])
                 if p.get("type") == "toolCall" and (x := _media(p.get("name", ""), p.get("arguments") or {}))]
        if not text and not media:
            continue
        if out and out[-1]["role"] == role == "assistant":  # tool calls split one reply into several messages
            out[-1]["text"] = "\n\n".join(t for t in (out[-1]["text"], text) if t)
            out[-1]["media"] += media
        else:
            out.append({"role": role, "text": text, "media": media})
    return out


DIST = ROOT / "web" / "dist"
if DIST.exists():
    app.mount("/", StaticFiles(directory=DIST, html=True), name="web")

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8741)
