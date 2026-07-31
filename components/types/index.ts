export type DocumentType = "pdf" | "image" | "docx" | "xlsx" | "txt" | "other";

export interface DocumentItem {
  id: string;
  name: string;
  type: DocumentType;
  folder: string;
  size: string;
  modifiedAt: string;
  summary: string;
  tags: string[];
  synced: boolean;
  localUri?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  documents?: DocumentItem[];
}

export interface SyncFolder {
  id: string;
  name: string;
  path: string;
  fileCount: number;
  lastSynced: string;
  status: "synced" | "syncing" | "pending" | "error";
}

export interface ServerStatus {
  connected: boolean;
  url: string;
  indexedDocuments: number;
  lastIndexed: string;
}