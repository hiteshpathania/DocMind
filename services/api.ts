import { Platform } from "react-native";
import { BACKEND_API_URL } from "@/constants/config";
import { ChatMessage, DocumentItem, SyncFolder } from "@/constants/types";
import { getWebFileBlob } from "@/utils/storage";

export const getEffectiveBackendUrl = (): string => {
  if (BACKEND_API_URL && BACKEND_API_URL.trim().length > 0) {
    return BACKEND_API_URL.trim().replace(/\/+$/, "");
  }
  if (Platform.OS === "web" && typeof window !== "undefined") {
    const host = window.location?.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return "http://localhost:8000";
    }
  }
  return "";
};

export interface BackendHealth {
  status: string;
  version: string;
  database: string;
  redis: string;
}

export interface BackendSyncStatus {
  connected: boolean;
  url: string;
  indexedDocuments: number;
  lastIndexed: string;
  folders: SyncFolder[];
}

export interface BackendChatResponse {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  documents?: DocumentItem[];
  session_id?: string | null;
}

const fetchWithTimeout = async (
  url: string,
  options: RequestInit = {},
  timeoutMs = 10000
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
};

export const checkBackendHealth = async (): Promise<BackendHealth | null> => {
  const baseUrl = getEffectiveBackendUrl();
  if (!baseUrl) return null;
  try {
    const res = await fetchWithTimeout(`${baseUrl}/health`, {}, 2500);
    if (!res.ok) return null;
    const data = (await res.json()) as BackendHealth;
    return data.database === "connected" ? data : null;
  } catch {
    return null;
  }
};

export const isBackendOnline = async (): Promise<boolean> => {
  return (await checkBackendHealth()) !== null;
};

const apiJson = async <T>(path: string, options: RequestInit = {}, timeoutMs = 15000): Promise<T> => {
  const baseUrl = getEffectiveBackendUrl();
  if (!baseUrl) {
    throw new Error("Backend API URL is not configured.");
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string>),
  };
  const res = await fetchWithTimeout(`${baseUrl}${path}`, { ...options, headers }, timeoutMs);
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `Backend request failed (${res.status})`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
};

export const fetchBackendDocuments = async (params?: {
  type?: string;
  folder?: string;
  search?: string;
}): Promise<DocumentItem[]> => {
  const qs = new URLSearchParams();
  if (params?.type) qs.set("type", params.type);
  if (params?.folder) qs.set("folder", params.folder);
  if (params?.search) qs.set("search", params.search);
  const queryStr = qs.toString() ? `?${qs.toString()}` : "";
  const res = await apiJson<{ documents: DocumentItem[]; total: number }>(`/api/documents${queryStr}`);
  return res.documents || [];
};

export const searchBackendDocuments = async (
  q: string,
  folder?: string | null,
  limit = 10
): Promise<DocumentItem[]> => {
  const qs = new URLSearchParams({ q, limit: String(limit) });
  if (folder) qs.set("folder", folder);
  const res = await apiJson<{ results: DocumentItem[]; total: number }>(
    `/api/documents/search?${qs.toString()}`
  );
  return res.results || [];
};

export const uploadFileToBackend = async (params: {
  file?: File | Blob;
  uri?: string;
  name: string;
  mimeType?: string;
  folder?: string;
  relativePath?: string;
  directoryPath?: string;
  source?: "upload" | "folder_scan";
  syncFolderId?: string;
  contentHash?: string;
}): Promise<DocumentItem> => {
  const baseUrl = getEffectiveBackendUrl();
  if (!baseUrl) {
    throw new Error("Backend API URL is not configured.");
  }

  const formData = new FormData();
  if (Platform.OS === "web") {
    let blob: Blob;
    if (params.file instanceof Blob) {
      blob = params.file;
    } else if (params.uri && params.uri.startsWith("idb://")) {
      const stored = await getWebFileBlob(params.uri);
      if (!stored) throw new Error("Missing cached file blob for upload.");
      blob = stored;
    } else if (params.uri) {
      const r = await fetch(params.uri);
      blob = await r.blob();
    } else {
      throw new Error("Missing file data for upload.");
    }
    formData.append("file", blob, params.name);
  } else {
    formData.append("file", {
      uri: params.uri,
      name: params.name,
      type: params.mimeType || "application/octet-stream",
    } as any);
  }

  formData.append("folder", params.folder || "Local");
  if (params.relativePath) formData.append("relative_path", params.relativePath);
  if (params.directoryPath) formData.append("directory_path", params.directoryPath);
  formData.append("source", params.source || "upload");
  if (params.syncFolderId) formData.append("sync_folder_id", params.syncFolderId);
  if (params.contentHash) formData.append("content_hash", params.contentHash);

  const res = await fetchWithTimeout(
    `${baseUrl}/api/documents/upload`,
    {
      method: "POST",
      body: formData,
    },
    60000
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(errText || `Upload failed (${res.status})`);
  }
  const data = (await res.json()) as { message: string; document: DocumentItem };
  return data.document;
};

export const deleteBackendDocument = async (docId: string): Promise<void> => {
  await apiJson<void>(`/api/documents/${encodeURIComponent(docId)}`, { method: "DELETE" });
};

export const getBackendDocumentFileUrl = (docId: string): string => {
  const baseUrl = getEffectiveBackendUrl();
  return baseUrl ? `${baseUrl}/api/documents/${encodeURIComponent(docId)}/file` : "";
};

export const sendBackendChat = async (
  query: string,
  sessionId?: string | null,
  folder?: string | null
): Promise<ChatMessage & { sessionId?: string | null }> => {
  const payload: Record<string, unknown> = { query };
  if (sessionId) payload.session_id = sessionId;
  if (folder) payload.folder = folder;

  const data = await apiJson<BackendChatResponse>(
    "/api/chat",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    45000
  );
  return {
    id: data.id,
    role: data.role,
    content: data.content,
    timestamp: data.timestamp,
    documents: data.documents || undefined,
    sessionId: data.session_id || sessionId || null,
  };
};

export const fetchBackendSyncStatus = async (): Promise<BackendSyncStatus> => {
  return await apiJson<BackendSyncStatus>("/api/sync/status");
};

export const registerClientFolderInBackend = async (
  name: string,
  path: string,
  recursive = true
): Promise<SyncFolder> => {
  return await apiJson<SyncFolder>("/api/sync/folders/client", {
    method: "POST",
    body: JSON.stringify({ name, path, recursive }),
  });
};

export const pruneClientFolderInBackend = async (
  folderId: string,
  keepRelativePaths: string[],
  subfolderCount: number,
  skippedCount: number,
  errors: string[]
): Promise<SyncFolder> => {
  return await apiJson<SyncFolder>(`/api/sync/folders/${encodeURIComponent(folderId)}/prune`, {
    method: "POST",
    body: JSON.stringify({
      keep_relative_paths: keepRelativePaths,
      subfolder_count: subfolderCount,
      skipped_count: skippedCount,
      errors,
    }),
  });
};

export const registerServerFolderAndScan = async (
  path: string,
  name?: string
): Promise<{ folder: SyncFolder; added: number; updated: number; skipped: number; removed: number; failed: number; subfoldersVisited: number; errors: string[] }> => {
  return await apiJson("/api/sync/folders", {
    method: "POST",
    body: JSON.stringify({ path, name: name || null, recursive: true, scan_now: true }),
  }, 60000);
};

export const rescanServerFolder = async (folderId: string) => {
  return await apiJson<{ folder: SyncFolder; added: number; updated: number; skipped: number; removed: number; failed: number; subfoldersVisited: number; errors: string[] }>(
    `/api/sync/folders/${encodeURIComponent(folderId)}/scan`,
    { method: "POST" },
    60000
  );
};

export const deleteBackendSyncFolder = async (folderId: string): Promise<void> => {
  await apiJson<void>(`/api/sync/folders/${encodeURIComponent(folderId)}?delete_documents=true`, {
    method: "DELETE",
  });
};

export const resetBackendDatabase = async (): Promise<void> => {
  await apiJson<void>("/api/sync/reset", { method: "DELETE" });
};
