"""Private upload parsing and source selection regressions."""

from io import BytesIO
from zipfile import ZipFile

import pytest

from corpus import DocumentError, parse_document, retrieve
from test_catalog import write_pdf


def office_file(parts: dict[str, str]) -> bytes:
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        for name, body in parts.items():
            archive.writestr(name, body)
    return buffer.getvalue()


def test_uploaded_pdf_keeps_the_physical_page_number(tmp_path):
    source = tmp_path / "notes.pdf"
    write_pdf(source, ["Start", "", "Last source"])
    chunks = parse_document(source.name, source.read_bytes())
    assert [(chunk.locator, chunk.text) for chunk in chunks] == [
        ("第 1 页", "Start"),
        ("第 3 页", "Last source"),
    ]


def test_upload_reads_markdown_page_breaks_and_chinese_text_encoding():
    text = "第一节\n<!-- page -->\n第二节"
    chunks = parse_document("讲义.MD", text.encode("gb18030"))
    assert [(chunk.locator, chunk.text) for chunk in chunks] == [
        ("第 1 页", "第一节"),
        ("第 2 页", "第二节"),
    ]


def test_docx_joins_runs_before_indexing():
    document = office_file({
        "word/document.xml": (
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            "<w:body><w:p><w:r><w:t>小程序</w:t></w:r><w:r><w:t>开发</w:t></w:r></w:p>"
            "</w:body></w:document>"
        )
    })
    first, = parse_document("课程.docx", document)
    assert first.locator == "第 1 段"
    assert first.text == "小程序开发"


def test_pptx_uses_presentation_order_for_the_citation():
    slide_ns = "http://schemas.openxmlformats.org/presentationml/2006/main"
    rel_ns = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    drawing_ns = "http://schemas.openxmlformats.org/drawingml/2006/main"
    slides = office_file({
        "ppt/presentation.xml": (
            f'<p:presentation xmlns:p="{slide_ns}" xmlns:r="{rel_ns}">'
            '<p:sldIdLst><p:sldId id="256" r:id="second"/><p:sldId id="257" r:id="first"/></p:sldIdLst>'
            "</p:presentation>"
        ),
        "ppt/_rels/presentation.xml.rels": (
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            f'<Relationship Id="first" Type="{rel_ns}/slide" Target="slides/slide1.xml"/>'
            f'<Relationship Id="second" Type="{rel_ns}/slide" Target="slides/slide2.xml"/>'
            "</Relationships>"
        ),
        "ppt/slides/slide1.xml": f'<a:p xmlns:a="{drawing_ns}"><a:r><a:t>网络</a:t></a:r></a:p>',
        "ppt/slides/slide2.xml": f'<a:p xmlns:a="{drawing_ns}"><a:r><a:t>基础</a:t></a:r></a:p>',
    })
    assert [(chunk.locator, chunk.text) for chunk in parse_document("课程.pptx", slides)] == [
        ("第 1 张幻灯片", "基础"),
        ("第 2 张幻灯片", "网络"),
    ]


@pytest.mark.parametrize(("filename", "content", "detail"), [
    ("notes.txt", b"", "空文件"),
    ("image.png", b"binary", "请选择"),
    ("notes.docx", b"invalid", "读取失败"),
    ("notes.md", b"\x00\x01", "文本编码"),
    ("notes.docx", office_file({"word/document.xml": "<!DOCTYPE document><document/>"}), "XML 声明"),
])
def test_unsupported_and_invalid_uploads_have_actionable_errors(filename, content, detail):
    with pytest.raises(DocumentError, match=detail):
        parse_document(filename, content)


def test_retrieval_prefers_source_text_and_leaves_unrelated_questions_unanswered():
    candidates = [
        {"id": "a", "document_name": "HTTPS 练习", "text": "使用本地缓存加载收藏。"},
        {"id": "b", "document_name": "网络联调", "text": "真机联调时，请求地址需使用 HTTPS，并设置合法域名。"},
        {"id": "c", "document_name": "收藏复习", "text": "查询已经收藏的材料，不发起网络请求。"},
    ]
    results = retrieve("请问真机联调为什么需要 ｈｔｔｐｓ？", candidates)
    assert results[0] == candidates[1]
    assert all(result["id"] != "a" for result in results)
    assert retrieve("火星地质探测", candidates) == []
