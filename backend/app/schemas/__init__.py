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

DocumentType = Literal["pdf", "image", "docx", "xlsx", "txt", "other"]


class DocumentItem(BaseModel):
    """Matches frontend DocumentItem interface exactly."""
    id: str
    name: str
    type: DocumentType
    folder: str
    size: str
    modifiedAt: str
    summary: str
    tags: list[str]
    synced: bool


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


class ChatMessageResponse(BaseModel):
    """Matches frontend ChatMessage interface exactly."""
    id: str
    role: Literal["user", "assistant"]
    content: str
    timestamp: str
    documents: list[DocumentItem] | None = None


# ── Search ──────────────────────────────────────────────────────────────────

class SearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    limit: int = Field(default=10, ge=1, le=50)


class SearchResponse(BaseModel):
    query: str
    results: list[DocumentItem]
    total: int


# ── Sync ────────────────────────────────────────────────────────────────────

class SyncFolderItem(BaseModel):
    """Matches frontend SyncFolder interface exactly."""
    id: str
    name: str
    path: str
    fileCount: int
    lastSynced: str
    status: Literal["synced", "syncing", "pending", "error"]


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
