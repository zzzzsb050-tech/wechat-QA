"""Read local course materials and store their original pages."""

from contextlib import closing
from dataclasses import dataclass
from hashlib import sha256
import logging
from pathlib import Path
import re
import sqlite3

from pypdf import PdfReader
from pypdf.errors import PyPdfError

from pdf_text import extract_page_text
from search import build_index


LOGGER = logging.getLogger(__name__)
EXTENSIONS = {".md", ".txt", ".pdf"}
PAGE_BREAK = re.compile(r"(?m)^[ \t]*<!-- page -->[ \t]*$|\f")
MAX_FILE_BYTES = 12 * 1024 * 1024
MAX_PAGES = 200


@dataclass(frozen=True)
class Material:
    id: str
    title: str
    format: str
    pages: tuple[str, ...]


def read_material(path: Path) -> Material:
    if path.stat().st_size > MAX_FILE_BYTES:
        raise ValueError("资料超过 12 MB")
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        with path.open("rb") as stream:
            reader = PdfReader(stream)
            if reader.is_encrypted:
                raise ValueError("请先在本机解密 PDF")
            if len(reader.pages) > MAX_PAGES:
                raise ValueError("资料超过 200 页，请拆分导入")
            pages = tuple(extract_page_text(page).strip() for page in reader.pages)
    else:
        pages = tuple(page.strip() for page in PAGE_BREAK.split(path.read_text(encoding="utf-8-sig")))
        if len(pages) > MAX_PAGES:
            raise ValueError("资料超过 200 页，请拆分导入")
    if not any(pages):
        raise ValueError("资料没有可检索文本，扫描版 PDF 须先完成 OCR")

    title = path.stem
    if suffix == ".md":
        heading = re.match(r"^#\s+([^\r\n]+)", pages[0])
        if heading:
            title = heading.group(1).strip()
    stem = path.stem if re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", path.stem) else sha256(
        path.name.encode("utf-8")
    ).hexdigest()[:24]
    return Material(stem + "-" + suffix[1:], title, suffix[1:], pages)


def connect(db_path: Path) -> sqlite3.Connection:
    db = sqlite3.connect(db_path, timeout=5)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    return db


def build_catalog(db_path: Path, materials_dir: Path) -> None:
    """Rebuild from local originals, keeping physical page numbers."""
    documents = []
    for path in sorted(materials_dir.iterdir(), key=lambda item: item.name.casefold()):
        if not path.is_file() or path.is_symlink() or path.suffix.lower() not in EXTENSIONS:
            continue
        try:
            documents.append(read_material(path))
        except (OSError, ValueError, PyPdfError) as exc:
            LOGGER.warning("跳过资料 %s：%s", path.name, exc)

    db_path.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect(db_path)) as db, db:
        db.execute(
            """CREATE TABLE IF NOT EXISTS materials (
                   id TEXT PRIMARY KEY,
                   title TEXT NOT NULL,
                   format TEXT NOT NULL,
                   page_count INTEGER NOT NULL
               )"""
        )
        db.execute(
            """CREATE TABLE IF NOT EXISTS pages (
                   material_id TEXT NOT NULL REFERENCES materials(id) ON DELETE CASCADE,
                   page INTEGER NOT NULL,
                   text TEXT NOT NULL,
                   PRIMARY KEY (material_id, page)
               )"""
        )
        db.execute("DELETE FROM materials")
        for document in documents:
            db.execute(
                "INSERT INTO materials VALUES (?, ?, ?, ?)",
                (document.id, document.title, document.format, len(document.pages)),
            )
            db.executemany(
                "INSERT INTO pages VALUES (?, ?, ?)",
                ((document.id, page, body) for page, body in enumerate(document.pages, start=1)),
            )
        build_index(db)


def list_materials(db_path: Path) -> list[dict]:
    with closing(connect(db_path)) as db:
        rows = db.execute("SELECT id, title, format, page_count AS pageCount FROM materials ORDER BY id")
        return [dict(row) for row in rows]


def get_material(db_path: Path, material_id: str) -> dict | None:
    with closing(connect(db_path)) as db:
        row = db.execute(
            "SELECT id, title, format, page_count AS pageCount FROM materials WHERE id = ?",
            (material_id,),
        ).fetchone()
        return dict(row) if row else None


def get_page(db_path: Path, material_id: str, page: int) -> dict | None:
    with closing(connect(db_path)) as db:
        row = db.execute(
            """SELECT pages.material_id AS materialId, materials.title, pages.page, pages.text
               FROM pages JOIN materials ON materials.id = pages.material_id
               WHERE pages.material_id = ? AND pages.page = ?""",
            (material_id, page),
        ).fetchone()
        return dict(row) if row else None
