"""BYOK destination changes, upload limits, and provider failure handling."""

import httpx
import pytest
from fastapi.testclient import TestClient

from main import create_app
from private_model import cited_answer


def session(api):
    token = api.post("/api/session").json()["token"]
    return {"Authorization": "Bearer " + token}


def open_api(folder, handler=None):
    transport = httpx.MockTransport(handler) if handler else None
    return TestClient(create_app(folder / "catalog.db", qa_db_path=folder / "workspaces.db", qa_transport=transport))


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


def test_citation_numbers_match_first_use_order_and_preserve_exact_source():
    sources = [{"id": "first", "text": "原文一"}, {"id": "second", "text": "原文二"}]
    result = cited_answer("先说明其二。[2] 再回答其一。[1] 两处都能核对。[2]", sources)
    assert result["status"] == "answered"
    assert result["answer"] == "先说明其二。[1] 再回答其一。[2] 两处都能核对。[1]"
    assert result["citations"] == [sources[1], sources[0]]
