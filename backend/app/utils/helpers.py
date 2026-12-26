import hashlib
import re
from datetime import datetime, timezone
from pathlib import Path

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
        "csv": "csv",
        "tsv": "csv",
        "json": "json",
        "txt": "txt",
        "md": "txt",
        "log": "txt",
        "xml": "txt",
        "html": "txt",
        "htm": "txt",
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
        if "csv" in mime:
            return "csv"
        if "json" in mime:
            return "json"
        if "text" in mime:
            return "txt"
    return "other"


def sanitize_folder_name(folder: str) -> str:
    cleaned = (folder or "").strip().replace("..", "")
    cleaned = re.sub(r"[\\/:*?\"<>|]+", "_", cleaned)
    cleaned = re.sub(r"_+", "_", cleaned).strip(" ._")
    return cleaned[:200] or "Uploads"


def compute_file_hash(file_path: Path) -> str:
    hasher = hashlib.sha256()
    with file_path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            hasher.update(chunk)
    return hasher.hexdigest()


def humanize_time_ago(dt: datetime | None) -> str:
    if dt is None:
        return "Never"
    now = datetime.now(timezone.utc)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    delta = now - dt
    seconds = max(0, int(delta.total_seconds()))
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
        "folderId": str(doc.sync_folder_id) if getattr(doc, "sync_folder_id", None) else None,
        "relativePath": getattr(doc, "relative_path", "") or None,
        "source": getattr(doc, "source", "upload") or "upload",
        "size": format_file_size(doc.file_size),
        "modifiedAt": modified.strftime("%Y-%m-%d") if modified else "",
        "summary": doc.summary or "No summary available.",
        "tags": doc.tags or [],
        "synced": doc.synced,
        "extractionStatus": getattr(doc, "extraction_status", "extracted") or "extracted",
    }


def extract_tags_from_text(text: str, name: str, folder: str = "") -> list[str]:
    combined = f"{folder} {name} {text}".lower()
    words = re.findall(r"[a-z]{3,}", combined)
    stop = {
        "the", "and", "for", "with", "this", "that", "from", "have", "been",
        "were", "will", "would", "could", "should", "your", "about", "into",
        "their", "there", "which", "what", "when", "where", "while", "other",
        "than", "then", "them", "these", "those", "also", "more", "some",
        "such", "only", "over", "after", "before", "under", "between",
        "through", "during", "without", "because", "being", "does", "done",
        "file", "document", "uploaded", "image", "pdf", "docx", "xlsx",
        "http", "https", "com", "org",
    }
    freq: dict[str, int] = {}
    for w in words:
        if w not in stop:
            freq[w] = freq.get(w, 0) + 1
    sorted_tags = sorted(freq, key=lambda k: freq[k], reverse=True)
    return sorted_tags[:10]


def chunk_text(text: str, chunk_size: int = 800, overlap: int = 100) -> list[str]:
    if not text.strip():
        return []
    chunks = []
    start = 0
    step = max(1, chunk_size - overlap)
    while start < len(text):
        end = start + chunk_size
        chunk = text[start:end].strip()
        if chunk:
            chunks.append(chunk)
        start += step
    return chunks
