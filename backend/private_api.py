"""The private document, model-settings, and answer endpoints."""

import asyncio
from collections import deque
from dataclasses import dataclass
from pathlib import PurePosixPath
import re
from threading import Lock
from time import monotonic
from typing import Annotated
import unicodedata

from cryptography.fernet import InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field, StrictBool
from starlette.concurrency import run_in_threadpool
from starlette.datastructures import MutableHeaders, UploadFile
from starlette.responses import JSONResponse

from corpus import (
    DocumentError, MAX_FILE_BYTES, SUPPORTED_EXTENSIONS, is_summary_question, parse_document, query_terms, retrieve,
)
from private_model import (
    MODEL_NAME, NO_EVIDENCE, PROVIDERS, ProviderError, allowed_custom_urls, answer_messages,
    cited_answer, complete, selected_base_url,
)
from workspace import MAX_DOCUMENTS, MissingDocument, WorkspaceLimit, WorkspaceStore


BEARER = HTTPBearer(auto_error=False)
PRIVATE_PATHS = {"/api/session", "/api/settings", "/api/settings/test", "/api/ask", "/api/documents"}
MAX_JSON_BYTES = 32 * 1024
MULTIPART_OVERHEAD = 64 * 1024
SESSION_WINDOW_SECONDS = 60
SESSIONS_PER_CLIENT = 8
SESSIONS_PER_PROCESS = 60
CONCURRENT_UPLOADS = 2
CONCURRENT_MODELS = 4
UPLOAD_READ_SECONDS = 120


class SettingsInput(BaseModel):
    provider: str = Field(max_length=32)
    base_url: str | None = Field(default=None, max_length=300)
    model: str = Field(max_length=128)
    api_key: str | None = Field(default=None, max_length=4096)
    clear_api_key: StrictBool = False


class DocumentFilter(BaseModel):
    document_ids: list[str] | None = Field(default=None, max_length=MAX_DOCUMENTS)


class PrivateSearchInput(DocumentFilter):
    query: str = Field(max_length=500)


class AnswerInput(DocumentFilter):
    question: str = Field(max_length=500)


class RenameInput(BaseModel):
    name: str = Field(max_length=128)


@dataclass(frozen=True)
class Workspace:
    store: WorkspaceStore
    id: str


class PrivateRequestPolicy:
    """Bound API request bodies before parsing and prevent private response caching."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path", "").rstrip("/")
        method = scope["method"]
        private = path in PRIVATE_PATHS or path.startswith("/api/documents/")
        if not private and (path != "/api/search" or method != "POST"):
            await self.app(scope, receive, send)
            return

        async def no_store(message):
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        send_response = no_store if private else send
        if method not in {"POST", "PUT"}:
            await self.app(scope, receive, send_response)
            return

        limit = MAX_FILE_BYTES + MULTIPART_OVERHEAD if (
            path == "/api/documents" and method == "POST"
        ) else MAX_JSON_BYTES
        content_length = dict(scope["headers"]).get(b"content-length", b"0")
        if not content_length.isdigit() or len(content_length) > 16:
            await JSONResponse({"detail": "无效的请求长度。"}, 400)(scope, receive, send_response)
            return
        if int(content_length) > limit:
            await JSONResponse({"detail": "请求内容超过大小限制。"}, 413)(scope, receive, send_response)
            return

        consumed = 0

        async def limit_body():
            nonlocal consumed
            message = await receive()
            consumed += len(message.get("body", b""))
            if consumed > limit:
                raise HTTPException(413, "请求内容超过大小限制。")
            return message

        await self.app(scope, limit_body, send_response)


def workspace_identity(
    request: Request, credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(BEARER)],
) -> Workspace:
    store: WorkspaceStore = request.app.state.qa_store
    owner = store.authenticate(credentials.credentials) if credentials else None
    if owner is None:
        raise HTTPException(401, "工作区会话无效。", headers={"WWW-Authenticate": "Bearer"})
    return Workspace(store, owner)


UserWorkspace = Annotated[Workspace, Depends(workspace_identity)]


def sanitize_name(value: str) -> str:
    value = unicodedata.normalize("NFKC", value).replace("\\", "/").split("/")[-1]
    value = "".join(character for character in value if not unicodedata.category(character).startswith("C"))
    value = " ".join(value.split())
    if not value or value in {".", ".."} or len(value) > 128:
        raise HTTPException(422, "资料名称应为 1 至 128 个字符。")
    return value


def find_evidence(
    workspace: Workspace, text: str, selected: list[str] | None, *, question_mode: bool = True,
) -> list[dict]:
    if not text:
        raise HTTPException(422, "请输入问题或检索词。")
    try:
        candidates = workspace.store.get_candidates(
            workspace.id, selected, query_terms(text, question_mode=question_mode),
            summary=question_mode and is_summary_question(text),
        )
    except MissingDocument as exc:
        raise HTTPException(404, str(exc)) from exc
    return retrieve(text, candidates, limit=5, question_mode=question_mode)


def safe_settings(config: dict | None) -> dict:
    if config is None:
        preset = PROVIDERS["deepseek"]
        return {
            "provider": "deepseek", "base_url": preset["base_url"],
            "model": preset["default_model"], "has_api_key": False,
        }
    return {
        "provider": config["provider"], "base_url": config["base_url"], "model": config["model"],
        "has_api_key": config["encrypted_key"] is not None,
    }


def create_private_router(transport=None) -> APIRouter:
    router = APIRouter(prefix="/api")
    allowlist = allowed_custom_urls()
    session_attempts: deque[tuple[float, str]] = deque()
    session_lock = Lock()
    upload_slots = asyncio.Semaphore(CONCURRENT_UPLOADS)
    model_slots = asyncio.Semaphore(CONCURRENT_MODELS)

    async def run_model(workspace: Workspace, messages: list[dict], max_tokens: int) -> str:
        config = await run_in_threadpool(workspace.store.get_settings, workspace.id)
        if not config or config["encrypted_key"] is None:
            raise HTTPException(409, "请先在设置中填写模型 API Key。")
        try:
            base = selected_base_url(config["provider"], config["base_url"], allowlist)
            key = workspace.store.decrypt_key(config["encrypted_key"])
        except (ValueError, InvalidToken) as exc:
            raise HTTPException(409, "保存的模型配置已不可用，请重新填写模型设置。") from exc
        if model_slots.locked():
            raise HTTPException(503, "模型请求较多，请稍后重试。", headers={"Retry-After": "2"})
        async with model_slots:
            try:
                return await complete(
                    config["provider"], base, config["model"], key, messages,
                    max_tokens=max_tokens, transport=transport,
                )
            except ProviderError as exc:
                raise HTTPException(exc.status, str(exc)) from exc

    @router.post("/session", status_code=201)
    def create_session(request: Request) -> dict:
        client = request.client.host if request.client else "unknown"
        with session_lock:
            now = monotonic()
            while session_attempts and session_attempts[0][0] <= now - SESSION_WINDOW_SECONDS:
                session_attempts.popleft()
            client_attempts = sum(host == client for _, host in session_attempts)
            if len(session_attempts) >= SESSIONS_PER_PROCESS or client_attempts >= SESSIONS_PER_CLIENT:
                raise HTTPException(
                    429, "创建资料空间过于频繁，请稍后重试。",
                    headers={"Retry-After": str(SESSION_WINDOW_SECONDS)},
                )
            session_attempts.append((now, client))
        try:
            return {"token": request.app.state.qa_store.create_session()}
        except WorkspaceLimit as exc:
            raise HTTPException(429, str(exc)) from exc

    @router.get("/providers")
    def providers() -> dict:
        return {"providers": [{"id": key, **entry} for key, entry in PROVIDERS.items()]}

    @router.get("/settings")
    def get_settings(workspace: UserWorkspace) -> dict:
        return safe_settings(workspace.store.get_settings(workspace.id))

    @router.put("/settings")
    def update_settings(payload: SettingsInput, workspace: UserWorkspace) -> dict:
        provider = payload.provider.strip()
        model = payload.model.strip()
        key = (payload.api_key or "").strip()
        if not MODEL_NAME.fullmatch(model):
            raise HTTPException(422, "模型名称格式无效。")
        if (key and not re.fullmatch(r"[\x21-\x7e]+", key)) or (key and payload.clear_api_key):
            raise HTTPException(422, "API Key 格式无效，或与清除选项冲突。")
        try:
            address = selected_base_url(provider, payload.base_url, allowlist)
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
        return workspace.store.save_settings(
            workspace.id, provider=provider, base_url=address, model=model, api_key=key,
            clear_key=payload.clear_api_key,
        )

    @router.post("/settings/test")
    async def test_settings(workspace: UserWorkspace) -> dict:
        await run_model(workspace, [{"role": "user", "content": "只回答 OK。"}], 64)
        return {"ok": True}

    @router.get("/documents")
    def documents(workspace: UserWorkspace) -> dict:
        return {"documents": workspace.store.get_documents(workspace.id)}

    @router.post("/documents", status_code=201)
    async def upload_document(request: Request, workspace: UserWorkspace) -> dict:
        if upload_slots.locked():
            raise HTTPException(503, "当前导入较多，请稍后重试。", headers={"Retry-After": "2"})
        async with upload_slots:
            try:
                async with asyncio.timeout(UPLOAD_READ_SECONDS), request.form(
                    max_files=1, max_fields=1, max_part_size=2048,
                ) as form:
                    entry = form.get("file")
                    filename = form.get("filename")
                    if not isinstance(entry, UploadFile):
                        raise HTTPException(422, "请选择要上传的文件。")
                    name = sanitize_name(filename if isinstance(filename, str) and filename else entry.filename or "")
                    suffix = PurePosixPath(name).suffix.lower()
                    if suffix not in SUPPORTED_EXTENSIONS:
                        raise HTTPException(422, "支持 PDF、TXT、MD、DOCX、PPTX 和 CSV。")
                    size = entry.size
                    if size is not None:
                        if size > MAX_FILE_BYTES:
                            raise HTTPException(413, "单份资料不超过 50 MiB。")
                        await run_in_threadpool(workspace.store.ensure_upload_capacity, workspace.id, size)
                    content = await entry.read(MAX_FILE_BYTES + 1)
                if len(content) > MAX_FILE_BYTES:
                    raise HTTPException(413, "单份资料不超过 50 MiB。")
                if len(content) != size:
                    await run_in_threadpool(workspace.store.ensure_upload_capacity, workspace.id, len(content))
                chunks = await run_in_threadpool(parse_document, name, content)
                return await run_in_threadpool(
                    workspace.store.insert_document, workspace.id, name, suffix[1:], len(content), chunks,
                )
            except TimeoutError as exc:
                raise HTTPException(408, "接收资料超时，请检查网络后重试。") from exc
            except (DocumentError, WorkspaceLimit) as exc:
                raise HTTPException(422, str(exc)) from exc

    @router.post("/documents/search")
    def search_documents(payload: PrivateSearchInput, workspace: UserWorkspace) -> dict:
        return {"results": find_evidence(workspace, payload.query.strip(), payload.document_ids, question_mode=False)}

    @router.get("/documents/{document_id}")
    def document(document_id: str, workspace: UserWorkspace) -> dict:
        row = workspace.store.get_document(workspace.id, document_id)
        if row is None:
            raise HTTPException(404, "资料不存在。")
        return row

    @router.put("/documents/{document_id}")
    def rename_document(document_id: str, payload: RenameInput, workspace: UserWorkspace) -> dict:
        row = workspace.store.rename_document(workspace.id, document_id, sanitize_name(payload.name))
        if row is None:
            raise HTTPException(404, "资料不存在。")
        return row

    @router.delete("/documents/{document_id}")
    def delete_document(document_id: str, workspace: UserWorkspace) -> dict:
        if not workspace.store.delete_document(workspace.id, document_id):
            raise HTTPException(404, "资料不存在。")
        return {"ok": True}

    @router.get("/documents/{document_id}/chunks/{chunk_id}")
    def document_chunk(document_id: str, chunk_id: str, workspace: UserWorkspace) -> dict:
        row = workspace.store.get_chunk(workspace.id, document_id, chunk_id)
        if row is None:
            raise HTTPException(404, "原文位置不存在。")
        return row

    @router.post("/ask")
    async def ask(payload: AnswerInput, workspace: UserWorkspace) -> dict:
        question = payload.question.strip()
        sources = await run_in_threadpool(find_evidence, workspace, question, payload.document_ids)
        if not sources:
            return {"answer": NO_EVIDENCE, "answer_parts": [], "citations": [], "status": "no_evidence"}
        answer = await run_model(workspace, answer_messages(question, sources), 750)
        return cited_answer(answer, sources)

    return router
