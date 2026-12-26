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
from app.utils.helpers import document_to_item, sanitize_folder_name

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

    # Read up to max_upload_bytes + 1 so oversized payloads are rejected without buffering arbitrarily large files
    content = await file.read(settings.max_upload_bytes + 1)
    if len(content) > settings.max_upload_bytes:
        raise HTTPException(status_code=400, detail=f"File too large. Max {settings.max_upload_size_mb}MB")

    clean_folder = sanitize_folder_name(folder)
    user_dir = settings.upload_path / str(current_user.id)
    user_dir.mkdir(parents=True, exist_ok=True)

    safe_name = f"{uuid.uuid4().hex}{ext}"
    file_path = user_dir / safe_name
    file_path.write_bytes(content)

    processed = process_uploaded_file(file_path, original_name, file.content_type, folder=clean_folder)

    document = Document(
        user_id=current_user.id,
        name=original_name,
        file_type=processed["file_type"],
        folder=clean_folder,
        relative_path=original_name,
        source="upload",
        file_path=str(file_path),
        file_size=len(content),
        summary=processed["summary"],
        tags=processed["tags"],
        content_text=processed["content_text"],
        content_hash=processed["content_hash"],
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
        items = [
            i for i in items
            if q in i["name"].lower()
            or q in i["summary"].lower()
            or q in (i.get("relativePath") or "").lower()
            or any(q in t or t in q for t in i["tags"])
            or q in i["folder"].lower()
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

    # Safety: only unlink server-managed upload copies; never delete user's original files inside scanned folders
    if getattr(doc, "source", "upload") != "folder_scan":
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
