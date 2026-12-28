# Bookshelf

Bookshelf is a personal library for the books you own. It indexes your PDFs, EPUBs and MOBIs page by page, searches them by meaning and by exact words, and lets an AI assistant quote them with the real page number. It has a Python backend, a React web app and an MCP server.

## Why

When an AI quotes a book from memory, the quote is often wrong, and the page is usually made up. I wanted quotes that come with the page they sit on, checked against the source. Here the assistant can only quote text it got back from a tool. Every quote can be looked up again with `find_quote`. If the words are not in your books, it says NOT FOUND.

## How it works

**Ingestion** (`bookshelf.py`, Python). PyMuPDF reads each file page by page. Pages with no text layer are OCR'd with the Tesseract CLI and marked `(OCR)`. Text is cleaned (hyphenation, split words) and cut into chunks of about 1200 characters. Each chunk keeps its PDF page and the printed page number when the page or its running header has one. Duplicates, files under 5 pages and DRM-locked files are skipped and listed. Figures (images and clusters of vector drawings) are saved as JPEGs with their captions. Covers come from the file, or from Apple Books and Open Library when they match your edition.

**Index.** Everything lives in SQLite. `library.db` holds books, chunks, an FTS5 full-text index, embeddings, figures and reading progress. `notes.db` holds your highlights and notes. It is separate, so rebuilding the index never touches it. Embeddings use `BAAI/bge-small-en-v1.5` through fastembed and run locally.

**Search.** `search` runs keyword search (BM25) and embedding search, merges the two rankings with reciprocal rank fusion, then reranks the top 30 with a cross-encoder (`ms-marco-MiniLM-L-6-v2`). `find_quote` needs the same words in the same order on one page. It ignores case, punctuation and line breaks.

**Highlights on the original page.** Word boxes come from the PDF text layer or from Tesseract. A highlight is matched to those words by its letters and digits, so it shows in both the page image and the text view.

**Chat.** The web app's Chat tab talks to the library through [omp](https://omp.sh) (`omp --mode rpc`, only the bookshelf tools enabled, system prompt in `chat_prompt.md`). Each quote in a reply is checked against the library and marked verified or not found. Chat is optional. The rest of the app does not need omp.

### MCP tools

`mcp_server.py` is a stdio MCP server. It works with Claude Desktop, Claude Code and omp.

| Tool | What it does |
| --- | --- |
| `search` | Passages by meaning or keywords, across the library, one book or one category |
| `find_quote` | Exact phrase lookup. Returns the page, or NOT FOUND |
| `read_page` | Full text of one page, by PDF page or printed page |
| `random_passage` | One random prose passage |
| `list_books` | Books with ids, titles, authors, categories and page counts |
| `my_notes` | Your highlights and notes, best matches first |
| `save_highlight` | Saves a highlight. The words must exist in the book |
| `add_note` | Saves a note on a book or a page |
| `log_progress` | Records where you are, by page or by a phrase from your paper copy |
| `resume` | Reading status of every started book, or the text around where you stopped |
| `find_figures` | Charts, diagrams and tables, searched by caption |
| `show_figure` | The saved image of one figure |
| `page_image` | A picture of one page from the original file |

### Web app

Views: Today (a random passage, a highlight to review, resume cards), Library, Reader (original page with highlights, text view, speed reading), Search, Figures, Notes (with Markdown export) and Chat.

## Stack

- Python 3.12+, [uv](https://docs.astral.sh/uv/), PyMuPDF, fastembed, NumPy, SQLite (FTS5), FastAPI, uvicorn, the `mcp` SDK
- React 19, TypeScript, Vite, Tailwind CSS 4, shadcn/ui and React Bits components, built with Bun
- Tesseract for scanned books (optional)

## Setup

You need Git, uv and Bun. Tesseract is only needed for scanned books.

```
git clone https://github.com/7LI7W7N/bookshelf.git
cd bookshelf
cd web && bun install && bun run build && cd ..
```

### Add books

The library starts empty. Your books, index and notes stay on your computer, and `.gitignore` keeps them out of git.

1. Put your PDF, EPUB or MOBI files in a `books/` folder here, or set `BOOKS_DIR` to another folder (see `.env.example`).
2. Index them:

```
uv run bookshelf.py ingest
uv run bookshelf.py selfcheck    # optional: sampled sentences must be found on their page
```

The first run downloads the search models. If it stops, run `ingest` again and it continues. You can also add files from the web app (**Add books**).

To try the app without your own books, `uv run make_sample.py` downloads the first three chapters of *Alice's Adventures in Wonderland* from Project Gutenberg (public domain) and saves them as a PDF in `books/`. Then run `ingest`.

Titles, authors and categories come from the file name. Edit them in the web app (Reader, then Book details). They are saved in `titles.json`.

### Run

```
uv run server.py                 # web app at http://127.0.0.1:8741
```

For UI work, run `bun run dev` in `web/` as well. Vite proxies `/api` to the server.

The server only answers requests addressed to `127.0.0.1` or `localhost`, and refuses changes sent from other websites.

### Connect an AI assistant

Replace `/path/to/bookshelf` with the folder you cloned.

Claude Code:

```
claude mcp add bookshelf --scope user -- uv --directory /path/to/bookshelf run --quiet mcp_server.py
```

Claude Desktop, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "bookshelf": {
      "command": "uv",
      "args": ["--directory", "/path/to/bookshelf", "run", "--quiet", "mcp_server.py"]
    }
  }
}
```

omp reads `.omp/mcp.json` when you start it in this folder.

### Configuration

All optional. See `.env.example`.

| Variable | Default |
| --- | --- |
| `BOOKS_DIR` | `./books` |
| `BOOKSHELF_DB` | `./library.db` |
| `BOOKSHELF_NOTES` | `./notes.db` |
| `TESSERACT` | `tesseract` from PATH |

## CLI

```
uv run bookshelf.py ingest
uv run bookshelf.py add "path/to/book.pdf"
uv run bookshelf.py books
uv run bookshelf.py search "why do nations fail" --book nations
uv run bookshelf.py quote "some exact phrase"
uv run bookshelf.py page "alice" 3
uv run bookshelf.py resume
```

Run `uv run bookshelf.py --help` for the full list.

## License

MIT. See [LICENSE](LICENSE).
