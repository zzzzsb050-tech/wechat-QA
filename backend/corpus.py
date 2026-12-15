"""Extract and rank citable passages from the current user's materials."""

from collections import Counter
from dataclasses import dataclass
from io import BytesIO
from math import log
from pathlib import PurePosixPath
from posixpath import normpath
import re
from typing import Iterable
import unicodedata
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

from pypdf import PdfReader
from pypdf.errors import PyPdfError

from pdf_text import extract_page_text
from search import fold_text, tokens


SUPPORTED_EXTENSIONS = {".csv", ".docx", ".md", ".pdf", ".pptx", ".txt"}
MAX_FILE_MIB = 50
MAX_FILE_BYTES = MAX_FILE_MIB * 1024 * 1024
MAX_PAGES = 200
MAX_TEXT_CHARS = 320_000
MAX_CHUNKS = 500
MAX_OFFICE_BYTES = 96 * 1024 * 1024
MAX_XML_BYTES = 4 * 1024 * 1024
MAX_PDF_STREAM_BYTES = 4 * 1024 * 1024
MAX_PDF_CONTENT_BYTES = 48 * 1024 * 1024
CHUNK_CHARS = 850
CHUNK_OVERLAP = 100

PAGE_BREAK = re.compile(r"(?m)^[ \t]*<!-- page -->[ \t]*$|\f")
PARAGRAPH_BREAK = re.compile(r"\n[ \t]*\n+")
XML_DECLARATION = re.compile(r"<!\s*(?:DOCTYPE|ENTITY)\b", flags=re.IGNORECASE)
ALTERNATE_CONTENT = "{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent"
SLIDE_PART = re.compile(r"ppt/slides/[^/]+\.xml")
SLIDE_RELATIONSHIP_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
STRICT_SLIDE_RELATIONSHIP_ID = "{http://purl.oclc.org/ooxml/officeDocument/relationships}id"
QUESTION_PREFIX = re.compile(
    r"^(?:(?:请问|你好|请告诉我|我想知道|什么是|为什么|怎么|如何|能不能|能否|"
    r"请解释|请说明|请回答|请列举|有哪些|"
    r"(?:上传的|这份|这些|上述)?(?:文档|资料|课件)(?:中|里)|"
    r"请?根据(?:上传的|这份|这些|上述)?(?:文档|资料|课件)(?:中|里)?(?=[\s,，:：]|请))"
    r"[\s,，:：]*)+"
)
QUESTION_SUFFIX = re.compile(r"(?:是什么|怎么样|有什么|有哪些|在?(?:哪一页|第几页)|一下)$")
SUMMARY_QUESTION = re.compile(
    r"请?(?:简单|简要)?(?:概括|总结|梳理|介绍)(?:一下)?"
    r"(?:这(?:份|个|篇|些))?(?:文档|课件|资料|(?:的)?主要内容)(?:的?(?:主要内容|内容|要点))?"
)


class DocumentError(ValueError):
    """An upload could not be indexed for a reason the user can address."""


@dataclass(frozen=True)
class Chunk:
    locator: str
    text: str


def parse_document(filename: str, content: bytes) -> list[Chunk]:
    suffix = PurePosixPath(filename.replace("\\", "/")).suffix.lower()
    if suffix not in SUPPORTED_EXTENSIONS:
        raise DocumentError("请选择 PDF、DOCX、PPTX、TXT、Markdown 或 CSV 文件")
    if not content:
        raise DocumentError("资料是空文件")
    if len(content) > MAX_FILE_BYTES:
        raise DocumentError(f"单份资料不能超过 {MAX_FILE_MIB} MiB，请拆分后上传")

    if suffix == ".pdf":
        units = _pdf_units(content)
    elif suffix in {".docx", ".pptx"}:
        units = _office_units(content, suffix)
    else:
        units = _text_units(content, suffix)

    chunks = []
    total = 0
    for locator, raw in units:
        text = _clean(raw)
        if not text:
            continue
        total += len(text)
        if total > MAX_TEXT_CHARS:
            raise DocumentError("资料的正文过长，请拆分后上传")
        chunks.extend(Chunk(locator, part) for part in _chunk_text(text))
        if len(chunks) > MAX_CHUNKS:
            raise DocumentError("资料段落过多，请拆分后上传")
    if not chunks:
        detail = "没有可检索文本，请先对扫描版 PDF 做 OCR" if suffix == ".pdf" else "资料没有可检索文本"
        raise DocumentError(detail)
    return chunks


def _clean(text: str) -> str:
    # Some embedded PDF fonts expose isolated surrogate code points.
    safe = text.encode("utf-8", errors="replace").decode("utf-8")
    safe = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", safe)
    return safe.replace("\r\n", "\n").replace("\r", "\n").strip()


def _chunk_text(text: str) -> Iterable[str]:
    start = 0
    while start < len(text):
        end = min(start + CHUNK_CHARS, len(text))
        if end < len(text):
            window = text[end - 200:end]
            boundary = max(window.rfind(char) for char in ("\n", "。", "！", "？", "；", " "))
            if boundary >= 0:
                end = end - len(window) + boundary + 1
        yield text[start:end].strip()
        if end == len(text):
            break
        start = end - CHUNK_OVERLAP


def _group_units(texts: Iterable[str], unit: str) -> Iterable[tuple[str, str]]:
    group: list[str] = []
    start = end = width = 0
    for index, raw in enumerate(texts, start=1):
        text = raw.strip()
        if not text:
            continue
        if group and width + len(text) + 2 > CHUNK_CHARS:
            yield _range_label(start, end, unit), "\n\n".join(group)
            group.clear()
            width = 0
        if not group:
            start = index
        end = index
        group.append(text)
        width += len(text) + 2
    if group:
        yield _range_label(start, end, unit), "\n\n".join(group)


def _range_label(start: int, end: int, unit: str) -> str:
    return f"第 {start} {unit}" if start == end else f"第 {start} 至 {end} {unit}"


def _pdf_units(content: bytes) -> Iterable[tuple[str, str]]:
    try:
        with BytesIO(content) as stream:
            reader = PdfReader(stream)
            if reader.is_encrypted:
                raise DocumentError("PDF 已加密，请先解密并另存")
            if len(reader.pages) > MAX_PAGES:
                raise DocumentError("PDF 超过 200 页，请拆分后上传")
            total_stream_bytes = 0
            for number, page in enumerate(reader.pages, start=1):
                stream_data = page.get_contents()
                if stream_data is not None:
                    size = len(stream_data.get_data())
                    total_stream_bytes += size
                    if size > MAX_PDF_STREAM_BYTES or total_stream_bytes > MAX_PDF_CONTENT_BYTES:
                        raise DocumentError("PDF 页面内容过大，请拆分或优化 PDF 后上传")
                yield f"第 {number} 页", extract_page_text(page, stream_data)
    except DocumentError:
        raise
    except (PyPdfError, OSError, ValueError, TypeError, KeyError, IndexError, OverflowError, RecursionError) as exc:
        raise DocumentError("PDF 读取失败，请检查文件或另存后重试") from exc


def _decode_text(data: bytes) -> str:
    encodings = ("utf-16",) if data.startswith((b"\xff\xfe", b"\xfe\xff")) else ("utf-8-sig", "gb18030")
    for encoding in encodings:
        try:
            text = data.decode(encoding)
        except UnicodeDecodeError:
            continue
        if not re.search(r"[\x00-\x08\x0b\x0e-\x1f]", text):
            return text.replace("\r\n", "\n").replace("\r", "\n")
    raise DocumentError("无法读取文本编码，请另存为 UTF-8 后重试")


def _text_units(data: bytes, suffix: str) -> Iterable[tuple[str, str]]:
    text = _decode_text(data)
    if len(text) > MAX_TEXT_CHARS:
        raise DocumentError("资料的正文过长，请拆分后上传")
    if suffix == ".csv":
        yield from _group_units(text.split("\n"), "行")
        return
    pages = PAGE_BREAK.split(text)
    if len(pages) > 1:
        if len(pages) > MAX_PAGES:
            raise DocumentError("资料超过 200 页，请拆分后上传")
        for number, page in enumerate(pages, start=1):
            yield f"第 {number} 页", page
    else:
        yield from _group_units(PARAGRAPH_BREAK.split(text), "段")


def _xml_part(archive: ZipFile, name: str) -> ET.Element:
    entry = archive.getinfo(name)
    if entry.file_size > MAX_XML_BYTES:
        raise DocumentError("Office 资料的正文部件过大，请拆分后上传")
    with archive.open(entry) as stream:
        data = stream.read(MAX_XML_BYTES + 1)
    if len(data) > MAX_XML_BYTES:
        raise DocumentError("Office 资料的正文部件过大，请拆分后上传")
    # Office XML normally uses UTF-8. Remove NUL bytes for the declaration
    # check so UTF-16 cannot hide a document type or entity declaration.
    markup = data.replace(b"\x00", b"").decode("ascii", errors="ignore")
    if XML_DECLARATION.search(markup):
        raise DocumentError("Office 资料包含不支持的 XML 声明，请另存后重试")
    return ET.fromstring(data)


def _tag(element: ET.Element) -> str:
    return element.tag.rpartition("}")[2]


def _qualified_name(element: ET.Element, name: str) -> str:
    namespace, separator, _ = element.tag.rpartition("}")
    return namespace + separator + name


def _paragraph_text(paragraph: ET.Element) -> str:
    runs = []
    descendants = list(reversed(paragraph))
    while descendants:
        child = descendants.pop()
        if child.tag == paragraph.tag:
            continue
        tag = _tag(child)
        if tag == "t" and child.text:
            runs.append(child.text)
        elif tag in {"br", "cr"}:
            runs.append("\n")
        elif tag == "tab":
            runs.append("\t")
        descendants.extend(reversed(child))
    return "".join(runs)


def _select_docx_text_branches(body: ET.Element) -> None:
    # Word can store the same text box in both a DrawingML choice and a VML fallback.
    for alternatives in list(body.iter(ALTERNATE_CONTENT)):
        branch = next(
            (option for option in alternatives if any(_tag(node) == "t" and node.text for node in option.iter())),
            None,
        )
        if branch is None:
            branch = next(iter(alternatives), None)
        if branch is not None:
            alternatives[:] = [branch]


def _office_units(content: bytes, suffix: str) -> Iterable[tuple[str, str]]:
    try:
        with ZipFile(BytesIO(content)) as archive:
            entries = archive.infolist()
            if len(entries) > 5000 or sum(entry.file_size for entry in entries) > MAX_OFFICE_BYTES:
                raise DocumentError("Office 资料解压后过大，请拆分后上传")
            if suffix == ".docx":
                document = _xml_part(archive, "word/document.xml")
                body = document.find(_qualified_name(document, "body"))
                if body is None:
                    raise DocumentError("DOCX 缺少正文，请检查文件或另存后重试")
                _select_docx_text_branches(body)
                paragraphs = map(_paragraph_text, body.iter(_qualified_name(document, "p")))
                yield from _group_units(paragraphs, "段")
            else:
                yield from _slide_units(archive)
    except DocumentError:
        raise
    except (BadZipFile, ET.ParseError, KeyError, OSError, ValueError, RuntimeError, NotImplementedError) as exc:
        raise DocumentError(f"{suffix[1:].upper()} 读取失败，请检查文件或另存后重试") from exc


def _slide_units(archive: ZipFile) -> Iterable[tuple[str, str]]:
    presentation = _xml_part(archive, "ppt/presentation.xml")
    relationships = _xml_part(archive, "ppt/_rels/presentation.xml.rels")
    targets: dict[str, str] = {}
    for child in relationships:
        if child.get("TargetMode", "Internal") != "Internal" or not child.get("Type", "").endswith("/slide"):
            continue
        target = child.attrib["Target"]
        target = target.lstrip("/") if target.startswith("/") else f"ppt/{target}"
        normalized = normpath(target)
        if SLIDE_PART.fullmatch(normalized):
            targets[child.attrib["Id"]] = normalized

    slide_list = _qualified_name(presentation, "sldIdLst")
    slide_id = _qualified_name(presentation, "sldId")
    slides = presentation.findall(f"{slide_list}/{slide_id}")
    if len(slides) > MAX_PAGES:
        raise DocumentError("PPTX 超过 200 张幻灯片，请拆分后上传")
    for number, slide in enumerate(slides, start=1):
        relationship = slide.get(SLIDE_RELATIONSHIP_ID) or slide.attrib[STRICT_SLIDE_RELATIONSHIP_ID]
        root = _xml_part(archive, targets[relationship])
        paragraphs = (_paragraph_text(node) for node in root.iter() if _tag(node) == "p")
        yield f"第 {number} 张幻灯片", "\n".join(text for text in paragraphs if text.strip())


def _question_focus(question: str) -> str:
    normalized = unicodedata.normalize("NFKC", question).strip().strip("。？?！!").casefold()
    without_prefix = QUESTION_PREFIX.sub("", normalized).strip()
    return QUESTION_SUFFIX.sub("", without_prefix).strip()


def is_summary_question(question: str) -> bool:
    return SUMMARY_QUESTION.fullmatch(_question_focus(question)) is not None


def query_terms(question: str, *, question_mode: bool = True) -> tuple[str, ...]:
    """Return the ranking terms used to select private index candidates."""
    focus = _question_focus(question) if question_mode else fold_text(question).strip()
    if question_mode and SUMMARY_QUESTION.fullmatch(focus):
        return ()
    return _focus_terms(focus)


def _focus_terms(focus: str) -> tuple[str, ...]:
    return tuple(dict.fromkeys(tokens(focus)))[:96]


def retrieve(question: str, candidates: list[dict], limit: int = 5, *, question_mode: bool = True) -> list[dict]:
    """Return bounded evidence, favouring distinctive query terms in source text."""
    if limit <= 0 or not candidates:
        return []
    focus = _question_focus(question) if question_mode else fold_text(question).strip()
    if question_mode and SUMMARY_QUESTION.fullmatch(focus):
        if len(candidates) <= limit:
            return candidates[:]
        if limit == 1:
            return candidates[:1]
        return [candidates[index * (len(candidates) - 1) // (limit - 1)] for index in range(limit)]

    terms = set(_focus_terms(focus))
    if not terms:
        return []
    include_single_chars = any(len(term) == 1 and not term.isascii() for term in terms)
    matches = []
    frequencies: Counter[str] = Counter()
    for position, candidate in enumerate(candidates):
        original = candidate["text"]
        counts = Counter(term for term in tokens(original, indexing=include_single_chars) if term in terms)
        if not counts:
            continue
        frequencies.update(counts.keys())
        if len(terms) > 4 and len(counts) < 2 and all(not term.isascii() for term in counts):
            continue
        title = terms.intersection(tokens(candidate["document_name"], indexing=include_single_chars))
        matches.append((position, counts, title))

    weights = {term: 1 + log((len(candidates) + 1) / (frequencies[term] + 1)) for term in frequencies}
    ranked = []
    for position, counts, title in matches:
        original = fold_text(candidates[position]["text"])
        literal_match = len(focus) >= 3 and focus in original
        score = sum(weights[term] * (1 + 0.1 * min(count - 1, 3)) for term, count in counts.items())
        score += sum(weights[term] * 0.25 for term in title.intersection(counts))
        score += 1.5 * literal_match
        ranked.append((score, position))
    ranked.sort(key=lambda item: (-item[0], item[1]))

    result = []
    seen = set()
    for _, position in ranked:
        candidate = candidates[position]
        if candidate["text"] in seen:
            continue
        seen.add(candidate["text"])
        result.append(candidate)
        if len(result) == limit:
            break
    return result
