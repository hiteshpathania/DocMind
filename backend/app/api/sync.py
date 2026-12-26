import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.api.deps import get_current_user
from app.database import get_db
from app.models import Document, SyncFolder, User
from app.schemas import (
    SyncFolderCreate,
    SyncFolderItem,
    SyncFolderScanResponse,
    SyncStatusResponse,
)
from app.services.folder_scanner import scan_sync_folder, validate_permissioned_path
from app.utils.helpers import humanize_time_ago

router = APIRouter(prefix="/api/sync", tags=["Sync & Permissioned Folders"])


def _folder_to_item(f: SyncFolder) -> SyncFolderItem:
    return SyncFolderItem(
        id=str(f.id),
        name=f.name,
        path=f.path,
        fileCount=f.file_count,
        subfolderCount=getattr(f, "subfolder_count", 0) or 0,
        skippedCount=getattr(f, "skipped_count", 0) or 0,
        lastSynced=humanize_time_ago(f.last_synced_at),
        status=f.status,
        permissionGranted=getattr(f, "permission_granted", True),
        recursive=getattr(f, "recursive", True),
        errorMessage=getattr(f, "error_message", None),
    )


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

    folders_db = (
        db.query(SyncFolder)
        .filter(SyncFolder.user_id == current_user.id)
        .order_by(SyncFolder.name.asc())
        .all()
    )
    folders = [_folder_to_item(f) for f in folders_db]
    base_url = str(request.base_url).rstrip("/")

    return SyncStatusResponse(
        connected=True,
        url=base_url,
        indexedDocuments=indexed_count,
        lastIndexed=last_indexed,
        folders=folders,
    )


@router.get("/folders", response_model=list[SyncFolderItem])
def list_folders(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    folders_db = (
        db.query(SyncFolder)
        .filter(SyncFolder.user_id == current_user.id)
        .order_by(SyncFolder.name.asc())
        .all()
    )
    return [_folder_to_item(f) for f in folders_db]


@router.post("/folders", response_model=SyncFolderScanResponse, status_code=status.HTTP_201_CREATED)
def register_permissioned_folder(
    payload: SyncFolderCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    try:
        resolved = validate_permissioned_path(payload.path)
    except PermissionError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc))
    except NotADirectoryError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc))

    existing = (
        db.query(SyncFolder)
        .filter(SyncFolder.user_id == current_user.id, SyncFolder.path == str(resolved))
        .first()
    )
    if existing:
        existing.name = payload.name or existing.name
        existing.recursive = payload.recursive
        existing.permission_granted = True
        folder = existing
        db.commit()
        db.refresh(folder)
    else:
        folder = SyncFolder(
            user_id=current_user.id,
            name=payload.name or resolved.name or "Folder",
            path=str(resolved),
            recursive=payload.recursive,
            permission_granted=True,
            status="pending",
        )
        db.add(folder)
        db.commit()
        db.refresh(folder)

    if payload.scan_now:
        res = scan_sync_folder(db, folder)
        return SyncFolderScanResponse(
            folder=_folder_to_item(res["folder"]),
            added=res["added"],
            updated=res["updated"],
            skipped=res["skipped"],
            removed=res["removed"],
            failed=res["failed"],
            subfoldersVisited=res["subfoldersVisited"],
            errors=res["errors"],
        )

    return SyncFolderScanResponse(
        folder=_folder_to_item(folder),
        added=0,
        updated=0,
        skipped=0,
        removed=0,
        failed=0,
        subfoldersVisited=0,
        errors=[],
    )


@router.post("/folders/{folder_id}/scan", response_model=SyncFolderScanResponse)
def scan_single_folder(
    folder_id: uuid.UUID,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    folder = (
        db.query(SyncFolder)
        .filter(SyncFolder.id == folder_id, SyncFolder.user_id == current_user.id)
        .first()
    )
    if not folder:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found")

    res = scan_sync_folder(db, folder)
    return SyncFolderScanResponse(
        folder=_folder_to_item(res["folder"]),
        added=res["added"],
        updated=res["updated"],
        skipped=res["skipped"],
        removed=res["removed"],
        failed=res["failed"],
        subfoldersVisited=res["subfoldersVisited"],
        errors=res["errors"],
    )


@router.delete("/folders/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
def revoke_folder(
    folder_id: uuid.UUID,
    delete_documents: bool = Query(default=True, description="Remove indexed DB records (never deletes disk files)"),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    folder = (
        db.query(SyncFolder)
        .filter(SyncFolder.id == folder_id, SyncFolder.user_id == current_user.id)
        .first()
    )
    if not folder:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Folder not found")

    if delete_documents:
        db.query(Document).filter(
            Document.user_id == current_user.id,
            Document.sync_folder_id == folder.id,
            Document.source == "folder_scan",
        ).delete(synchronize_session=False)

    db.delete(folder)
    db.commit()


@router.post("/trigger")
def trigger_sync(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    folders = (
        db.query(SyncFolder)
        .filter(
            SyncFolder.user_id == current_user.id,
            SyncFolder.permission_granted == True,
        )
        .all()
    )

    if not folders:
        return {
            "message": "No permissioned folders registered yet. Add one via POST /api/sync/folders.",
            "status": "idle",
            "foldersScanned": 0,
            "results": [],
        }

    results = []
    totals = {"added": 0, "updated": 0, "skipped": 0, "removed": 0, "failed": 0}
    for folder in folders:
        res = scan_sync_folder(db, folder)
        for key in totals:
            totals[key] += res[key]
        results.append(
            {
                "folderId": str(folder.id),
                "folderName": folder.name,
                "status": res["folder"].status,
                "added": res["added"],
                "updated": res["updated"],
                "skipped": res["skipped"],
                "removed": res["removed"],
                "failed": res["failed"],
                "subfoldersVisited": res["subfoldersVisited"],
                "errors": res["errors"],
            }
        )

    return {
        "message": f"Scanned {len(folders)} permissioned folder(s).",
        "status": "synced" if totals["failed"] == 0 else "partial",
        "foldersScanned": len(folders),
        "totals": totals,
        "results": results,
    }
