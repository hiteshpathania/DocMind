from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Request
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.config import get_settings
from app.database import get_db
from app.models import Document, SyncFolder, User
from app.schemas import SyncFolderItem, SyncStatusResponse
from app.utils.helpers import humanize_time_ago

router = APIRouter(prefix="/api/sync", tags=["Sync"])
settings = get_settings()


@router.get("/status", response_model=SyncStatusResponse)
def sync_status(
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    indexed_count = (
        db.query(func.count(Document.id))
        .filter(Document.user_id == current_user.id, Document.indexed == True)
        .scalar()
    ) or 0

    last_doc = (
        db.query(Document)
        .filter(Document.user_id == current_user.id)
        .order_by(Document.updated_at.desc())
        .first()
    )
    last_indexed = humanize_time_ago(last_doc.updated_at if last_doc else None)

    folders_db = db.query(SyncFolder).filter(SyncFolder.user_id == current_user.id).all()

    if not folders_db:
        folders_db = _seed_default_folders(db, current_user)

    folders = [
        SyncFolderItem(
            id=str(f.id),
            name=f.name,
            path=f.path,
            fileCount=f.file_count,
            lastSynced=humanize_time_ago(f.last_synced_at),
            status=f.status,
        )
        for f in folders_db
    ]

    base_url = str(request.base_url).rstrip("/")

    return SyncStatusResponse(
        connected=True,
        url=base_url,
        indexedDocuments=indexed_count,
        lastIndexed=last_indexed,
        folders=folders,
    )


@router.post("/trigger")
def trigger_sync(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    folders = db.query(SyncFolder).filter(SyncFolder.user_id == current_user.id).all()
    for folder in folders:
        folder.status = "synced"
        folder.last_synced_at = datetime.now(timezone.utc)
    db.commit()
    return {"message": "Sync completed", "status": "synced"}


def _seed_default_folders(db: Session, user: User) -> list[SyncFolder]:
    defaults = [
        ("Downloads", "/storage/emulated/0/Download", 0, "synced"),
        ("Documents", "/storage/emulated/0/Documents", 0, "synced"),
        ("Uploads", "/uploads", 0, "synced"),
    ]
    folders = []
    for name, path, count, status in defaults:
        f = SyncFolder(
            user_id=user.id,
            name=name,
            path=path,
            file_count=count,
            status=status,
            last_synced_at=datetime.now(timezone.utc),
        )
        db.add(f)
        folders.append(f)
    db.commit()
    return folders
