import re
from pathlib import Path

from pypdf import PdfReader

from app.utils.helpers import detect_document_type, extract_tags_from_text


def extract_text_from_pdf(file_path: Path) -> str:
    try:
        reader = PdfReader(str(file_path))
        pages = []
        for page in reader.pages:
            text = page.extract_text()
            if text:
                pages.append(text)
        return "\n".join(pages)
    except Exception:
        return ""


def extract_text_from_docx(file_path: Path) -> str:
    try:
        from docx import Document as DocxDocument

        doc = DocxDocument(str(file_path))
        return "\n".join(p.text for p in doc.paragraphs if p.text.strip())
    except Exception:
        return ""


def extract_text_from_txt(file_path: Path) -> str:
    try:
        return file_path.read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return ""


def extract_text_from_image(file_path: Path) -> str:
    try:
        from PIL import Image

        img = Image.open(file_path)
        return f"Image file: {file_path.name}. Dimensions: {img.size[0]}x{img.size[1]}."
    except Exception:
        return f"Image file: {file_path.name}"


def extract_document_text(file_path: Path, file_type: str) -> str:
    extractors = {
        "pdf": extract_text_from_pdf,
        "docx": extract_text_from_docx,
        "txt": extract_text_from_txt,
        "image": extract_text_from_image,
    }
    extractor = extractors.get(file_type, extract_text_from_txt)
    return extractor(file_path)


def generate_summary(text: str, name: str, max_len: int = 300) -> str:
    if not text.strip():
        return f"Uploaded file: {name}"
    sentences = re.split(r"(?<=[.!?])\s+", text.strip())
    summary = " ".join(sentences[:3])
    if len(summary) > max_len:
        summary = summary[: max_len - 3] + "..."
    return summary


def process_uploaded_file(file_path: Path, filename: str, mime: str | None = None) -> dict:
    file_type = detect_document_type(filename, mime)
    content_text = extract_document_text(file_path, file_type)
    summary = generate_summary(content_text, filename)
    tags = extract_tags_from_text(content_text, filename)
    return {
        "file_type": file_type,
        "content_text": content_text,
        "summary": summary,
        "tags": tags,
    }
