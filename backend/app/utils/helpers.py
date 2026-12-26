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


def derive_directory_path(
    folder: str,
    relative_path: str = "",
    source: str = "upload",
    sync_folder_path: str = "",
) -> str:
    clean_folder = (folder or "").strip().strip("/\\") or "Uploads"
    rel = (relative_path or "").replace("\\", "/").strip("/")
    parent_rel = str(Path(rel).parent).replace("\\", "/") if "/" in rel else ""
    if parent_rel in ("", "."):
        parent_rel = ""

    if source == "folder_scan" and sync_folder_path and not sync_folder_path.startswith(("content://", "ios://")):
        base = sync_folder_path.rstrip("/\\")
        return f"{base}/{parent_rel}".replace("//", "/") if parent_rel else base

    return f"{clean_folder}/{parent_rel}" if parent_rel else clean_folder


def document_to_item(
    doc: Document,
    matched_snippet: str | None = None,
    matched_keywords: list[str] | None = None,
) -> dict:
    modified = doc.updated_at or doc.created_at
    rel_path = getattr(doc, "relative_path", "") or None
    source = getattr(doc, "source", "upload") or "upload"
    directory = getattr(doc, "directory_path", "") or derive_directory_path(
        doc.folder, rel_path or "", source
    )
    item = {
        "id": str(doc.id),
        "name": doc.name,
        "type": doc.file_type,
        "folder": doc.folder,
        "directory": directory,
        "folderId": str(doc.sync_folder_id) if getattr(doc, "sync_folder_id", None) else None,
        "relativePath": rel_path,
        "source": source,
        "size": format_file_size(doc.file_size),
        "modifiedAt": modified.strftime("%Y-%m-%d") if modified else "",
        "summary": doc.summary or "No summary available.",
        "tags": doc.tags or [],
        "synced": doc.synced,
        "extractionStatus": getattr(doc, "extraction_status", "extracted") or "extracted",
    }
    if matched_snippet is not None:
        item["matchedSnippet"] = matched_snippet
    if matched_keywords is not None:
        item["matchedKeywords"] = matched_keywords
    return item


_KEYWORD_STOP_WORDS = {
    "the", "and", "for", "with", "this", "that", "from", "have", "been",
    "were", "will", "would", "could", "should", "your", "about", "into",
    "their", "there", "which", "what", "when", "where", "while", "other",
    "than", "then", "them", "these", "those", "also", "more", "some",
    "such", "only", "over", "after", "before", "under", "between",
    "through", "during", "without", "because", "being", "does", "done",
    "each", "file", "document", "uploaded", "image", "pdf", "docx", "xlsx",
    "http", "https", "com", "org", "www", "metadata", "extracted", "local",
    "uploads", "page", "pages", "sheet", "none", "null", "true", "false",
}


def extract_tags_from_text(
    text: str,
    name: str = "",
    folder: str = "",
    max_tags: int = 20,
) -> list[str]:
    # Extract alphanumeric keywords (words, codes, IDs, years) with higher weight for filename/folder/acronyms
    freq: dict[str, float] = {}

    def add_tokens(src: str, weight: float) -> None:
        for token in re.findall(r"[a-zA-Z0-9][a-zA-Z0-9_-]{1,30}", src):
            lower = token.lower().strip("_-")
            if len(lower) < 3 or lower in _KEYWORD_STOP_WORDS or lower.isdigit() and len(lower) != 4:
                continue
            freq[lower] = freq.get(lower, 0.0) + weight

    add_tokens(text, 1.0)
    add_tokens(name, 2.5)
    add_tokens(folder, 1.8)

    # Also capture frequent meaningful 2-word topic bigrams from inside content
    words = [
        w.lower()
        for w in re.findall(r"[a-zA-Z][a-zA-Z0-9]{2,24}", text)
        if w.lower() not in _KEYWORD_STOP_WORDS
    ]
    bigram_freq: dict[str, int] = {}
    for i in range(len(words) - 1):
        bg = f"{words[i]} {words[i + 1]}"
        bigram_freq[bg] = bigram_freq.get(bg, 0) + 1
    for bg, count in bigram_freq.items():
        if count >= 2:
            freq[bg] = freq.get(bg, 0.0) + count * 1.6

    sorted_tags = sorted(freq, key=lambda k: freq[k], reverse=True)
    return sorted_tags[:max_tags]


def extract_chunk_keywords(
    chunk_content: str,
    name: str = "",
    directory: str = "",
    max_keywords: int = 15,
) -> list[str]:
    return extract_tags_from_text(chunk_content, name=name, folder=directory, max_tags=max_keywords)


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
