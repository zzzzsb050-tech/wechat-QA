"""Synthetic, redistributable PDF fixtures. No personal course files required."""
from io import BytesIO
from unittest.mock import patch

import pytest
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, DecodedStreamObject, DictionaryObject, NameObject, TextStringObject

from catalog import read_material
from corpus import parse_document
from pdf_text import extract_page_text


def dictionary(**fields):
    return DictionaryObject({NameObject("/" + key): value for key, value in fields.items()})


def stream(data):
    result = DecodedStreamObject()
    result.set_data(data)
    return result


def sample(ordering="GB1", to_unicode=None, encoding="Identity-H"):
    info = dictionary(Registry=TextStringObject("Adobe"), Ordering=TextStringObject(ordering))
    descendant = dictionary(Type=NameObject("/Font"), Subtype=NameObject("/CIDFontType0"), CIDSystemInfo=info)
    font = dictionary(Type=NameObject("/Font"), Subtype=NameObject("/Type0"), BaseFont=NameObject("/Test"),
                      Encoding=NameObject("/" + encoding), DescendantFonts=ArrayObject([descendant]))
    if to_unicode is not None:
        font[NameObject("/ToUnicode")] = stream(to_unicode)
    file = PdfWriter()
    # Reuse one font. Each page needs different mappings.
    shared = file._add_object(font)
    for command in (b"<05e709d8> Tj", b"[<05a5> 0 <11a3>] TJ"):
        page = file.add_blank_page(width=220, height=120)
        page[NameObject("/Resources")] = dictionary(Font=dictionary(F1=shared))
        page[NameObject("/Contents")] = stream(b"BT /F1 14 Tf 20 90 Td " + command + b" ET")
    data = BytesIO()
    file.write(data)
    return data.getvalue()


def test_gb1_uploaded_and_catalog_pdf_keep_chinese_and_physical_pages(tmp_path):
    data = sample()
    result = parse_document("课件.pdf", data)
    assert [(r.locator, r.text) for r in result] == [("第 1 页", "定理"), ("第 2 页", "的证")]
    pdf = tmp_path / "lecture.pdf"
    pdf.write_bytes(data)
    assert read_material(pdf).pages == ("定理", "的证")
    assert pdf.read_bytes() == data


def test_gb1_provided_mapping_has_priority():
    explicit = b"2 beginbfchar\n<05e7> <4e2d>\n<09d8> <6587>\nendbfchar\n"
    assert extract_page_text(PdfReader(BytesIO(sample(to_unicode=explicit))).pages[0]) == "中文"


@pytest.mark.parametrize("options", [{"ordering":"Identity"}, {"ordering":"Japan1"}, {"encoding":"UniGB-UCS2-H"}])
def test_other_font_systems_keep_the_original_extractor(options):
    page = PdfReader(BytesIO(sample(**options))).pages[0]
    with patch("pdf_text._page_map", side_effect=AssertionError("wrong mapping")):
        assert extract_page_text(page) == page.extract_text()


def test_gb1_shared_resource_restored_after_failure():
    reader = PdfReader(BytesIO(sample()))
    first, second = reader.pages
    font = first["/Resources"]["/Font"]["/F1"]
    assert "/ToUnicode" not in font
    with patch.object(first, "extract_text", side_effect=ValueError("interrupted")), pytest.raises(ValueError):
        extract_page_text(first)
    assert "/ToUnicode" not in font
    assert extract_page_text(second) == "的证"
    assert extract_page_text(first) == "定理"
    assert "/ToUnicode" not in font

def test_gb1_reference_data_has_ranges_and_multibyte_destinations():
    from pdf_text import _gb1_table

    table = _gb1_table()
    assert len(table) == 30284
    assert table[0x05E7] == b"5b9a"
    assert table[0x560F] == b"90cefe00"
    assert table[0x5620] == b"d840dc87"
    assert table[0x764B] == b"a4c6"
