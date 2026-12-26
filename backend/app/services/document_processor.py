import base64
import csv
import html
import io
import json
import re
import zipfile
import xml.etree.ElementTree as ET
from pathlib import Path

import httpx
from pypdf import PdfReader

from app.config import get_settings
from app.utils.helpers import (
    compute_file_hash,
    detect_document_type,
    extract_tags_from_text,
)

settings = get_settings()

_OCR_PROMPT = (
    "Extract ALL readable text verbatim from this document image (headings, paragraphs, tables, "
    "labels, numbers, IDs, dates, amounts, names, and addresses). Preserve logical reading order. "
    "If there are visual diagrams/logos/stamps or minimal text, also include a concise 1-line "
    "description of the document type and key subjects. Return plain text only."
)


def _prepare_image_jpeg_bytes(raw_bytes: bytes, max_dim: int = 1600) -> bytes | None:
    try:
        from PIL import Image, ImageOps

        with Image.open(io.BytesIO(raw_bytes)) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode not in ("RGB", "L"):
                img = img.convert("RGB")
            elif img.mode == "L":
                img = img.convert("RGB")
            w, h = img.size
            if max(w, h) > max_dim:
                scale = max_dim / float(max(w, h))
                img = img.resize((max(1, int(w * scale)), max(1, int(h * scale))))
            out = io.BytesIO()
            img.save(out, format="JPEG", quality=85)
            return out.getvalue()
    except Exception:
        return None


def _ocr_image_bytes(raw_bytes: bytes, label: str = "image") -> str | None:
    """Runs Vision OCR via Groq or OpenAI when API keys are available."""
    prepared = _prepare_image_jpeg_bytes(raw_bytes) or raw_bytes
    b64 = base64.b64encode(prepared).decode("ascii")
    data_url = f"data:image/jpeg;base64,{b64}"

    groq_key = settings.effective_groq_api_key
    if groq_key:
        try:
            resp = httpx.post(
                "https://api.groq.com/openai/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {groq_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": settings.groq_vision_model,
                    "messages": [
                        {
                            "role": "user",
                            "content": [
                                {"type": "text", "text": f"{_OCR_PROMPT}\nFilename: {label}"},
                                {"type": "image_url", "image_url": {"url": data_url}},
                            ],
                        }
                    ],
                    "temperature": 0,
                    "max_tokens": 1800,
                },
                timeout=45.0,
            )
            if resp.status_code == 200:
                text = (resp.json().get("choices", [{}])[0].get("message", {}).get("content") or "").strip()
                if text:
                    return text
        except Exception:
            pass

    if settings.openai_api_key:
        try:
            from openai import OpenAI

            client = OpenAI(api_key=settings.openai_api_key)
            resp = client.chat.completions.create(
                model="gpt-4o-mini",
                messages=[
                    {
                        "role": "user",
                        "content": [
                            {"type": "text", "text": f"{_OCR_PROMPT}\nFilename: {label}"},
                            {"type": "image_url", "image_url": {"url": data_url}},
                        ],
                    }
                ],
                temperature=0,
                max_tokens=1800,
            )
            text = (resp.choices[0].message.content or "").strip()
            if text:
                return text
        except Exception:
            pass

    return None


def extract_text_from_pdf(file_path: Path) -> tuple[str, str]:
    try:
        reader = PdfReader(str(file_path))
        pages: list[str] = []
        for page in reader.pages:
            text = page.extract_text()
            if text and text.strip():
                pages.append(text.strip())
        if pages:
            return "\n".join(pages), "extracted"

        # Scanned/image-only PDF fallback: extract embedded images from first few pages and OCR them
        if settings.effective_groq_api_key or settings.openai_api_key:
            ocr_pages: list[str] = []
            for page_idx, page in enumerate(reader.pages[:4], start=1):
                try:
                    images = list(getattr(page, "images", []) or [])
                except Exception:
                    images = []
                for img_file in images[:2]:
                    img_bytes = getattr(img_file, "data", None)
                    if not img_bytes:
                        continue
                    ocr_text = _ocr_image_bytes(img_bytes, f"{file_path.name} (page {page_idx})")
                    if ocr_text:
                        ocr_pages.append(f"[Page {page_idx}]\n{ocr_text}")
            if ocr_pages:
                return "\n\n".join(ocr_pages), "extracted"

        return (
            f"PDF document: {file_path.name}. No extractable text (possibly scanned/image-only).",
            "metadata_only",
        )
    except Exception:
        return f"PDF document: {file_path.name}. Failed to extract text.", "error"


def extract_text_from_docx(file_path: Path) -> tuple[str, str]:
    try:
        from docx import Document as DocxDocument

        doc = DocxDocument(str(file_path))
        parts: list[str] = []

        for section in doc.sections:
            for header_footer in (section.header, section.footer):
                for p in header_footer.paragraphs:
                    if p.text.strip():
                        parts.append(p.text.strip())

        for p in doc.paragraphs:
            if p.text.strip():
                parts.append(p.text.strip())

        # Extract table contents as well (bills, marksheets, receipts often use tables)
        for table in doc.tables:
            for row in table.rows:
                cells = [c.text.strip().replace("\n", " ") for c in row.cells if c.text.strip()]
                if cells:
                    parts.append(" | ".join(cells))

        if parts:
            return "\n".join(parts), "extracted"
        return f"DOCX document: {file_path.name}. No readable text found.", "metadata_only"
    except Exception:
        return f"DOCX document: {file_path.name}. Failed to parse DOCX file.", "error"


def extract_text_from_xlsx(file_path: Path, max_rows_per_sheet: int = 500) -> tuple[str, str]:
    """Extract spreadsheet text using stdlib zipfile + ElementTree (no extra dependency)."""
    try:
        with zipfile.ZipFile(file_path, "r") as zf:
            shared_strings: list[str] = []
            if "xl/sharedStrings.xml" in zf.namelist():
                root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
                for si in root:
                    texts = [el.text or "" for el in si.iter() if el.tag.endswith("}t") or el.tag == "t"]
                    shared_strings.append("".join(texts))

            sheet_names = sorted(
                n for n in zf.namelist() if re.match(r"^xl/worksheets/sheet\d+\.xml$", n)
            )
            lines: list[str] = []
            truncated = False

            for sheet_name in sheet_names:
                label = Path(sheet_name).stem
                lines.append(f"[{label}]")
                root = ET.fromstring(zf.read(sheet_name))
                rows = [el for el in root.iter() if el.tag.endswith("}row") or el.tag == "row"]
                if len(rows) > max_rows_per_sheet:
                    truncated = True
                for row in rows[:max_rows_per_sheet]:
                    row_vals: list[str] = []
                    for cell in row:
                        if not (cell.tag.endswith("}c") or cell.tag == "c"):
                            continue
                        cell_type = cell.attrib.get("t", "")
                        val = ""
                        for child in cell:
                            if child.tag.endswith("}v") or child.tag == "v":
                                raw = child.text or ""
                                if cell_type == "s" and raw.isdigit():
                                    idx = int(raw)
                                    val = shared_strings[idx] if idx < len(shared_strings) else raw
                                else:
                                    val = raw
                                break
                            if child.tag.endswith("}is") or child.tag == "is":
                                val = "".join(
                                    el.text or ""
                                    for el in child.iter()
                                    if el.tag.endswith("}t") or el.tag == "t"
                                )
                                break
                        if val.strip():
                            row_vals.append(val.strip())
                    if row_vals:
                        lines.append(" | ".join(row_vals))

            if len(lines) > len(sheet_names):
                return "\n".join(lines), ("partial" if truncated else "extracted")
            return f"Spreadsheet file: {file_path.name}. No cell text found.", "metadata_only"
    except Exception:
        return f"Spreadsheet file: {file_path.name}. Failed to parse XLSX file.", "error"


def extract_text_from_csv(file_path: Path, max_rows: int = 1000) -> tuple[str, str]:
    try:
        delimiter = "\t" if file_path.suffix.lower() == ".tsv" else ","
        lines: list[str] = []
        truncated = False
        with file_path.open("r", encoding="utf-8", errors="ignore", newline="") as f:
            reader = csv.reader(f, delimiter=delimiter)
            for idx, row in enumerate(reader):
                if idx >= max_rows:
                    truncated = True
                    break
                cleaned = [c.strip() for c in row if c.strip()]
                if cleaned:
                    lines.append(" | ".join(cleaned))
        if lines:
            return "\n".join(lines), ("partial" if truncated else "extracted")
        return f"CSV file: {file_path.name}. Empty file.", "metadata_only"
    except Exception:
        return f"CSV file: {file_path.name}. Failed to parse CSV file.", "error"


def extract_text_from_json(file_path: Path) -> tuple[str, str]:
    try:
        raw = file_path.read_text(encoding="utf-8", errors="ignore")
        parsed = json.loads(raw)
        formatted = json.dumps(parsed, indent=2, ensure_ascii=False)
        return formatted, "extracted"
    except Exception:
        return extract_text_from_txt(file_path)


def extract_text_from_txt(file_path: Path) -> tuple[str, str]:
    try:
        raw = file_path.read_text(encoding="utf-8", errors="ignore")
        ext = file_path.suffix.lower()
        if ext in {".html", ".htm", ".xml"}:
            cleaned = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
            cleaned = re.sub(r"<[^>]+>", " ", cleaned)
            cleaned = html.unescape(cleaned)
            cleaned = re.sub(r"\s+", " ", cleaned).strip()
            if cleaned:
                return cleaned, "extracted"
        if raw.strip():
            return raw, "extracted"
        return f"Empty text file: {file_path.name}.", "metadata_only"
    except Exception:
        return f"Text file: {file_path.name}. Failed to read file.", "error"


def extract_text_from_image(file_path: Path) -> tuple[str, str]:
    try:
        raw_bytes = file_path.read_bytes()
        ocr_text = _ocr_image_bytes(raw_bytes, file_path.name)
        if ocr_text:
            return ocr_text, "extracted"

        from PIL import Image

        with Image.open(file_path) as img:
            return (
                f"Image file: {file_path.name}. Dimensions: {img.size[0]}x{img.size[1]}. "
                f"OCR could not extract text (configure GROQ_API_KEY or OPENAI_API_KEY).",
                "metadata_only",
            )
    except Exception:
        return f"Image file: {file_path.name}. OCR text extraction is not configured.", "metadata_only"


def extract_document_text(file_path: Path, file_type: str) -> tuple[str, str]:
    extractors = {
        "pdf": extract_text_from_pdf,
        "docx": extract_text_from_docx,
        "xlsx": extract_text_from_xlsx,
        "csv": extract_text_from_csv,
        "json": extract_text_from_json,
        "txt": extract_text_from_txt,
        "image": extract_text_from_image,
    }
    extractor = extractors.get(file_type)
    if extractor:
        return extractor(file_path)
    return f"Unsupported format: {file_path.name}. Indexed by metadata only.", "metadata_only"


def generate_summary(text: str, name: str, max_len: int = 300) -> str:
    cleaned = re.sub(r"\s+", " ", text or "").strip()
    if not cleaned:
        return f"Uploaded file: {name}"
    sentences = re.split(r"(?<=[.!?])\s+", cleaned)
    summary = " ".join(sentences[:3])
    if len(summary) > max_len:
        summary = summary[: max_len - 3] + "..."
    return summary


def process_uploaded_file(
    file_path: Path,
    filename: str,
    mime: str | None = None,
    folder: str = "",
) -> dict:
    file_type = detect_document_type(filename, mime)
    content_text, extraction_status = extract_document_text(file_path, file_type)
    summary = generate_summary(content_text, filename)
    tags = extract_tags_from_text(content_text, filename, folder, max_tags=20)
    try:
        content_hash = compute_file_hash(file_path)
    except Exception:
        content_hash = ""
    return {
        "file_type": file_type,
        "content_text": content_text,
        "summary": summary,
        "tags": tags,
        "extraction_status": extraction_status,
        "content_hash": content_hash,
    }
