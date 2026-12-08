"""F3 中文检索、边界输入及原文证据。"""

import pytest
from fastapi.testclient import TestClient

from main import create_app


@pytest.fixture
def api(tmp_path):
    with TestClient(create_app(tmp_path / "catalog.db")) as client:
        yield client


def test_chinese_query_links_back_to_the_matching_source(api):
    result = api.post("/api/search", json={"query": "  合法域名  "})
    assert result.status_code == 200
    search = result.json()
    assert search["mode"] == "keyword"
    assert search["query"] == "合法域名"
    assert search["terms"] == ["合法域名"]
    best = search["results"][0]
    assert best["materialId"] == "mobile-network-md"
    assert best["page"] == 2
    assert "合法域名" in best["excerpt"]
    source = api.get("/api/materials/mobile-network-md/pages/2").json()["text"]
    assert best["excerpt"] in " ".join(source.split())


def test_casefold_and_full_width_ascii_are_searchable(api):
    result = api.post("/api/search", json={"query": "ｈｔｔｐｓ"})
    assert result.status_code == 200
    assert result.json()["results"][0]["page"] == 2
    assert "HTTPS" in result.json()["results"][0]["excerpt"]


def test_synonyms_are_not_assumed_to_be_literal_matches(api):
    result = api.post("/api/search", json={"query": "真机连不上后端"})
    assert result.status_code == 200
    assert result.json()["mode"] == "keyword"
    assert result.json()["results"] == []


def test_empty_results_and_literal_special_characters_keep_catalog_intact(api):
    for query in ('火星奶茶', "'DROP TABLE materials; --", 'NEAR("不存在的术语")'):
        result = api.post("/api/search", json={"query": query})
        assert result.status_code == 200
        assert isinstance(result.json()["results"], list)
        if query == "火星奶茶":
            assert result.json()["results"] == []
    assert len(api.get("/api/materials").json()) == 3


@pytest.mark.parametrize("body", [
    {"query": ""}, {"query": "   "}, {"query": "？？？"},
    {"query": "A" * 121}, {"query": 123}, {"query": "HTTP", "expand": "yes"},
])
def test_invalid_query_has_422_without_server_error(api, body):
    assert api.post("/api/search", json=body).status_code == 422
