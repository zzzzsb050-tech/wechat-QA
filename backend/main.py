"""FastAPI routes for the course materials mini program."""

from contextlib import asynccontextmanager, closing
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, StrictBool

from catalog import build_catalog, connect, get_material, get_page, list_materials
from model import ModelSettings, expand_query
from private_api import PrivateRequestPolicy, create_private_router
from search import lookup, tokens
from workspace import WorkspaceStore


BACKEND = Path(__file__).resolve().parent


class SearchRequest(BaseModel):
    query: str = Field(max_length=120)
    expand: StrictBool = False


def create_app(
    db_path: Path | None = None, materials_dir: Path | None = None, *,
    qa_db_path: Path | None = None, qa_transport=None,
) -> FastAPI:
    database = db_path or Path(os.getenv("COURSE_DB_PATH") or BACKEND / "runtime" / "catalog.sqlite3")
    course_materials = materials_dir or Path(os.getenv("COURSE_MATERIALS_DIR") or BACKEND / "samples")
    model = ModelSettings.from_environment()
    private_database = qa_db_path or Path(os.getenv("QA_DB_PATH") or database.parent / "workspaces.sqlite3")

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        build_catalog(database, course_materials)
        app.state.qa_store = WorkspaceStore(private_database)
        app.state.qa_store.initialize()
        yield

    app = FastAPI(title="课程资料检索助手", lifespan=lifespan)
    app.add_middleware(PrivateRequestPolicy)
    preview_origin = os.getenv("COURSE_DEMO_CORS_ORIGIN")
    if preview_origin:
        app.add_middleware(
            CORSMiddleware, allow_origins=[preview_origin], allow_methods=["GET", "POST", "PUT", "DELETE"],
            allow_headers=["Content-Type", "Authorization"],
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        if request.url.path.rstrip("/") == "/api/settings":
            return JSONResponse({"detail": "模型设置无效，请检查服务商、地址、模型和密钥。"}, status_code=422)
        return await request_validation_exception_handler(request, exc)

    @app.get("/api/health")
    def health() -> dict:
        return {"status": "ok", "modelConfigured": model is not None}

    @app.get("/api/materials")
    def materials() -> list[dict]:
        return list_materials(database)

    @app.get("/api/materials/{material_id}")
    def material(material_id: str) -> dict:
        item = get_material(database, material_id)
        if item is None:
            raise HTTPException(404, "资料不存在")
        return item

    @app.get("/api/materials/{material_id}/pages/{page}")
    def material_page(material_id: str, page: int) -> dict:
        item = get_page(database, material_id, page)
        if item is None:
            raise HTTPException(404, "资料或页码不存在")
        return item

    @app.post("/api/search")
    def search(body: SearchRequest) -> dict:
        query = " ".join(body.query.split())
        if not tokens(query):
            raise HTTPException(422, "请输入可检索的关键词")
        expanded = expand_query(model, query) if body.expand and model else []
        mode = "keyword"
        if body.expand:
            mode = "expanded" if expanded else "fallback"
        terms = [query, *expanded]
        with closing(connect(database)) as db:
            results = lookup(db, terms)
        return {"query": query, "mode": mode, "terms": terms, "results": results}

    app.include_router(create_private_router(qa_transport))
    return app


app = create_app()
