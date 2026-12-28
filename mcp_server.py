"""MCP stdio server exposing the library to omp / Claude Desktop."""
from typing import Annotated, Literal

from mcp.server.fastmcp import FastMCP, Image
from pydantic import Field

import bookshelf as b

mcp = FastMCP("bookshelf", instructions=b.INSTRUCTIONS)


@mcp.tool()
def search(query: str, book: str | None = None, k: int = 8, category: str | None = None) -> str:
    """Find passages by meaning or keywords across the library, one book, or one category (see list_books).
    Returns verbatim text with pages. Use for questions, concepts, journal themes, 'something about X'."""
    return b.format_rows(b.search(query, book, k, category))


@mcp.tool()
def find_quote(text: Annotated[str, Field(max_length=5000)], book: str | None = None,
               category: str | None = None) -> str:
    """Verify a quote: exact phrase lookup. Returns the page it is on, or NOT FOUND (then it is not a real quote)."""
    return b.format_rows(b.find_quote(text, book, category))


@mcp.tool()
def my_notes(query: str = "", book: str | None = None, category: str | None = None) -> str:
    """The user's own highlights and notes (best matches first when query is given). Use when they ask what they
    highlighted or wrote, for journal entries, and before quizzing them."""
    return b.format_annotations(b.annotations(book, query=query, category=category, limit=25))


@mcp.tool()
def save_highlight(book: str, phrase: Annotated[str, Field(max_length=5000)],
                   note: Annotated[str | None, Field(max_length=20000)] = None, color: str = "yellow") -> str:
    """Highlight a passage for the user. phrase = words copied exactly from the book (e.g. from a search result,
    or typed by the user from a paper copy). color: yellow, green, blue or pink."""
    annotation_id = b.capture(book, phrase, note, color)
    if annotation_id is None:
        return "NOT FOUND word for word in that book; nothing saved. Search for the passage and use its exact words."
    return b.format_annotations(b.db().execute(
        f"SELECT {b.ANNOTATION_COLS} FROM annotations a JOIN books b ON b.path=a.book_path WHERE a.id=?",
        (annotation_id,)).fetchall())


@mcp.tool()
def add_note(book: str, note: Annotated[str, Field(max_length=20000)], page: int | None = None) -> str:
    """Save the user's own note about a book (page=None) or a page."""
    return f"Saved note {b.add_annotation(book, page, note=note)}."


@mcp.tool()
def read_page(book: str, page: int, printed: bool = False) -> str:
    """Full verbatim text of one page. page = PDF page; printed=true looks up the printed page number instead."""
    return b.format_rows(b.read_page(book, page, printed))


@mcp.tool()
def random_passage(book: str | None = None) -> str:
    """One random prose passage (whole library or one book) for a reading prompt."""
    row = b.random_passage(book)
    return b.format_rows([row] if row else [])


@mcp.tool()
def log_progress(book: str, page: int | None = None, phrase: Annotated[str | None, Field(max_length=500)] = None,
                 medium: Literal["paper", "pdf", "kindle"] = "paper",
                 note: Annotated[str | None, Field(max_length=20000)] = None) -> str:
    """Record where the user is in a book. phrase = a few words from the current page (preferred: works for any
    edition); page = PDF page. medium: paper | pdf | kindle."""
    return b.log_progress(book, page, phrase, medium, note)


@mcp.tool()
def resume(book: str | None = None) -> str:
    """No book: reading status of every started book. With book: where the user stopped plus the text around it."""
    return b.resume(book)


@mcp.tool()
def list_books() -> str:
    """All books with ids, titles, authors, categories and page counts. Categories can limit search and find_quote."""
    return b.list_books()


@mcp.tool()
def find_figures(query: str = "", book: str | None = None, page: int | None = None) -> str:
    """Charts, diagrams, tables, notation saved as images. Search by caption/label words, or list a book's or
    page's figures. Then call show_figure with an id to see one."""
    return b.format_figures(b.find_figures(query, book, page))


@mcp.tool()
def show_figure(figure_id: int) -> Image:
    """The saved image of one figure."""
    return Image(path=b.figure_path(figure_id))


@mcp.tool()
def page_image(book: str, page: int) -> Image:
    """Picture of a whole page from the original file. Use for scanned pages, checking OCR text, or layouts."""
    return Image(data=b.page_image(book, page), format="png")


if __name__ == "__main__":
    mcp.run()
