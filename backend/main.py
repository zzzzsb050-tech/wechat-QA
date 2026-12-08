"""FastAPI routes for the course materials mini program."""

from contextlib import asynccontextmanager, closing
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field, StrictBool

from catalog import build_catalog, connect, get_material, get_page, list_materials
from model import ModelSettings, expand_query
from search import lookup, tokens


BACKEND = Path(__file__).resolve().parent


class SearchRequest(BaseModel):
    query: str = Field(max_length=120)
    expand: StrictBool = False


def create_app(db_path: Path | None = None, materials_dir: Path | None = None) -> FastAPI:
    database = db_path or Path(os.getenv("COURSE_DB_PATH") or BACKEND / "runtime" / "catalog.sqlite3")
    course_materials = materials_dir or Path(os.getenv("COURSE_MATERIALS_DIR") or BACKEND / "samples")
    model = ModelSettings.from_environment()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        build_catalog(database, course_materials)
        yield

    app = FastAPI(title="课程资料检索助手", lifespan=lifespan)
    preview_origin = os.getenv("COURSE_DEMO_CORS_ORIGIN")
    if preview_origin:
        app.add_middleware(
            CORSMiddleware, allow_origins=[preview_origin], allow_methods=["GET", "POST"],
            allow_headers=["Content-Type"],
        )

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

    return app


app = create_app()
