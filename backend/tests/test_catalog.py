"""F1 资料库和 F2 原文定位。"""

from pathlib import Path

from fastapi.testclient import TestClient

from main import create_app


def write_pdf(path: Path, page_texts: list[str]) -> None:
    """Write a small, text-layer PDF fixture using standard Helvetica."""
    refs = " ".join(f"{4 + 2 * i} 0 R" for i in range(len(page_texts)))
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        f"<< /Type /Pages /Count {len(page_texts)} /Kids [{refs}] >>".encode(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    for i, text in enumerate(page_texts):
        objects.append(
            f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 160] "
            f"/Resources << /Font << /F1 3 0 R >> >> /Contents {5 + 2 * i} 0 R >>".encode()
        )
        stream = f"BT /F1 14 Tf 30 100 Td ({text}) Tj ET".encode("ascii")
        objects.append(f"<< /Length {len(stream)} >>\nstream\n".encode() + stream + b"\nendstream")
    data = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for number, body in enumerate(objects, start=1):
        offsets.append(len(data))
        data.extend(f"{number} 0 obj\n".encode() + body + b"\nendobj\n")
    xref = len(data)
    data.extend(f"xref\n0 {len(offsets)}\n0000000000 65535 f \n".encode())
    for offset in offsets[1:]:
        data.extend(f"{offset:010} 00000 n \n".encode())
    data.extend(f"trailer\n<< /Size {len(offsets)} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    path.write_bytes(data)


def test_catalog_reports_original_course_data(tmp_path):
    app = create_app(tmp_path / "catalog.db")
    with TestClient(app) as api:
        assert api.get("/api/health").json()["status"] == "ok"
        documents = api.get("/api/materials").json()
        assert len(documents) == 3
        network = api.get("/api/materials/mobile-network-md").json()
        assert network in documents
        assert network == {
            "id": "mobile-network-md", "title": "小程序网络请求排查", "format": "md", "pageCount": 3,
        }
        hit = api.get("/api/materials/mobile-network-md/pages/2").json()
        assert hit["materialId"] == network["id"]
        assert hit["title"] == network["title"]
        assert hit["page"] == 2
        assert "合法域名" in hit["text"]
        assert "课堂练习一" not in hit["text"]


def test_pagination_rejects_invalid_or_deleted_locations(tmp_path):
    with TestClient(create_app(tmp_path / "catalog.db")) as api:
        assert api.get("/api/materials/missing").status_code == 404
        assert api.get("/api/materials/mobile-network-md/pages/0").status_code == 404
        assert api.get("/api/materials/mobile-network-md/pages/4").status_code == 404
        assert api.get("/api/materials/mobile-network-md/pages/not-a-page").status_code == 422


def test_pdf_pages_keep_physical_number_after_blank_page(tmp_path):
    materials = tmp_path / "materials"
    materials.mkdir()
    write_pdf(materials / "network.pdf", ["First source page", "", "Third source page"])
    write_pdf(materials / "blank.pdf", [""])
    (materials / "plain.txt").write_text("第一段\f第二段", encoding="utf-8")
    app = create_app(tmp_path / "catalog.db", materials)
    with TestClient(app) as api:
        assert api.get("/api/materials/network-pdf").json()["pageCount"] == 3
        assert api.get("/api/materials/network-pdf/pages/2").json()["text"] == ""
        assert api.get("/api/materials/network-pdf/pages/3").json()["text"] == "Third source page"
        assert api.get("/api/materials/blank-pdf").status_code == 404
        assert api.get("/api/materials/plain-txt/pages/2").json()["text"] == "第二段"


def test_rebuilding_index_does_not_keep_deleted_or_stale_text(tmp_path):
    source = tmp_path / "example.txt"
    source.write_text("原始文本", encoding="utf-8")
    database = tmp_path / "store" / "catalog.db"
    with TestClient(create_app(database, tmp_path)) as api:
        assert api.get("/api/materials/example-txt/pages/1").json()["text"] == "原始文本"
    source.write_text("新的文本", encoding="utf-8")
    with TestClient(create_app(database, tmp_path)) as api:
        assert api.get("/api/materials/example-txt/pages/1").json()["text"] == "新的文本"
    source.unlink()
    with TestClient(create_app(database, tmp_path)) as api:
        assert api.get("/api/materials").json() == []
