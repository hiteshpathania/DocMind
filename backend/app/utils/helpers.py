import re
from datetime import datetime, timezone

from app.models import Document


def format_file_size(size_bytes: int) -> str:
    if size_bytes < 1024:
        return f"{size_bytes} B"
    if size_bytes < 1024 * 1024:
        return f"{size_bytes / 1024:.0f} KB"
    return f"{size_bytes / (1024 * 1024):.1f} MB"


def detect_document_type(filename: str, mime: str | None = None) -> str:
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    mapping = {
        "pdf": "pdf",
        "jpg": "image",
        "jpeg": "image",
        "png": "image",
        "gif": "image",
        "webp": "image",
        "doc": "docx",
        "docx": "docx",
        "xls": "xlsx",
        "xlsx": "xlsx",
        "txt": "txt",
        "md": "txt",
    }
    if ext in mapping:
        return mapping[ext]
    if mime:
        if "pdf" in mime:
            return "pdf"
        if "image" in mime:
            return "image"
        if "word" in mime or "document" in mime:
            return "docx"
        if "spreadsheet" in mime or "excel" in mime:
            return "xlsx"
        if "text" in mime:
            return "txt"
    return "other"


def humanize_time_ago(dt: datetime | None) -> str:
    if dt is None:
        return "Never"
    now = datetime.now(timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    delta = now - dt
    seconds = int(delta.total_seconds())
    if seconds < 60:
        return "Just now"
    if seconds < 3600:
        return f"{seconds // 60} min ago"
    if seconds < 86400:
        return f"{seconds // 3600} hours ago"
    return f"{seconds // 86400} days ago"


def document_to_item(doc: Document) -> dict:
    modified = doc.updated_at or doc.created_at
    return {
        "id": str(doc.id),
        "name": doc.name,
        "type": doc.file_type,
        "folder": doc.folder,
        "size": format_file_size(doc.file_size),
        "modifiedAt": modified.strftime("%Y-%m-%d") if modified else "",
        "summary": doc.summary or "No summary available.",
        "tags": doc.tags or [],
        "synced": doc.synced,
    }


def extract_tags_from_text(text: str, name: str) -> list[str]:
    combined = f"{name} {text}".lower()
    words = re.findall(r"[a-z]{3,}", combined)
    stop = {
        "the", "and", "for", "with", "this", "that", "from", "have", "been",
        "were", "will", "your", "about", "into", "their", "there", "which",
    }
    freq: dict[str, int] = {}
    for w in words:
        if w not in stop:
            freq[w] = freq.get(w, 0) + 1
    sorted_tags = sorted(freq, key=freq.get, reverse=True)
    return sorted_tags[:8]


def chunk_text(text: str, chunk_size: int = 800, overlap: int = 100) -> list[str]:
    if not text.strip():
        return []
    chunks = []
    start = 0
    while start < len(text):
        end = start + chunk_size
        chunk = text[start:end].strip()
        if chunk:
            chunks.append(chunk)
        start += chunk_size - overlap
    return chunks
