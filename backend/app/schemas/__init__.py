from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, EmailStr, Field


# ── Auth ──────────────────────────────────────────────────────────────────────

class UserRegister(BaseModel):
    email: EmailStr
    password: str = Field(min_length=6)
    full_name: str | None = None


class UserLogin(BaseModel):
    email: EmailStr
    password: str


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class UserResponse(BaseModel):
    id: UUID
    email: str
    full_name: str | None
    is_active: bool
    created_at: datetime

    model_config = {"from_attributes": True}


# ── Documents ───────────────────────────────────────────────────────────────

DocumentType = Literal["pdf", "image", "docx", "xlsx", "csv", "json", "txt", "other"]


class DocumentItem(BaseModel):
    """Matches frontend DocumentItem interface."""
    id: str
    name: str
    type: DocumentType
    folder: str
    directory: str | None = None
    folderId: str | None = None
    relativePath: str | None = None
    source: Literal["upload", "folder_scan"] | None = None
    size: str
    modifiedAt: str
    summary: str
    tags: list[str]
    synced: bool
    extractionStatus: Literal["extracted", "partial", "metadata_only", "error"] | None = None
    matchedSnippet: str | None = None
    matchedKeywords: list[str] | None = None


class DocumentUploadResponse(BaseModel):
    message: str
    document: DocumentItem


class DocumentListResponse(BaseModel):
    documents: list[DocumentItem]
    total: int


# ── Chat ────────────────────────────────────────────────────────────────────

class ChatRequest(BaseModel):
    query: str = Field(min_length=1, max_length=2000)
    session_id: UUID | None = None
    folder: str | None = None


class ChatMessageResponse(BaseModel):
    """Matches frontend ChatMessage interface."""
    id: str
    role: Literal["user", "assistant"]
    content: str
    timestamp: str
    documents: list[DocumentItem] | None = None


# ── Search ──────────────────────────────────────────────────────────────────

class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    limit: int = Field(default=10, ge=1, le=50)
    folder: str | None = None


class SearchResponse(BaseModel):
    query: str
    results: list[DocumentItem]
    total: int


# ── Sync ────────────────────────────────────────────────────────────────────

class SyncFolderCreate(BaseModel):
    name: str | None = Field(default=None, max_length=255)
    path: str = Field(min_length=1, max_length=1024)
    recursive: bool = True
    scan_now: bool = True


class ClientSyncFolderCreate(BaseModel):
    name: str = Field(min_length=1, max_length=255)
    path: str = Field(min_length=1, max_length=1024)
    recursive: bool = True


class ClientPruneRequest(BaseModel):
    keep_relative_paths: list[str] = Field(default_factory=list)
    subfolder_count: int = 0
    skipped_count: int = 0
    errors: list[str] = Field(default_factory=list)


class SyncFolderItem(BaseModel):
    """Matches frontend SyncFolder interface."""
    id: str
    name: str
    path: str
    fileCount: int
    subfolderCount: int = 0
    skippedCount: int = 0
    lastSynced: str
    status: Literal["synced", "syncing", "pending", "error", "revoked"]
    permissionGranted: bool = True
    recursive: bool = True
    errorMessage: str | None = None


class SyncFolderScanResponse(BaseModel):
    folder: SyncFolderItem
    added: int
    updated: int
    skipped: int
    removed: int
    failed: int
    subfoldersVisited: int
    errors: list[str] = Field(default_factory=list)


class SyncStatusResponse(BaseModel):
    """Matches frontend ServerStatus + folders."""
    connected: bool
    url: str
    indexedDocuments: int
    lastIndexed: str
    folders: list[SyncFolderItem]


class HealthResponse(BaseModel):
    status: str
    version: str
    database: str
    redis: str
