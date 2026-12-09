"""Workspace migrations, service capacity, and scoped indexed retrieval."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from hashlib import sha256
import sqlite3

import pytest

from corpus import Chunk, query_terms, retrieve
from search import tokens
from workspace import EMPTY_WORKSPACE_TTL, MAX_SEARCH_CANDIDATES, SCHEMA, MissingDocument, WorkspaceLimit, WorkspaceStore


def new_workspace(store):
    return store.authenticate(store.create_session())


def test_old_database_backfill_and_index_deletion(tmp_path):
    database = tmp_path / "legacy.sqlite3"
    token = "a" * 43
    with closing(sqlite3.connect(database)) as db, db:
        db.executescript(SCHEMA)
        db.execute("INSERT INTO workspaces VALUES (?, ?)", ("old-workspace", sha256(token.encode()).hexdigest()))
        db.execute(
            "INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?)",
            ("old-document", "old-workspace", "原讲义", "txt", 60, 1, "2026-01-01"),
        )
        db.execute("INSERT INTO chunks VALUES (?, ?, ?, ?, ?)", ("old-chunk", "old-document", 0, "第 1 段", "革命根据地的历史"))

    store = WorkspaceStore(database)
    store.initialize()
    store.initialize()
    terms = query_terms("根据地")
    workspace = store.authenticate(token)
    assert workspace == "old-workspace"
    results = store.get_candidates(workspace, None, terms)
    assert [result["id"] for result in results] == ["old-chunk"]
    with closing(store.connect()) as db:
        assert db.execute("SELECT indexed_bytes FROM documents").fetchone()[0] == len("革命根据地的历史".encode())
        db.execute("VACUUM")
    assert store.get_candidates(workspace, None, terms) == results
    assert store.delete_document(workspace, "old-document")
    assert store.get_candidates(workspace, None, terms) == []
    with closing(store.connect()) as db:
        assert db.execute("SELECT count(*) FROM chunk_search").fetchone()[0] == 0


def test_index_shortlist_honors_scope_and_keeps_summary_sampling(tmp_path):
    store = WorkspaceStore(tmp_path / "indexed.sqlite3")
    store.initialize()
    workspace, other = new_workspace(store), new_workspace(store)
    chunks = [Chunk(f"第 {position + 1} 段", f"统计学方差估计 例题 {position}") for position in range(160)]
    notes = store.insert_document(workspace, "统计讲义", "txt", 4096, chunks)
    foreign = store.insert_document(other, "答题说明", "txt", 40, [Chunk("第 1 段", "统计学方差估计")])
    terms = query_terms("方差估计")
    candidates = store.get_candidates(workspace, None, terms)
    assert len(candidates) == MAX_SEARCH_CANDIDATES
    assert {candidate["document_id"] for candidate in candidates} == {notes["id"]}
    assert len(retrieve("方差估计", candidates)) == 5
    assert not store.get_candidates(workspace, [], terms)
    with pytest.raises(MissingDocument):
        store.get_candidates(workspace, [foreign["id"]], terms)

    summary = store.get_candidates(workspace, [notes["id"]], (), summary=True)
    assert [item["locator"] for item in summary] == [f"第 {n} 段" for n in (1, 40, 80, 120, 160)]


def test_existing_private_index_is_rebuilt_for_single_character_queries(tmp_path):
    database = tmp_path / "legacy-index.sqlite3"
    store = WorkspaceStore(database)
    store.initialize()
    workspace = new_workspace(store)
    text = "信息熵用来衡量随机变量的不确定性。"
    store.insert_document(workspace, "信息论讲义", "txt", len(text.encode()), [Chunk("第 1 段", text)])
    terms = query_terms("熵")
    original = store.get_candidates(workspace, None, terms)
    assert len(original) == 1
    with closing(store.connect()) as db, db:
        db.execute("UPDATE chunk_search SET body_terms = ?", (" ".join(tokens(text)),))
        db.execute("PRAGMA user_version = 0")
    assert not store.get_candidates(workspace, None, terms)

    restarted = WorkspaceStore(database)
    restarted.initialize()
    restarted.initialize()
    candidates = restarted.get_candidates(workspace, None, terms)
    assert candidates == original
    assert retrieve("熵", candidates) == original
    assert restarted.get_candidates(workspace, None, query_terms("信息熵")) == original


def test_service_quota_is_atomic_across_workspaces(tmp_path, monkeypatch):
    monkeypatch.setenv("QA_MAX_STORED_DOCUMENTS", "1")
    store = WorkspaceStore(tmp_path / "capacity.sqlite3")
    store.initialize()
    workspaces = [new_workspace(store), new_workspace(store)]

    def insert(workspace):
        try:
            return store.insert_document(workspace, "讲义", "txt", 50, [Chunk("第一段", "方差估计")])
        except WorkspaceLimit:
            return None

    with ThreadPoolExecutor(max_workers=2) as workers:
        outcomes = list(workers.map(insert, workspaces))
    assert sum(outcome is not None for outcome in outcomes) == 1
    for workspace in workspaces:
        with pytest.raises(WorkspaceLimit):
            store.ensure_upload_capacity(workspace, 10)


def test_actual_indexed_bytes_cannot_exceed_aggregate_budget(tmp_path, monkeypatch):
    monkeypatch.setenv("QA_MAX_STORED_BYTES", "32")
    store = WorkspaceStore(tmp_path / "byte-budget.sqlite3")
    store.initialize()
    first, second = new_workspace(store), new_workspace(store)
    chunk = Chunk("第 1 段", "统计分析" * 2)
    note = store.insert_document(first, "讲义", "txt", 400, [chunk])
    with pytest.raises(WorkspaceLimit):
        store.insert_document(second, "讲义", "txt", 400, [chunk])
    assert store.get_documents(second) == []
    assert store.delete_document(first, note["id"])
    assert store.insert_document(second, "讲义", "txt", 400, [chunk])


def test_reclaims_old_empty_workspaces_but_keeps_documents_and_settings(tmp_path, monkeypatch):
    monkeypatch.setenv("QA_MAX_WORKSPACES", "3")
    now = 100_000
    monkeypatch.setattr("workspace.time", lambda: now)
    store = WorkspaceStore(tmp_path / "sessions.sqlite3")
    store.initialize()
    empty, with_docs, configured = (store.create_session() for _ in range(3))
    docs_workspace, config_workspace = map(store.authenticate, (with_docs, configured))
    store.insert_document(docs_workspace, "讲义", "txt", 25, [Chunk("第 1 段", "统计分析")])
    store.save_settings(config_workspace, provider="deepseek", base_url="https://api.deepseek.com", model="deepseek-flash",
                        api_key="fixture-key", clear_key=False)
    with pytest.raises(WorkspaceLimit):
        store.create_session()

    now += EMPTY_WORKSPACE_TTL + 1
    fresh = store.create_session()
    assert store.authenticate(empty) is None
    assert store.authenticate(with_docs) == docs_workspace
    assert store.authenticate(configured) == config_workspace
    assert store.authenticate(fresh)
