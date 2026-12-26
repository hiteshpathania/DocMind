export type DocumentType = "pdf" | "image" | "docx" | "xlsx" | "csv" | "json" | "txt" | "other";

export type ExtractionStatus = "extracted" | "partial" | "metadata_only" | "error";

export interface DocumentItem {
  id: string;
  name: string;
  type: DocumentType;
  folder: string;
  directory?: string;
  folderId?: string;
  relativePath?: string;
  source?: "upload" | "folder_scan";
  size: string;
  sizeBytes?: number;
  modifiedAt: string;
  summary: string;
  tags: string[];
  synced: boolean;
  localUri?: string;
  contentHash?: string;
  extractionStatus?: ExtractionStatus;
  extractionNote?: string;
  matchedSnippet?: string;
  matchedKeywords?: string[];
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
  subfolderCount?: number;
  skippedCount?: number;
  lastSynced: string;
  status: "synced" | "syncing" | "pending" | "error" | "revoked";
  permissionGranted: boolean;
  recursive?: boolean;
  platform?: "android" | "ios" | "web" | "server";
  errorMessage?: string;
}

export interface ScanProgress {
  folderName: string;
  currentPath: string;
  filesScanned: number;
  filesAdded: number;
  filesUpdated: number;
  filesSkipped: number;
  filesFailed: number;
  subfoldersVisited: number;
}

export interface ScanResult {
  folder: SyncFolder;
  added: number;
  updated: number;
  skipped: number;
  removed: number;
  failed: number;
  subfoldersVisited: number;
  errors: string[];
}

export interface ServerStatus {
  connected: boolean;
  url: string;
  indexedDocuments: number;
  lastIndexed: string;
}