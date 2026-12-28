"""Download a public-domain text and save it as a small PDF in books/ so you can try the app.

Run: uv run make_sample.py
Source: "Alice's Adventures in Wonderland" by Lewis Carroll, Project Gutenberg #11 (public domain).
Nothing is downloaded or written until you run this. The PDF is ignored by git.
"""
import textwrap
import urllib.request

import pymupdf

import bookshelf as b

URL = "https://www.gutenberg.org/cache/epub/11/pg11.txt"
LINES_PER_PAGE = 38

text = urllib.request.urlopen(URL, timeout=30).read().decode("utf-8-sig").replace("\r\n", "\n")
start = text.rindex("CHAPTER I.", 0, text.index("CHAPTER IV.", 5000))  # the heading in the body, not the contents list
body = text[start:text.index("CHAPTER IV.", start + 5000)]  # the first three chapters

lines = []
for para in body.split("\n\n"):
    lines += textwrap.wrap(" ".join(para.split()), 62) + [""]

b.BOOKS_DIR.mkdir(exist_ok=True)
doc = pymupdf.open()
doc.set_metadata({"title": "Alice's Adventures in Wonderland (sample)", "author": "Lewis Carroll"})
for i in range(0, len(lines), LINES_PER_PAGE):
    page = doc.new_page(width=400, height=600)
    page.insert_text((40, 50), "\n".join(lines[i:i + LINES_PER_PAGE]), fontsize=10, fontname="tiro", lineheight=1.4)
out = b.BOOKS_DIR / "alice-sample.pdf"
doc.save(out)
print(f"Wrote {out} ({len(doc)} pages). Now run: uv run bookshelf.py ingest")
