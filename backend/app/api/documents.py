import mimetypes
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.config import get_settings
from app.database import get_db
from app.models import Document, User
from app.schemas import DocumentItem, DocumentListResponse, DocumentUploadResponse, SearchResponse
from app.services.document_processor import process_uploaded_file
from app.services.redis_client import cache_delete_pattern
from app.services.search import index_document, search_documents_as_items
from app.utils.helpers import derive_directory_path, document_to_item, sanitize_folder_name

router = APIRouter(prefix="/api/documents", tags=["Documents"])
settings = get_settings()

ALLOWED_EXTENSIONS = {
    ".pdf", ".jpg", ".jpeg", ".png", ".gif", ".webp",
    ".doc", ".docx", ".xls", ".xlsx", ".csv", ".tsv",
    ".json", ".txt", ".md", ".log", ".xml", ".html", ".htm",
}


@router.post("/upload", response_model=DocumentUploadResponse, status_code=status.HTTP_201_CREATED)
async def upload_document(
    file: UploadFile = File(...),
    folder: str = Form(default="Uploads"),
    relative_path: str | None = Form(default=None),
    directory_path: str | None = Form(default=None),
    source: str = Form(default="upload"),
    sync_folder_id: str | None = Form(default=None),
    content_hash: str | None = Form(default=None),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not file.filename:
        raise HTTPException(status_code=400, detail="No filename provided")

    original_name = Path(file.filename).name
    ext = Path(original_name).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"File type not supported. Allowed: {', '.join(sorted(ALLOWED_EXTENSIONS))}",
        )

    parsed_folder_id: uuid.UUID | None = None
    if sync_folder_id:
        try:
            parsed_folder_id = uuid.UUID(sync_folder_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid sync_folder_id")

    clean_folder = sanitize_folder_name(folder)
    clean_rel = (relative_path or original_name).replace("\\", "/").strip("/") or original_name
    clean_source = "folder_scan" if source == "folder_scan" else "upload"
    resolved_directory = (directory_path or "").strip() or derive_directory_path(
        clean_folder, clean_rel, clean_source
    )

    existing_doc: Document | None = None
    if parsed_folder_id and clean_source == "folder_scan":
        existing_doc = (
            db.query(Document)
            .filter(
                Document.user_id == current_user.id,
                Document.sync_folder_id == parsed_folder_id,
                Document.relative_path == clean_rel,
            )
            .first()
        )
        if existing_doc and content_hash and existing_doc.content_hash == content_hash and existing_doc.indexed:
            return DocumentUploadResponse(
                message="Document unchanged; skipped re-indexing",
                document=DocumentItem(**document_to_item(existing_doc)),
            )

    # Read up to max_upload_bytes + 1 so oversized payloads are rejected without buffering arbitrarily large files
    content = await file.read(settings.max_upload_bytes + 1)
    if len(content) > settings.max_upload_bytes:
        raise HTTPException(status_code=400, detail=f"File too large. Max {settings.max_upload_size_mb}MB")

    user_dir = settings.upload_path / str(current_user.id)
    user_dir.mkdir(parents=True, exist_ok=True)

    safe_name = f"{uuid.uuid4().hex}{ext}"
    file_path = user_dir / safe_name
    file_path.write_bytes(content)

    processed = process_uploaded_file(
        file_path,
        original_name,
        file.content_type,
        folder=f"{clean_folder}/{clean_rel}",
    )
    effective_hash = content_hash or processed["content_hash"]

    if existing_doc:
        # Remove old server copy if it lived in UPLOAD_DIR
        try:
            old_path = Path(existing_doc.file_path).resolve()
            old_path.relative_to(settings.upload_path.resolve())
            if old_path.exists():
                old_path.unlink()
        except Exception:
            pass

        existing_doc.name = original_name
        existing_doc.file_type = processed["file_type"]
        existing_doc.folder = clean_folder
        existing_doc.relative_path = clean_rel
        existing_doc.directory_path = resolved_directory
        existing_doc.source = clean_source
        existing_doc.file_path = str(file_path)
        existing_doc.file_size = len(content)
        existing_doc.summary = processed["summary"]
        existing_doc.tags = processed["tags"]
        existing_doc.content_text = processed["content_text"]
        existing_doc.content_hash = effective_hash
        existing_doc.extraction_status = processed["extraction_status"]
        existing_doc.synced = True
        existing_doc.indexed = False
        document = existing_doc
        db.commit()
        db.refresh(document)
    else:
        document = Document(
            user_id=current_user.id,
            sync_folder_id=parsed_folder_id,
            name=original_name,
            file_type=processed["file_type"],
            folder=clean_folder,
            relative_path=clean_rel,
            directory_path=resolved_directory,
            source=clean_source,
            file_path=str(file_path),
            file_size=len(content),
            summary=processed["summary"],
            tags=processed["tags"],
            content_text=processed["content_text"],
            content_hash=effective_hash,
            extraction_status=processed["extraction_status"],
            synced=True,
            indexed=False,
        )
        db.add(document)
        db.commit()
        db.refresh(document)

    index_document(db, document)
    cache_delete_pattern(f"docs:{current_user.id}:*")

    return DocumentUploadResponse(
        message="Document uploaded and indexed successfully",
        document=DocumentItem(**document_to_item(document)),
    )


@router.get("", response_model=DocumentListResponse)
def list_documents(
    type: str | None = Query(default=None, description="Filter by type: pdf, image, docx, xlsx, csv, json, txt"),
    folder: str | None = Query(default=None, description="Filter by folder name"),
    search: str | None = Query(default=None, description="Search by name, path, summary, or tags"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    query = db.query(Document).filter(Document.user_id == current_user.id)

    if type:
        query = query.filter(Document.file_type == type)
    if folder:
        query = query.filter(Document.folder == folder)

    documents = query.order_by(Document.updated_at.desc()).all()
    items = [document_to_item(d) for d in documents]

    if search:
        q = search.lower()
        doc_by_id = {str(d.id): d for d in documents}
        items = [
            i for i in items
            if q in i["name"].lower()
            or q in i["summary"].lower()
            or q in (i.get("directory") or "").lower()
            or q in (i.get("relativePath") or "").lower()
            or any(q in t or t in q for t in i["tags"])
            or q in i["folder"].lower()
            or q in (doc_by_id[i["id"]].content_text or "").lower()
        ]

    return DocumentListResponse(documents=[DocumentItem(**i) for i in items], total=len(items))


@router.get("/search", response_model=SearchResponse)
def semantic_search(
    q: str = Query(..., min_length=1, description="Search query"),
    folder: str | None = Query(default=None, description="Optional folder filter"),
    limit: int = Query(default=10, ge=1, le=50),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    results = search_documents_as_items(db, current_user.id, q, limit, folder=folder)
    return SearchResponse(query=q, results=[DocumentItem(**r) for r in results], total=len(results))


@router.get("/{document_id}", response_model=DocumentItem)
def get_document(
    document_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = (
        db.query(Document)
        .filter(Document.id == document_id, Document.user_id == current_user.id)
        .first()
    )
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")
    return DocumentItem(**document_to_item(doc))


@router.delete("/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_document(
    document_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = (
        db.query(Document)
        .filter(Document.id == document_id, Document.user_id == current_user.id)
        .first()
    )
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")

    # Safety: only unlink server-managed copies inside upload_root; never touch original user disk files
    file_path = Path(doc.file_path)
    upload_root = settings.upload_path.resolve()
    try:
        resolved = file_path.resolve()
        resolved.relative_to(upload_root)
        if resolved.exists():
            resolved.unlink()
    except ValueError:
        pass

    db.delete(doc)
    db.commit()
    cache_delete_pattern(f"docs:{current_user.id}:*")


@router.get("/{document_id}/file")
def get_document_file(
    document_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = (
        db.query(Document)
        .filter(Document.id == document_id, Document.user_id == current_user.id)
        .first()
    )
    if not doc:
        raise HTTPException(status_code=404, detail="Document not found")

    file_path = Path(doc.file_path)
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="File not found on disk")

    guessed_type, _ = mimetypes.guess_type(doc.name)
    return FileResponse(
        path=file_path,
        filename=doc.name,
        media_type=guessed_type or "application/octet-stream",
        content_disposition_type="inline",
    )
