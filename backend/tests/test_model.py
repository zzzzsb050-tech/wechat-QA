"""F4 大模型检索词扩展和回退。测试使用受控的 HTTP 传输。"""

import json

import httpx
import pytest
from fastapi.testclient import TestClient

import main
from model import ModelSettings, expand_query


QUERY = "真机连不上后端"


@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setenv("LLM_BASE_URL", "https://model.example/v1")
    monkeypatch.setenv("LLM_MODEL", "search-test")
    monkeypatch.setenv("LLM_API_KEY", "fixture-only")


def use_provider(monkeypatch, handler):
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        main, "expand_query", lambda settings, query: expand_query(settings, query, transport=transport),
    )


def test_expansion_uses_model_terms_to_find_original_source(tmp_path, configured, monkeypatch):
    calls = []

    def provider(request):
        payload = json.loads(request.content)
        assert str(request.url) == "https://model.example/v1/chat/completions"
        assert request.headers["Authorization"] == "Bearer fixture-only"
        assert payload["model"] == "search-test"
        assert [message for message in payload["messages"] if message["role"] == "user"] == [
            {"role": "user", "content": QUERY},
        ]
        assert "发布前应为接口配置" not in request.content.decode()
        calls.append(payload)
        content = json.dumps({"terms": [QUERY, "HTTPS", "https", " 合法域名 ", "局域网", "<script>", 99]})
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    use_provider(monkeypatch, provider)
    with TestClient(main.create_app(tmp_path / "catalog.db")) as api:
        assert api.get("/api/health").json()["modelConfigured"] is True
        assert api.post("/api/search", json={"query": QUERY}).json()["results"] == []
        assert calls == []
        expanded = api.post("/api/search", json={"query": QUERY, "expand": True}).json()
    assert len(calls) == 1
    assert expanded["mode"] == "expanded"
    assert expanded["terms"] == [QUERY, "HTTPS", "合法域名", "局域网"]
    assert expanded["results"][0]["materialId"] == "mobile-network-md"
    assert expanded["results"][0]["page"] == 2
    assert "合法域名" in expanded["results"][0]["excerpt"]


@pytest.mark.parametrize("failure", ["timeout", "auth", "bad_json", "empty_terms"])
def test_provider_failures_fall_back_to_keyword_without_losing_results(
    tmp_path, configured, monkeypatch, failure,
):
    def provider(request):
        if failure == "timeout":
            raise httpx.ReadTimeout("controlled timeout", request=request)
        if failure == "auth":
            return httpx.Response(401)
        content = '{"terms":[]}' if failure == "empty_terms" else "这不是 JSON"
        return httpx.Response(200, json={"choices": [{"message": {"content": content}}]})

    use_provider(monkeypatch, provider)
    query = {"query": "合法域名"}
    with TestClient(main.create_app(tmp_path / "catalog.db")) as api:
        normal = api.post("/api/search", json=query).json()
        fallback = api.post("/api/search", json={**query, "expand": True}).json()
    assert fallback["mode"] == "fallback"
    assert fallback["terms"] == normal["terms"]
    assert fallback["results"] == normal["results"]


def test_missing_key_disables_model_but_search_still_returns_source(
    tmp_path, configured, monkeypatch,
):
    monkeypatch.delenv("LLM_API_KEY")
    with TestClient(main.create_app(tmp_path / "catalog.db")) as api:
        assert api.get("/api/health").json()["modelConfigured"] is False
        search = api.post("/api/search", json={"query": "合法域名", "expand": True}).json()
        assert search["mode"] == "fallback"
        assert search["results"][0]["page"] == 2


def test_insecure_remote_url_is_not_used_for_an_api_key(configured, monkeypatch):
    monkeypatch.setenv("LLM_BASE_URL", "http://model.example/v1")
    assert ModelSettings.from_environment() is None
    monkeypatch.setenv("LLM_BASE_URL", "http://127.0.0.1:8787/v1/")
    monkeypatch.setenv("LLM_TIMEOUT_SECONDS", "20")
    settings = ModelSettings.from_environment()
    assert settings.endpoint == "http://127.0.0.1:8787/v1/chat/completions"
    assert settings.timeout == 20.0


def test_provider_timeout_leaves_room_for_the_client_to_receive_fallback(configured, monkeypatch):
    monkeypatch.setenv("LLM_TIMEOUT_SECONDS", "35")
    assert ModelSettings.from_environment().timeout == 35
    monkeypatch.setenv("LLM_TIMEOUT_SECONDS", "36")
    assert ModelSettings.from_environment().timeout == 6
