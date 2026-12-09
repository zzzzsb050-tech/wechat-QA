"""SQLite storage for the settings and documents behind a workspace token."""

from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
import os
from pathlib import Path
import re
from secrets import token_urlsafe
import sqlite3
from time import time
from uuid import uuid4

from cryptography.fernet import Fernet

from search import tokens


MAX_DOCUMENTS = 30
MAX_TOTAL_BYTES = 250 * 1024 * 1024
EMPTY_WORKSPACE_TTL = 7 * 24 * 60 * 60
ACTIVITY_WRITE_INTERVAL = 24 * 60 * 60
MAX_SEARCH_CANDIDATES = 128
SEARCH_INDEX_VERSION = 1
SESSION_TOKEN = re.compile(r"^[A-Za-z0-9_-]{43}$")
DOCUMENT_FIELDS = "id, name, format, size_bytes, chunk_count, created_at"
CANDIDATE_FIELDS = "c.id, c.document_id, d.name AS document_name, c.locator, c.text"
INDEX_CHUNKS = """
    INSERT INTO chunk_search(rowid, workspace_id, document_id, body_terms)
    SELECT r.id, d.workspace_id, c.document_id, qa_index_terms(c.text)
    FROM chunk_search_rows r JOIN chunks c ON c.id = r.chunk_id
    JOIN documents d ON d.id = c.document_id
"""
SCHEMA = """
CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS model_settings (
    workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    base_url TEXT NOT NULL,
    model TEXT NOT NULL,
    encrypted_key BLOB
);
CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    format TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    chunk_count INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS documents_workspace ON documents(workspace_id);
CREATE TABLE IF NOT EXISTS chunks (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    locator TEXT NOT NULL,
    text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS chunks_document ON chunks(document_id, position);
"""


class WorkspaceLimit(ValueError):
    """A workspace or aggregate storage limit has been reached."""


class MissingDocument(ValueError):
    """A selected document does not exist in this workspace."""


def positive_limit(name: str, default: int) -> int:
    limit = int(os.getenv(name) or default)
    if limit <= 0:
        raise ValueError(f"{name} must be positive")
    return limit


class WorkspaceStore:
    def __init__(self, path: Path):
        self.path = path
        self.max_workspaces = positive_limit("QA_MAX_WORKSPACES", 1000)
        self.max_stored_documents = positive_limit("QA_MAX_STORED_DOCUMENTS", 3000)
        self.max_stored_bytes = positive_limit("QA_MAX_STORED_BYTES", 1024 * 1024 * 1024)

    def connect(self, *, timeout: float = 5) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=timeout)
        db.execute("PRAGMA foreign_keys = ON")
        db.row_factory = sqlite3.Row
        return db

    def initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self.connect(timeout=60)) as db, db:
            if os.name != "nt":
                self.path.chmod(0o600)
            db.executescript(SCHEMA)
            # SQLite serializes first startup so two processes cannot create different local keys.
            db.execute("BEGIN IMMEDIATE")
            self.migrate(db)
            configured_key = os.getenv("QA_ENCRYPTION_KEY", "").strip()
            if configured_key:
                key = configured_key.encode("ascii")
            else:
                key_path = self.path.with_suffix(self.path.suffix + ".fernet")
                try:
                    key = key_path.read_bytes()
                except FileNotFoundError:
                    key = Fernet.generate_key()
                    descriptor = os.open(key_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                    with os.fdopen(descriptor, "wb") as stream:
                        stream.write(key)
            self.cipher = Fernet(key)

    @staticmethod
    def migrate(db: sqlite3.Connection) -> None:
        if "last_active_at" not in {row["name"] for row in db.execute("PRAGMA table_info(workspaces)")}:
            db.execute("ALTER TABLE workspaces ADD COLUMN last_active_at INTEGER NOT NULL DEFAULT 0")
            db.execute("UPDATE workspaces SET last_active_at = ?", (int(time()),))
            db.execute("CREATE INDEX workspaces_activity ON workspaces(last_active_at)")
        if "indexed_bytes" not in {row["name"] for row in db.execute("PRAGMA table_info(documents)")}:
            db.execute("ALTER TABLE documents ADD COLUMN indexed_bytes INTEGER NOT NULL DEFAULT 0")
            db.execute("""UPDATE documents SET indexed_bytes = coalesce((
                SELECT sum(length(CAST(text AS BLOB))) FROM chunks WHERE document_id = documents.id
            ), 0)""")
        if db.execute("SELECT 1 FROM sqlite_master WHERE name = 'chunk_search'").fetchone():
            if db.execute("PRAGMA user_version").fetchone()[0] >= SEARCH_INDEX_VERSION:
                return
            db.execute("DELETE FROM chunk_search")
        else:
            # Use a stable integer id for FTS even if the database is vacuumed.
            db.execute("""CREATE TABLE chunk_search_rows (
                id INTEGER PRIMARY KEY, chunk_id TEXT NOT NULL UNIQUE REFERENCES chunks(id) ON DELETE CASCADE
            )""")
            db.execute("CREATE VIRTUAL TABLE chunk_search USING fts5(workspace_id, document_id, body_terms)")
            db.execute("""CREATE TRIGGER remove_chunk_search AFTER DELETE ON chunk_search_rows BEGIN
                DELETE FROM chunk_search WHERE rowid = old.id;
            END""")
            db.execute("INSERT INTO chunk_search_rows(chunk_id) SELECT id FROM chunks")
        db.create_function("qa_index_terms", 1, lambda text: " ".join(tokens(text, indexing=True)))
        db.execute(INDEX_CHUNKS)
        db.execute(f"PRAGMA user_version = {SEARCH_INDEX_VERSION}")

    def create_session(self) -> str:
        token = token_urlsafe(32)
        digest = sha256(token.encode("ascii")).hexdigest()
        now = int(time())
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""DELETE FROM workspaces WHERE last_active_at < ?
                AND NOT EXISTS (SELECT 1 FROM documents WHERE workspace_id = workspaces.id)
                AND NOT EXISTS (SELECT 1 FROM model_settings WHERE workspace_id = workspaces.id)
            """, (now - EMPTY_WORKSPACE_TTL,))
            if db.execute("SELECT count(*) FROM workspaces").fetchone()[0] >= self.max_workspaces:
                raise WorkspaceLimit("资料服务的工作区数量已满，请联系管理员。")
            db.execute(
                "INSERT INTO workspaces(id, token_hash, last_active_at) VALUES (?, ?, ?)",
                (uuid4().hex, digest, now),
            )
        return token

    def authenticate(self, token: str) -> str | None:
        if not SESSION_TOKEN.fullmatch(token):
            return None
        digest = sha256(token.encode("ascii")).hexdigest()
        with closing(self.connect()) as db:
            row = db.execute("SELECT id, last_active_at FROM workspaces WHERE token_hash = ?", (digest,)).fetchone()
            if not row:
                return None
            now = int(time())
            if row["last_active_at"] < now - ACTIVITY_WRITE_INTERVAL:
                with db:
                    if not db.execute("UPDATE workspaces SET last_active_at = ? WHERE id = ?", (now, row["id"])).rowcount:
                        return None
            return row["id"]

    def get_settings(self, workspace: str) -> dict | None:
        with closing(self.connect()) as db:
            row = db.execute("SELECT * FROM model_settings WHERE workspace_id = ?", (workspace,)).fetchone()
        return dict(row) if row else None

    def save_settings(
        self, workspace: str, *, provider: str, base_url: str, model: str,
        api_key: str, clear_key: bool,
    ) -> dict:
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            old = db.execute(
                "SELECT provider, base_url, encrypted_key FROM model_settings WHERE workspace_id = ?", (workspace,),
            ).fetchone()
            encrypted = None
            if api_key:
                encrypted = self.cipher.encrypt(api_key.encode("ascii"))
            elif not clear_key and old and (old["provider"], old["base_url"]) == (provider, base_url):
                encrypted = old["encrypted_key"]
            db.execute(
                """
                INSERT INTO model_settings VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(workspace_id) DO UPDATE SET
                    provider = excluded.provider, base_url = excluded.base_url,
                    model = excluded.model, encrypted_key = excluded.encrypted_key
                """,
                (workspace, provider, base_url, model, encrypted),
            )
        return {"provider": provider, "base_url": base_url, "model": model, "has_api_key": encrypted is not None}

    def decrypt_key(self, ciphertext: bytes) -> str:
        return self.cipher.decrypt(ciphertext).decode("ascii")

    def get_documents(self, workspace: str) -> list[dict]:
        with closing(self.connect()) as db:
            rows = db.execute(
                f"SELECT {DOCUMENT_FIELDS} FROM documents WHERE workspace_id = ? ORDER BY created_at DESC, id",
                (workspace,),
            )
            return [dict(row) for row in rows]

    def ensure_upload_capacity(self, workspace: str, size: int) -> None:
        with closing(self.connect()) as db:
            self.check_upload_capacity(db, workspace, size)

    def check_upload_capacity(self, db: sqlite3.Connection, workspace: str, size: int, indexed_bytes: int = 1) -> None:
        used = db.execute(
            "SELECT count(*), coalesce(sum(size_bytes), 0) FROM documents WHERE workspace_id = ?",
            (workspace,),
        ).fetchone()
        if used[0] >= MAX_DOCUMENTS or used[1] + size > MAX_TOTAL_BYTES:
            raise WorkspaceLimit("工作区最多保存 30 份资料，原文件总大小不超过 250 MiB。")
        stored = db.execute("SELECT count(*), coalesce(sum(indexed_bytes), 0) FROM documents").fetchone()
        if stored[0] >= self.max_stored_documents or stored[1] + indexed_bytes > self.max_stored_bytes:
            raise WorkspaceLimit("资料服务的总存储额度已满，请联系管理员。")

    def insert_document(self, workspace: str, name: str, kind: str, size: int, chunks: list) -> dict:
        document_id = uuid4().hex
        now = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        indexed_bytes = sum(len(chunk.text.encode("utf-8")) for chunk in chunks)
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            self.check_upload_capacity(db, workspace, size, indexed_bytes)
            db.execute(
                """INSERT INTO documents(id, workspace_id, name, format, size_bytes, chunk_count, created_at, indexed_bytes)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                (document_id, workspace, name, kind, size, len(chunks), now, indexed_bytes),
            )
            db.executemany(
                "INSERT INTO chunks VALUES (?, ?, ?, ?, ?)",
                ((uuid4().hex, document_id, i, chunk.locator, chunk.text) for i, chunk in enumerate(chunks)),
            )
            db.execute("INSERT INTO chunk_search_rows(chunk_id) SELECT id FROM chunks WHERE document_id = ?", (document_id,))
            db.create_function("qa_index_terms", 1, lambda text: " ".join(tokens(text, indexing=True)))
            db.execute(INDEX_CHUNKS + " WHERE c.document_id = ?", (document_id,))
        return {
            "id": document_id, "name": name, "format": kind, "size_bytes": size,
            "chunk_count": len(chunks), "created_at": now,
        }

    def get_document(self, workspace: str, document_id: str) -> dict | None:
        with closing(self.connect()) as db:
            db.execute("BEGIN")
            row = db.execute(
                f"SELECT {DOCUMENT_FIELDS} FROM documents WHERE workspace_id = ? AND id = ?",
                (workspace, document_id),
            ).fetchone()
            if not row:
                return None
            chunks = db.execute(
                "SELECT id, locator, text FROM chunks WHERE document_id = ? ORDER BY position",
                (document_id,),
            )
            return {**dict(row), "chunks": [dict(chunk) for chunk in chunks]}

    def rename_document(self, workspace: str, document_id: str, name: str) -> dict | None:
        with closing(self.connect()) as db, db:
            row = db.execute(
                f"UPDATE documents SET name = ? WHERE workspace_id = ? AND id = ? RETURNING {DOCUMENT_FIELDS}",
                (name, workspace, document_id),
            ).fetchone()
            return dict(row) if row else None

    def delete_document(self, workspace: str, document_id: str) -> bool:
        with closing(self.connect()) as db, db:
            return db.execute(
                "DELETE FROM documents WHERE workspace_id = ? AND id = ?", (workspace, document_id),
            ).rowcount > 0

    def get_chunk(self, workspace: str, document_id: str, chunk_id: str) -> dict | None:
        with closing(self.connect()) as db:
            row = db.execute(
                """
                SELECT c.id, c.document_id, d.name AS document_name, c.locator, c.text
                FROM chunks c JOIN documents d ON d.id = c.document_id
                WHERE d.workspace_id = ? AND d.id = ? AND c.id = ?
                """,
                (workspace, document_id, chunk_id),
            ).fetchone()
            return dict(row) if row else None

    def get_candidates(
        self, workspace: str, selected: list[str] | None, terms: tuple[str, ...], *, summary: bool = False,
    ) -> list[dict]:
        if selected == []:
            return []
        with closing(self.connect()) as db:
            db.execute("BEGIN")
            scope = "FROM chunks c JOIN documents d ON d.id = c.document_id WHERE d.workspace_id = ?"
            bindings = [workspace]
            if selected is not None:
                placeholders = ",".join("?" for _ in selected)
                ids = db.execute(
                    f"SELECT id FROM documents WHERE workspace_id = ? AND id IN ({placeholders})",
                    (workspace, *selected),
                )
                if {row["id"] for row in ids} != set(selected):
                    raise MissingDocument("选中的资料不存在。")
                scope += f" AND d.id IN ({placeholders})"
                bindings.extend(selected)
            if summary:
                rows = db.execute(f"""
                    WITH ordered AS (
                        SELECT c.id, row_number() OVER (ORDER BY d.created_at, d.id, c.position) - 1 AS position,
                               count(*) OVER () AS total {scope}
                    )
                    SELECT {CANDIDATE_FIELDS}
                    FROM ordered o JOIN chunks c ON c.id = o.id JOIN documents d ON d.id = c.document_id
                    WHERE total <= 5 OR o.position IN (0, (total - 1) / 4, (total - 1) / 2,
                                                       (total - 1) * 3 / 4, total - 1)
                    ORDER BY o.position
                """, bindings)
            elif terms:
                body_terms = " OR ".join('"' + term + '"' for term in terms)
                match = f'workspace_id : "{workspace}" AND body_terms : ({body_terms})'
                if selected is not None:
                    documents = " OR ".join('"' + document + '"' for document in selected)
                    match += f" AND document_id : ({documents})"
                rows = db.execute(f"""
                    WITH shortlist AS (
                        SELECT rowid FROM chunk_search WHERE chunk_search MATCH ?
                        ORDER BY bm25(chunk_search, 0, 0, 1), rowid LIMIT ?
                    )
                    SELECT {CANDIDATE_FIELDS} {scope}
                    AND c.id IN (
                        SELECT r.chunk_id FROM shortlist s JOIN chunk_search_rows r ON r.id = s.rowid
                    )
                    ORDER BY d.created_at, d.id, c.position
                """, (match, MAX_SEARCH_CANDIDATES, *bindings))
            else:
                return []
            return [dict(row) for row in rows]
