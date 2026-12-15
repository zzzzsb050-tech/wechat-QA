"""Extract PDF text without treating Adobe-GB1 glyph IDs as Unicode."""
from functools import cache
from pathlib import Path
from struct import iter_unpack

from pypdf import PageObject
from pypdf.generic import (
    ArrayObject, ByteStringObject, ContentStream, DecodedStreamObject, DictionaryObject,
    NameObject, TextStringObject,
)

_TO_UNICODE = NameObject("/ToUnicode")
_MAP_FILE = Path(__file__).with_name("resources") / "Adobe-GB1-UCS2"


@cache
def _gb1_table() -> dict[int, bytes]:
    """Read only the bfchar and sequential bfrange records of the bundled Adobe map."""
    table = {}
    in_block = False
    for line in _MAP_FILE.read_bytes().splitlines():
        if line.endswith((b" beginbfchar", b" beginbfrange")):
            in_block = True
        elif line in (b"endbfchar", b"endbfrange"):
            in_block = False
        elif in_block:
            first, *end, value = (word[1:-1] for word in line.split())
            start = int(first, 16)
            if not end:
                # Keep multi-code-unit destinations (including surrogate pairs) intact.
                table[start] = value
            else:
                base = int(value, 16)
                for cid in range(start, int(end[0], 16) + 1):
                    table[cid] = f"{base + cid - start:04x}".encode("ascii")
    return table


def _needs_gb1(font) -> bool:
    if not isinstance(font, DictionaryObject):
        return False
    if font.get("/Subtype") != "/Type0" or _TO_UNICODE in font:
        return False
    if font.get("/Encoding") not in ("/Identity-H", "/Identity-V"):
        return False
    descendants = font.get("/DescendantFonts")
    family = descendants.get_object() if descendants else None
    if not isinstance(family, ArrayObject) or len(family) != 1:
        return False
    child = family[0].get_object()
    info = child.get("/CIDSystemInfo") if isinstance(child, DictionaryObject) else None
    system = info.get_object() if info else None
    return (
        isinstance(system, DictionaryObject)
        and system.get("/Registry") == "Adobe"
        and system.get("/Ordering") == "GB1"
    )


def _page_map(contents: ContentStream) -> DecodedStreamObject | None:
    # Parsing the entire 30k-entry CMap for every page and font is too costly.
    # Identity encodings use two bytes per CID. Include only codes in text operators.
    codes = set()
    for operands, operator in contents.operations:
        if not operands or operator not in (b"Tj", b"TJ", b"'", b'"'):
            continue
        spans = operands[0] if operator == b"TJ" else [operands[-1]]
        if not isinstance(spans, list):
            continue
        for span in spans:
            if not isinstance(span, (TextStringObject, ByteStringObject)):
                continue
            data = span.original_bytes
            if len(data) % 2 == 0:
                codes.update(cid for (cid,) in iter_unpack(">H", data))
    table = _gb1_table()
    pairs = [b"<%04x> <%s>" % (cid, table[cid]) for cid in sorted(codes) if cid in table]
    if not pairs:
        return None
    lines = [b"begincmap", b"1 begincodespacerange", b"<0000> <FFFF>", b"endcodespacerange"]
    for offset in range(0, len(pairs), 100):
        block = pairs[offset:offset + 100]
        lines.extend([b"%d beginbfchar" % len(block), *block, b"endbfchar"])
    stream = DecodedStreamObject()
    stream.set_data(b"\n".join([*lines, b"endcmap"]))
    return stream


def extract_page_text(page: PageObject, contents: ContentStream | None = None) -> str:
    """Supply a missing mapping for this extraction only, preserving embedded maps."""
    resources = page.get("/Resources")
    resources = resources.get_object() if resources else None
    fonts = resources.get("/Font") if isinstance(resources, DictionaryObject) else None
    fonts = fonts.get_object() if fonts else None
    if not isinstance(fonts, DictionaryObject):
        return page.extract_text() or ""
    candidates = list(filter(_needs_gb1, (ref.get_object() for ref in fonts.values())))
    if not candidates:
        return page.extract_text() or ""
    if contents is None:
        contents = page.get_contents()
    mapping = _page_map(contents) if contents is not None else None
    if mapping is None:
        return page.extract_text() or ""
    # Many PDF pages share font objects. Never leave a page-specific subset on them.
    try:
        for font in candidates:
            font[_TO_UNICODE] = mapping
        return page.extract_text() or ""
    finally:
        for font in candidates:
            font.pop(_TO_UNICODE, None)
