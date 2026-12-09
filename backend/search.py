"""Build and query a SQLite full-text index over local source pages."""

from bisect import bisect_right
import re
import sqlite3
import unicodedata


WORD = re.compile(r"[a-z0-9]+|[\u3400-\u9fff]+")
FILLERS = {"什么", "怎么", "如何", "为什", "哪个", "哪些", "可以", "一下", "时候"}
RESULT_LIMIT = 15
EXCERPT_SIZE = 140


def fold_text(text: str) -> str:
    return unicodedata.normalize("NFKC", text).casefold()


def tokens(text: str, *, indexing: bool = False) -> list[str]:
    """Keep ASCII words such as HTTPS and split Chinese text into two-character terms."""
    words = WORD.findall(fold_text(text))
    terms = []
    for word in words:
        if word.isascii() or len(word) == 1:
            terms.append(word)
            continue
        terms.extend(word[i:i + 2] for i in range(len(word) - 1) if word[i:i + 2] not in FILLERS)
        if indexing:
            terms.extend(word)
    return terms


def build_index(db: sqlite3.Connection) -> None:
    """Refresh the FTS rows within the same transaction as the source pages."""
    db.execute(
        """CREATE VIRTUAL TABLE IF NOT EXISTS page_search USING fts5(
               material_id UNINDEXED, page UNINDEXED, title_terms, body_terms
           )"""
    )
    db.execute("DELETE FROM page_search")
    pages = db.execute(
        """SELECT pages.material_id, pages.page, materials.title, pages.text
           FROM pages JOIN materials ON materials.id = pages.material_id WHERE pages.text <> ''"""
    ).fetchall()
    db.executemany(
        "INSERT INTO page_search VALUES (?, ?, ?, ?)",
        (
            (material_id, page, " ".join(tokens(title, indexing=True)), " ".join(tokens(body, indexing=True)))
            for material_id, page, title, body in pages
        ),
    )


def lookup(db: sqlite3.Connection, phrases: list[str]) -> list[dict]:
    terms = list(dict.fromkeys(term for phrase in phrases for term in tokens(phrase)))
    if not terms:
        return []
    query = " OR ".join('"' + term + '"' for term in terms)
    rows = db.execute(
        """SELECT pages.material_id AS materialId, materials.title, pages.page, pages.text
           FROM page_search
           JOIN pages ON pages.material_id = page_search.material_id AND pages.page = page_search.page
           JOIN materials ON materials.id = pages.material_id
           WHERE page_search MATCH ?
           ORDER BY bm25(page_search, 0, 0, 2, 1), materials.title, pages.page
           LIMIT ?""",
        (query, RESULT_LIMIT),
    )
    return [
        {
            "materialId": row["materialId"],
            "title": row["title"],
            "page": row["page"],
            "excerpt": excerpt(row["text"], [*phrases, *terms]),
        }
        for row in rows
    ]


def excerpt(body: str, terms: list[str]) -> str:
    text = " ".join(body.split())
    if len(text) <= EXCERPT_SIZE:
        return text
    folded = fold_text(text)
    match = next((index for term in terms if term and (index := folded.find(fold_text(term))) >= 0), 0)
    # Normalization may expand or combine characters. Locate the source prefix for the match.
    position = bisect_right(range(len(text) + 1), match, key=lambda end: len(fold_text(text[:end]))) - 1
    start = min(max(0, position - 28), len(text) - EXCERPT_SIZE)
    return text[start:start + EXCERPT_SIZE]
