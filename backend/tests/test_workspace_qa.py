from pathlib import Path
import json

import httpx
from fastapi.testclient import TestClient

from main import create_app


TEST_KEY = "example-test-key-for-workspace"


def application(tmp_path: Path, handler):
    return create_app(
        db_path=tmp_path / "catalog.sqlite3",
        materials_dir=Path(__file__).resolve().parents[1] / "samples",
        qa_db_path=tmp_path / "qa.sqlite3",
        qa_transport=httpx.MockTransport(handler),
    )


def authorize(client):
    session = client.post("/api/session")
    assert session.is_success
    return {"Authorization": f"Bearer {session.json()['token']}"}


def connect_model(client, headers):
    saved = client.put(
        "/api/settings",
        headers=headers,
        json={"provider": "deepseek", "model": "deepseek-flash", "api_key": TEST_KEY},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["has_api_key"] is True
    assert TEST_KEY not in saved.text


def upload_lesson(client, headers):
    lesson = "课程联调手册\n微信真机访问后端时，应使用配置了合法域名的 HTTPS 接口。"
    response = client.post(
        "/api/documents",
        headers=headers,
        files={"file": ("wx-temp", lesson.encode(), "application/octet-stream")},
        data={"filename": "课程联调手册.md"},
    )
    assert response.is_success, response.text
    return response.json()


def completion(answer):
    return httpx.Response(200, json={"choices": [{"message": {"content": answer}}]})


def test_configure_upload_ask_follow_citation_and_reopen(tmp_path):
    requests = []

    def answer(request):
        assert request.url.host == "api.deepseek.com"
        assert request.url.path.endswith("/chat/completions")
        assert request.headers["Authorization"] == f"Bearer {TEST_KEY}"
        request_body = json.loads(request.content)
        requests.append(request_body)
        if len(requests) == 1:
            return completion("已连通")
        context = json.dumps(request_body["messages"], ensure_ascii=False)
        assert "合法域名" in context
        assert "【出处1】" in context
        return completion("检查合法域名，并通过 HTTPS 访问后端。【出处1】")

    with TestClient(application(tmp_path, answer)) as client:
        headers = authorize(client)
        assert client.get("/api/documents").status_code == 401
        connect_model(client, headers)
        assert client.post("/api/settings/test", headers=headers).json()["ok"] is True
        document = upload_lesson(client, headers)
        assert document["format"] == "md"
        assert document["chunk_count"] >= 1
        renamed = client.put(
            f"/api/documents/{document['id']}",
            headers=headers,
            json={"name": "真机联调笔记"},
        )
        assert renamed.is_success and renamed.json()["name"] == "真机联调笔记"

        search = client.post("/api/documents/search", headers=headers, json={"query": "合法域名"})
        assert search.is_success and search.json()["results"]

        question = {"question": "微信真机如何配置合法域名？", "document_ids": [document["id"]]}
        asked = client.post("/api/ask", headers=headers, json=question)
        assert asked.status_code == 200, asked.text
        result = asked.json()
        assert result["status"] == "answered"
        assert "HTTPS" in result["answer"] and "[1]" in result["answer"]
        assert result["answer_parts"][-1] == {"text": "[1]", "number": 1}
        citation, = result["citations"]
        assert citation["document_id"] == document["id"]
        assert citation["document_name"] == "真机联调笔记"
        assert "合法域名" in citation["text"]

        reference = f"/api/documents/{document['id']}/chunks/{citation['id']}"
        assert client.get(reference, headers=headers).json()["text"] == citation["text"]

        other = authorize(client)
        assert client.get("/api/documents", headers=other).json()["documents"] == []
        assert client.get("/api/settings", headers=other).json()["has_api_key"] is False
        assert client.get(reference, headers=other).status_code == 404
        assert client.delete(f"/api/documents/{document['id']}", headers=other).status_code == 404

    assert len(requests) == 2
    assert TEST_KEY.encode() not in (tmp_path / "qa.sqlite3").read_bytes()

    with TestClient(application(tmp_path, answer)) as restarted:
        saved_docs = restarted.get("/api/documents", headers=headers).json()["documents"]
        assert [item["id"] for item in saved_docs] == [document["id"]]
        assert restarted.get("/api/settings", headers=headers).json()["has_api_key"] is True
        assert restarted.get(reference, headers=headers).is_success
        assert restarted.delete(f"/api/documents/{document['id']}", headers=headers).is_success
        assert restarted.get(reference, headers=headers).status_code == 404


def test_questions_without_retrieved_content_do_not_call_model(tmp_path):
    def unexpected_call(_):
        raise AssertionError("Questions without evidence must not call the model")

    with TestClient(application(tmp_path, unexpected_call)) as client:
        headers = authorize(client)
        connect_model(client, headers)
        upload_lesson(client, headers)
        missing = client.post("/api/ask", headers=headers, json={"question": "ukulele guitar"})
        assert missing.is_success
        assert missing.json()["status"] == "no_evidence"
        assert missing.json()["citations"] == []
        explicitly_empty = client.post(
            "/api/ask",
            headers=headers,
            json={"question": "合法域名", "document_ids": []},
        )
        assert explicitly_empty.json()["status"] == "no_evidence"


def test_keyword_search_does_not_sample_unrelated_summary_evidence(tmp_path):
    requests = []

    def model(request):
        requests.append(json.loads(request.content))
        return completion("讲义说明合法域名的配置。【出处1】")

    with TestClient(application(tmp_path, model)) as client:
        headers = authorize(client)
        connect_model(client, headers)
        document = upload_lesson(client, headers)
        scope = {"document_ids": [document["id"]]}
        for keyword, expected in [("介绍资料", False), ("域", True)]:
            response = client.post("/api/documents/search", headers=headers, json={"query": keyword, **scope})
            assert response.is_success
            assert bool(response.json()["results"]) is expected
        assert not requests

        answer = client.post("/api/ask", headers=headers, json={"question": "介绍资料", **scope})
        assert answer.is_success
        assert answer.json()["status"] == "answered"
        assert len(requests) == 1


def test_uncited_model_answer_is_not_published(tmp_path):
    def fabricate_reference(_):
        return completion("这个句子没有相应依据。【出处99】")

    with TestClient(application(tmp_path, fabricate_reference)) as client:
        headers = authorize(client)
        connect_model(client, headers)
        upload_lesson(client, headers)
        answered = client.post("/api/ask", headers=headers, json={"question": "合法域名"})
        assert answered.is_success
        body = answered.json()
        assert body["status"] == "uncited"
        assert "这个句子没有相应依据" not in body["answer"]
        assert "[99]" not in body["answer"]


def test_rejects_unconfigured_model_destination(tmp_path, monkeypatch):
    monkeypatch.delenv("QA_ALLOWED_API_BASE_URLS", raising=False)

    def unexpected_call(_):
        raise AssertionError("An unconfigured destination must not receive traffic")

    with TestClient(application(tmp_path, unexpected_call)) as client:
        headers = authorize(client)
        rejected = client.put(
            "/api/settings",
            headers=headers,
            json={
                "provider": "custom",
                "base_url": "https://unconfigured.example/v1",
                "model": "test",
                "api_key": TEST_KEY,
            },
        )
        assert rejected.status_code in (400, 422)
        assert TEST_KEY not in rejected.text
        assert client.get("/api/settings", headers=headers).json()["has_api_key"] is False
