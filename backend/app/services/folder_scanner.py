import os
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import Document, SyncFolder
from app.services.document_processor import process_uploaded_file
from app.services.redis_client import cache_delete_pattern
from app.services.search import index_document
from app.utils.helpers import compute_file_hash, derive_directory_path

settings = get_settings()

SUPPORTED_SCAN_EXTENSIONS = {
    ".pdf", ".jpg", ".jpeg", ".png", ".gif", ".webp",
    ".doc", ".docx", ".xls", ".xlsx", ".csv", ".tsv",
    ".json", ".txt", ".md", ".log", ".xml", ".html", ".htm",
}

IGNORED_DIRS = {
    ".git", ".hg", ".svn", "node_modules", "__pycache__",
    ".venv", "venv", ".cache", ".trash", "lost+found",
}


def validate_permissioned_path(raw_path: str) -> Path:
    """
    Validates that raw_path resolves to an existing directory inside
    ALLOWED_SCAN_ROOTS (or UPLOAD_DIR by default). Prevents arbitrary
    filesystem reads and path-traversal attacks.
    """
    candidate = Path(raw_path).expanduser().resolve()
    allowed_roots = settings.allowed_scan_root_paths

    is_allowed = False
    for root in allowed_roots:
        try:
            candidate.relative_to(root)
            is_allowed = True
            break
        except ValueError:
            continue

    if not is_allowed:
        allowed_list = ", ".join(str(r) for r in allowed_roots)
        raise PermissionError(
            f"Folder path is outside permitted scan roots. Allowed roots: {allowed_list}"
        )

    if not candidate.exists():
        raise FileNotFoundError(f"Folder does not exist: {candidate}")
    if not candidate.is_dir():
        raise NotADirectoryError(f"Path is not a directory: {candidate}")

    return candidate


def scan_sync_folder(db: Session, folder: SyncFolder) -> dict:
    """
    Recursively scans a permissioned SyncFolder on disk, extracting text and
    incrementally updating changed/new/deleted documents for that folder.
    """
    errors: list[str] = []
    added = 0
    updated = 0
    skipped = 0
    removed = 0
    failed = 0
    subfolders_visited = 0
    skipped_unsupported = 0

    try:
        root_path = validate_permissioned_path(folder.path)
    except (PermissionError, FileNotFoundError, NotADirectoryError) as exc:
        folder.status = "error"
        folder.permission_granted = not isinstance(exc, PermissionError)
        folder.error_message = str(exc)
        db.commit()
        return {
            "folder": folder,
            "added": 0,
            "updated": 0,
            "skipped": 0,
            "removed": 0,
            "failed": 1,
            "subfoldersVisited": 0,
            "errors": [str(exc)],
        }

    folder.status = "syncing"
    folder.error_message = None
    db.commit()

    existing_docs = (
        db.query(Document)
        .filter(
            Document.user_id == folder.user_id,
            Document.sync_folder_id == folder.id,
            Document.source == "folder_scan",
        )
        .all()
    )
    docs_by_rel_path: dict[str, Document] = {
        (d.relative_path or d.name): d for d in existing_docs
    }
    seen_rel_paths: set[str] = set()
    processed_count = 0

    def on_walk_error(err: OSError) -> None:
        errors.append(f"Permission/read error: {err}")

    for dirpath, dirnames, filenames in os.walk(root_path, followlinks=False, onerror=on_walk_error):
        current_dir = Path(dirpath)
        rel_dir = current_dir.relative_to(root_path)
        depth = 0 if str(rel_dir) == "." else len(rel_dir.parts)

        # Filter hidden/ignored directories and enforce recursion depth / recursive flag
        if not folder.recursive or depth >= settings.max_scan_depth:
            dirnames[:] = []
        else:
            filtered = []
            for d in sorted(dirnames):
                if d.startswith(".") or d.lower() in IGNORED_DIRS:
                    skipped_unsupported += 1
                    continue
                filtered.append(d)
                subfolders_visited += 1
            dirnames[:] = filtered

        for filename in sorted(filenames):
            if processed_count >= settings.max_scan_files:
                errors.append(f"Stopped after reaching MAX_SCAN_FILES={settings.max_scan_files}.")
                break

            if filename.startswith("."):
                skipped_unsupported += 1
                continue

            file_path = current_dir / filename
            if file_path.is_symlink() or not file_path.is_file():
                skipped_unsupported += 1
                continue

            # Extra safety: confirm resolved file stays within root_path
            try:
                resolved_file = file_path.resolve()
                resolved_file.relative_to(root_path)
            except ValueError:
                errors.append(f"Skipped symlink/path escaping root: {filename}")
                skipped_unsupported += 1
                continue

            ext = file_path.suffix.lower()
            if ext not in SUPPORTED_SCAN_EXTENSIONS:
                skipped_unsupported += 1
                continue

            rel_path = file_path.relative_to(root_path).as_posix()
            seen_rel_paths.add(rel_path)

            try:
                file_size = file_path.stat().st_size
                if file_size > settings.max_upload_bytes:
                    skipped_unsupported += 1
                    errors.append(f"Skipped oversized file ({file_size} bytes): {rel_path}")
                    continue

                file_hash = compute_file_hash(file_path)
                existing = docs_by_rel_path.get(rel_path)

                if existing and existing.content_hash == file_hash:
                    skipped += 1
                    processed_count += 1
                    continue

                folder_context = f"{folder.name}/{rel_path}"
                dir_path = derive_directory_path(folder.name, rel_path, "folder_scan", folder.path)
                processed = process_uploaded_file(file_path, filename, folder=folder_context)

                if existing:
                    existing.name = filename
                    existing.file_type = processed["file_type"]
                    existing.folder = folder.name
                    existing.directory_path = dir_path
                    existing.file_path = str(resolved_file)
                    existing.file_size = file_size
                    existing.summary = processed["summary"]
                    existing.tags = processed["tags"]
                    existing.content_text = processed["content_text"]
                    existing.content_hash = processed["content_hash"] or file_hash
                    existing.extraction_status = processed["extraction_status"]
                    existing.synced = True
                    existing.indexed = False
                    db.commit()
                    db.refresh(existing)
                    index_document(db, existing)
                    updated += 1
                else:
                    doc = Document(
                        user_id=folder.user_id,
                        sync_folder_id=folder.id,
                        name=filename,
                        file_type=processed["file_type"],
                        folder=folder.name,
                        relative_path=rel_path,
                        directory_path=dir_path,
                        source="folder_scan",
                        file_path=str(resolved_file),
                        file_size=file_size,
                        summary=processed["summary"],
                        tags=processed["tags"],
                        content_text=processed["content_text"],
                        content_hash=processed["content_hash"] or file_hash,
                        extraction_status=processed["extraction_status"],
                        synced=True,
                        indexed=False,
                    )
                    db.add(doc)
                    db.commit()
                    db.refresh(doc)
                    index_document(db, doc)
                    added += 1

                processed_count += 1
            except Exception as exc:
                db.rollback()
                failed += 1
                errors.append(f"Failed to scan {rel_path}: {exc}")

        if processed_count >= settings.max_scan_files:
            break

    # Remove stale DB records for files removed from the folder (never touch disk files)
    for rel_path, old_doc in docs_by_rel_path.items():
        if rel_path not in seen_rel_paths:
            db.delete(old_doc)
            removed += 1

    active_count = len(seen_rel_paths) - failed if failed <= len(seen_rel_paths) else 0
    folder.file_count = max(0, active_count)
    folder.subfolder_count = subfolders_visited
    folder.skipped_count = skipped_unsupported
    folder.permission_granted = True
    folder.last_synced_at = datetime.now(timezone.utc)
    folder.status = "error" if (failed > 0 and active_count == 0) else "synced"
    folder.error_message = "; ".join(errors[:5]) if errors else None
    db.commit()
    db.refresh(folder)

    cache_delete_pattern(f"docs:{folder.user_id}:*")

    return {
        "folder": folder,
        "added": added,
        "updated": updated,
        "skipped": skipped,
        "removed": removed,
        "failed": failed,
        "subfoldersVisited": subfolders_visited,
        "errors": errors,
    }
