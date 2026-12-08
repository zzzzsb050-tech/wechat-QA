"""Private upload parsing and source selection regressions."""

from io import BytesIO
from zipfile import ZipFile

import pytest

from corpus import DocumentError, is_summary_question, parse_document, query_terms, retrieve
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


@pytest.mark.parametrize("with_alternate_content", [False, True])
def test_docx_extracts_text_boxes_and_table_cells_once(with_alternate_content):
    text_box = '<w:txbxContent><w:p><w:r><w:t>文本框内容</w:t></w:r></w:p></w:txbxContent>'
    drawing = f'<w:pict><v:shape><v:textbox>{text_box}</v:textbox></v:shape></w:pict>'
    if with_alternate_content:
        drawing = (
            '<mc:AlternateContent><mc:Choice Requires="wps">'
            f'<w:drawing><wps:wsp><wps:txbx>{text_box}</wps:txbx></wps:wsp></w:drawing>'
            f'</mc:Choice><mc:Fallback>{drawing}</mc:Fallback></mc:AlternateContent>'
        )
    document = office_file({
        "word/document.xml": (
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
            'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" '
            'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" '
            'xmlns:v="urn:schemas-microsoft-com:vml"><w:body>'
            f'<w:p><w:r><w:t>正文</w:t></w:r><w:r>{drawing}</w:r></w:p>'
            '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格内容</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
            '<w:p><w:r><w:t>结束段落</w:t></w:r></w:p></w:body></w:document>'
        )
    })
    first, = parse_document("课程.docx", document)
    assert first.locator == "第 1 至 4 段"
    assert first.text == "正文\n\n文本框内容\n\n表格内容\n\n结束段落"


@pytest.mark.parametrize(("strict", "with_sections"), [(False, False), (False, True), (True, False)])
def test_pptx_uses_presentation_order_for_the_citation(strict, with_sections):
    base = "http://purl.oclc.org/ooxml" if strict else "http://schemas.openxmlformats.org"
    version = "" if strict else "/2006"
    slide_ns = f"{base}/presentationml{version}/main"
    rel_ns = f"{base}/officeDocument{version}/relationships"
    drawing_ns = f"{base}/drawingml{version}/main"
    sections = (
        '<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}">'
        '<p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">'
        '<p14:section name="课程内容" id="{25FEF00A-2E17-4DA9-946C-51C49B835A82}">'
        '<p14:sldIdLst><p14:sldId id="256"/><p14:sldId id="257"/></p14:sldIdLst>'
        '</p14:section></p14:sectionLst></p:ext></p:extLst>'
    ) if with_sections else ""
    slides = office_file({
        "ppt/presentation.xml": (
            f'<p:presentation xmlns:p="{slide_ns}" xmlns:r="{rel_ns}">'
            '<p:sldIdLst><p:sldId id="256" r:id="second"/><p:sldId id="257" r:id="first"/></p:sldIdLst>'
            f"{sections}</p:presentation>"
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


@pytest.mark.parametrize("question", [
    "根据地",
    "根据地是什么？",
    "请根据上传的资料，解释根据地是什么？",
])
def test_retrieval_preserves_course_terms_in_contextual_questions(question):
    relevant = {"document_name": "讲义一", "text": "革命根据地的建设。"}
    unrelated = {"document_name": "讲义二", "text": "各地土壤类型不一样。"}
    assert "根据" in query_terms(question)
    assert retrieve(question, [unrelated, relevant]) == [relevant]


def test_generic_summary_and_unsearchable_questions_have_distinct_meanings():
    assert is_summary_question("请问，能否总结一下这些资料？")
    assert query_terms("请问，能否总结一下这些资料？") == ()
    assert not is_summary_question("？")
    assert query_terms("？") == ()
