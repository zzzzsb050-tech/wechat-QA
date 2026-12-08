"""SQLite storage for the settings and documents behind a workspace token."""

from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
import os
from pathlib import Path
import re
from secrets import token_urlsafe
import sqlite3
from uuid import uuid4

from cryptography.fernet import Fernet


MAX_DOCUMENTS = 30
MAX_TOTAL_BYTES = 250 * 1024 * 1024
SESSION_TOKEN = re.compile(r"^[A-Za-z0-9_-]{43}$")
DOCUMENT_FIELDS = "id, name, format, size_bytes, chunk_count, created_at"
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
    """The workspace has reached its stored-document limit."""


class MissingDocument(ValueError):
    """A selected document does not exist in this workspace."""


class WorkspaceStore:
    def __init__(self, path: Path):
        self.path = path

    def connect(self) -> sqlite3.Connection:
        db = sqlite3.connect(self.path, timeout=5)
        db.execute("PRAGMA foreign_keys = ON")
        db.row_factory = sqlite3.Row
        return db

    def initialize(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as db, db:
            if os.name != "nt":
                self.path.chmod(0o600)
            db.executescript(SCHEMA)
            # SQLite serializes first startup so two processes cannot create different local keys.
            db.execute("BEGIN IMMEDIATE")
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

    def create_session(self) -> str:
        token = token_urlsafe(32)
        digest = sha256(token.encode("ascii")).hexdigest()
        with closing(self.connect()) as db, db:
            db.execute("INSERT INTO workspaces VALUES (?, ?)", (uuid4().hex, digest))
        return token

    def authenticate(self, token: str) -> str | None:
        if not SESSION_TOKEN.fullmatch(token):
            return None
        digest = sha256(token.encode("ascii")).hexdigest()
        with closing(self.connect()) as db:
            row = db.execute("SELECT id FROM workspaces WHERE token_hash = ?", (digest,)).fetchone()
        return row["id"] if row else None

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

    def insert_document(self, workspace: str, name: str, kind: str, size: int, chunks: list) -> dict:
        document_id = uuid4().hex
        now = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            used = db.execute(
                "SELECT count(*), coalesce(sum(size_bytes), 0) FROM documents WHERE workspace_id = ?",
                (workspace,),
            ).fetchone()
            if used[0] >= MAX_DOCUMENTS or used[1] + size > MAX_TOTAL_BYTES:
                raise WorkspaceLimit("工作区最多保存 30 份资料，原文件总大小不超过 250 MiB。")
            db.execute(
                "INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?)",
                (document_id, workspace, name, kind, size, len(chunks), now),
            )
            db.executemany(
                "INSERT INTO chunks VALUES (?, ?, ?, ?, ?)",
                ((uuid4().hex, document_id, i, chunk.locator, chunk.text) for i, chunk in enumerate(chunks)),
            )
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

    def get_candidates(self, workspace: str, selected: list[str] | None) -> list[dict]:
        if selected == []:
            return []
        with closing(self.connect()) as db:
            db.execute("BEGIN")
            statement = """
                SELECT c.id, c.document_id, d.name AS document_name, c.locator, c.text
                FROM chunks c JOIN documents d ON d.id = c.document_id WHERE d.workspace_id = ?
            """
            bindings = [workspace]
            if selected is not None:
                placeholders = ",".join("?" for _ in selected)
                ids = db.execute(
                    f"SELECT id FROM documents WHERE workspace_id = ? AND id IN ({placeholders})",
                    (workspace, *selected),
                )
                if {row["id"] for row in ids} != set(selected):
                    raise MissingDocument("选中的资料不存在。")
                statement += f" AND d.id IN ({placeholders})"
                bindings.extend(selected)
            rows = db.execute(statement + " ORDER BY d.created_at, d.id, c.position", bindings)
            return [dict(row) for row in rows]
