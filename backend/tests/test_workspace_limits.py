"""BYOK destination changes, upload limits, and provider failure handling."""

import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from threading import Event

import httpx
import pytest
from fastapi.testclient import TestClient

import private_api
import private_model
from main import create_app
from private_model import cited_answer
from workspace import WorkspaceLimit


def session(api):
    token = api.post("/api/session").json()["token"]
    return {"Authorization": "Bearer " + token}


def open_api(folder, handler=None):
    transport = httpx.MockTransport(handler) if handler else None
    return TestClient(create_app(folder / "catalog.db", qa_db_path=folder / "workspaces.db", qa_transport=transport))


def configure_model(api):
    headers = session(api)
    saved = api.put(
        "/api/settings", headers=headers,
        json={"provider": "deepseek", "model": "deepseek-flash", "api_key": "local-test-secret"},
    )
    assert saved.status_code == 200
    return headers


def test_key_is_bound_to_provider_and_exact_base_url(tmp_path, monkeypatch):
    monkeypatch.setenv("QA_ALLOWED_API_BASE_URLS", "https://allowed.example/v1, https://another.example/v1")
    with open_api(tmp_path) as api:
        headers = session(api)
        setting = {"provider": "custom", "base_url": "https://allowed.example/v1", "model": "one"}
        saved = api.put("/api/settings", headers=headers, json={**setting, "api_key": "local-test-secret"})
        assert saved.json()["has_api_key"] is True
        changed_model = api.put("/api/settings", headers=headers, json={**setting, "model": "two", "api_key": ""})
        assert changed_model.json()["has_api_key"] is True
        changed_host = api.put(
            "/api/settings", headers=headers, json={**setting, "base_url": "https://another.example/v1"},
        )
        assert changed_host.json()["has_api_key"] is False
        assert api.post("/api/settings/test", headers=headers).status_code == 409
        api.put("/api/settings", headers=headers, json={**setting, "api_key": "another-test-secret"})
        cleared = api.put("/api/settings", headers=headers, json={**setting, "clear_api_key": True})
        assert cleared.json()["has_api_key"] is False
        wrong_path = api.put(
            "/api/settings", headers=headers, json={**setting, "base_url": "https://allowed.example/other"},
        )
        assert wrong_path.status_code == 422


def test_invalid_input_never_echoes_a_key_and_body_limit_runs_before_parser(tmp_path):
    with open_api(tmp_path) as api:
        headers = session(api)
        invalid = api.put(
            "/api/settings", headers=headers,
            json={"provider": "deepseek", "model": "deepseek-flash", "api_key": {"value": "fake-private-key"}},
        )
        assert invalid.status_code == 422
        assert "fake-private-key" not in invalid.text
        assert invalid.headers["Cache-Control"] == "no-store"
        too_large = api.post(
            "/api/documents", headers={**headers, "Content-Length": str(51 * 1024 * 1024)}, content=b"",
        )
        assert too_large.status_code == 413
        assert api.get("/api/documents", headers=headers).json()["documents"] == []


def test_public_search_respects_json_budget_and_serves_normal_queries(tmp_path, monkeypatch):
    monkeypatch.setattr(private_api, "MAX_JSON_BYTES", 24)
    with open_api(tmp_path) as api:
        normal = api.post("/api/search", json={"query": "FastAPI"})
        assert normal.status_code == 200
        assert normal.json()["query"] == "FastAPI"
        large = api.post("/api/search", json={"query": "FastAPI 工程实践"})
        assert large.status_code == 413
        assert large.json()["detail"] == "请求内容超过大小限制。"


def test_session_issuance_is_limited_by_client_and_total(tmp_path, monkeypatch):
    monkeypatch.setattr(private_api, "SESSIONS_PER_CLIENT", 2)
    monkeypatch.setattr(private_api, "SESSIONS_PER_PROCESS", 3)
    now = 0.0
    monkeypatch.setattr(private_api, "monotonic", lambda: now)
    app = create_app(tmp_path / "catalog.db")

    with TestClient(app, client=("192.0.2.1", 1234)) as api:
        assert api.post("/api/session").status_code == 201
        assert api.post("/api/session").status_code == 201
        limited = api.post("/api/session", headers={"X-Forwarded-For": "192.0.2.10"})
        assert limited.status_code == 429
        assert limited.headers["Retry-After"] == "60"

    with TestClient(app, client=("192.0.2.2", 1234)) as api:
        assert api.post("/api/session").status_code == 201

    with TestClient(app, client=("192.0.2.3", 1234)) as api:
        assert api.post("/api/session").status_code == 429
        now = 60.0
        assert api.post("/api/session").status_code == 201


def test_upload_checks_workspace_capacity_before_parsing(tmp_path, monkeypatch):
    payload = "上传资料内容".encode("utf-8")

    def quota_full(workspace, size):
        assert size == len(payload)
        raise WorkspaceLimit("资料配额已满。")

    def unexpected_parse(*args):
        pytest.fail("quota rejection should happen before document parsing")

    monkeypatch.setattr(private_api, "parse_document", unexpected_parse)
    with open_api(tmp_path) as api:
        headers = session(api)
        monkeypatch.setattr(api.app.state.qa_store, "ensure_upload_capacity", quota_full)
        result = api.post("/api/documents", headers=headers, files={"file": ("lesson.txt", payload)})
        assert result.status_code == 422
        assert result.json()["detail"] == "资料配额已满。"


def test_upload_slots_reject_excess_requests_and_reopen_after_completion(tmp_path, monkeypatch):
    monkeypatch.setattr(private_api, "CONCURRENT_UPLOADS", 1)
    parse_document = private_api.parse_document
    parsing = Event()
    proceed = Event()

    def wait_for_release(name, data):
        parsing.set()
        assert proceed.wait(timeout=5)
        return parse_document(name, data)

    monkeypatch.setattr(private_api, "parse_document", wait_for_release)
    with open_api(tmp_path) as api, ThreadPoolExecutor(max_workers=1) as executor:
        headers = session(api)
        upload = {"file": ("lesson.txt", "可检索的课程内容".encode("utf-8"))}
        first = executor.submit(api.post, "/api/documents", headers=headers, files=upload)
        try:
            assert parsing.wait(timeout=5)
            busy = api.post("/api/documents", headers=headers, files=upload)
            assert busy.status_code == 503
            assert busy.headers["Retry-After"] == "2"
        finally:
            proceed.set()
        assert first.result(timeout=5).status_code == 201
        assert api.post("/api/documents", headers=headers, files=upload).status_code == 201


def test_upload_read_timeout_releases_the_slot(tmp_path, monkeypatch):
    read_form = private_api.Request.form

    @asynccontextmanager
    async def delayed_form(request, **options):
        await asyncio.sleep(0)
        async with read_form(request, **options) as form:
            yield form

    monkeypatch.setattr(private_api, "CONCURRENT_UPLOADS", 1)
    monkeypatch.setattr(private_api.Request, "form", delayed_form)
    with open_api(tmp_path) as api:
        headers = session(api)
        upload = {"file": ("lesson.txt", "可检索的课程内容".encode("utf-8"))}
        with monkeypatch.context() as scoped:
            scoped.setattr(private_api, "UPLOAD_READ_SECONDS", 0)
            assert api.post("/api/documents", headers=headers, files=upload).status_code == 408
        assert api.post("/api/documents", headers=headers, files=upload).status_code == 201


@pytest.mark.parametrize(("kind", "status"), [("redirect", 502), ("timeout", 504)])
def test_model_provider_errors_are_sanitized_and_redirects_do_not_receive_keys(tmp_path, kind, status):
    hosts = []

    def responder(request):
        hosts.append(request.url.host)
        if kind == "timeout":
            raise httpx.ReadTimeout("sensitive diagnostic placeholder", request=request)
        return httpx.Response(302, headers={"Location": "https://redirect.example/hidden"})

    with open_api(tmp_path, responder) as api:
        headers = session(api)
        saved = api.put(
            "/api/settings", headers=headers,
            json={"provider": "deepseek", "model": "deepseek-flash", "api_key": "local-test-secret"},
        )
        assert saved.status_code == 200
        result = api.post("/api/settings/test", headers=headers)
        assert result.status_code == status
        assert "sensitive diagnostic placeholder" not in result.text
        assert "redirect.example" not in result.text
        assert "local-test-secret" not in result.text
    assert hosts == ["api.deepseek.com"]


def test_model_deadline_cancels_response_read_and_frees_its_slot(tmp_path, monkeypatch):
    monkeypatch.setattr(private_api, "CONCURRENT_MODELS", 1)
    monkeypatch.setattr(private_model, "MODEL_DEADLINE_SECONDS", 0.2)
    reading_cancelled = Event()
    body_closed = Event()
    calls = 0

    class DelayedBody(httpx.AsyncByteStream):
        async def __aiter__(self):
            yield b"{"
            try:
                await asyncio.Event().wait()
            finally:
                reading_cancelled.set()

        async def aclose(self):
            body_closed.set()

    async def responder(request):
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(200, stream=DelayedBody())
        return httpx.Response(200, json={"choices": [{"message": {"content": "OK"}}]})

    with open_api(tmp_path, responder) as api:
        headers = configure_model(api)
        expired = api.post("/api/settings/test", headers=headers)
        assert expired.status_code == 504
        assert reading_cancelled.is_set()
        assert body_closed.is_set()
        assert api.post("/api/settings/test", headers=headers).json() == {"ok": True}
    assert calls == 2


def test_ask_and_connection_test_share_model_slots_independent_of_uploads(tmp_path, monkeypatch):
    monkeypatch.setattr(private_api, "CONCURRENT_MODELS", 1)
    responding = Event()
    proceed = Event()

    async def responder(request):
        responding.set()
        assert await asyncio.to_thread(proceed.wait, 5)
        return httpx.Response(200, json={"choices": [{"message": {"content": "答案在资料中。【出处1】"}}]})

    with open_api(tmp_path, responder) as api, ThreadPoolExecutor(max_workers=1) as executor:
        headers = configure_model(api)
        upload = {"file": ("lesson.txt", "资料记录了课程复测时间。".encode("utf-8"))}
        assert api.post("/api/documents", headers=headers, files=upload).status_code == 201
        first = executor.submit(api.post, "/api/ask", headers=headers, json={"question": "复测时间"})
        try:
            assert responding.wait(timeout=5)
            busy = api.post("/api/settings/test", headers=headers)
            assert busy.status_code == 503
            assert busy.headers["Retry-After"] == "2"
            assert api.post("/api/documents", headers=headers, files=upload).status_code == 201
        finally:
            proceed.set()
        assert first.result(timeout=5).json()["status"] == "answered"
        assert api.post("/api/settings/test", headers=headers).json() == {"ok": True}


def test_citation_numbers_match_first_use_order_and_preserve_exact_source():
    sources = [{"id": "first", "text": "原文一"}, {"id": "second", "text": "原文二"}]
    result = cited_answer("先说明其二。【出处2】 再回答其一。【出处1】 两处都能核对。【出处2】", sources)
    assert result["status"] == "answered"
    assert result["answer"] == "先说明其二。[1] 再回答其一。[2] 两处都能核对。[1]"
    assert result["citations"] == [sources[1], sources[0]]


def test_array_indices_are_literal_and_only_explicit_citations_are_linked():
    sources = [{"id": "authoritative", "text": "tempFiles 是文件数组。"}, {"id": "other", "text": "连接模型。"}]
    result = cited_answer("读取 tempFiles[0] 或 tempFiles[2]。【出处1】", sources)
    assert result["status"] == "answered"
    assert result["answer"] == "读取 tempFiles[0] 或 tempFiles[2]。[1]"
    assert result["citations"] == sources[:1]
    assert result["answer_parts"] == [
        {"text": "读取 tempFiles[0] 或 tempFiles[2]。"},
        {"text": "[1]", "number": 1},
    ]
    assert cited_answer("只有普通下标 tempFiles[1]。", sources)["status"] == "uncited"
