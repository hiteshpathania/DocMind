import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system";
import { Platform } from "react-native";
import {
  DocumentItem,
  ScanProgress,
  ScanResult,
  SyncFolder,
} from "@/constants/types";
import {
  deleteBackendSyncFolder,
  isBackendOnline,
  pruneClientFolderInBackend,
  registerClientFolderInBackend,
  rescanServerFolder,
  uploadFileToBackend,
} from "@/services/api";
import {
  detectDocType,
  isSupportedFile,
  parseDocument,
  parseWebFile,
} from "./parser";
import {
  deleteDocumentFullText,
  formatBytes,
  getStoredDocuments,
  getStoredSyncFolders,
  saveStoredDocuments,
  saveStoredSyncFolders,
  setDocumentFullText,
} from "./storage";

const MAX_RECURSION_DEPTH = 8;
const MAX_PARSE_FILE_BYTES = 15 * 1024 * 1024; // 15 MB guard for client-side parsing

const IGNORED_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  ".cache",
  ".trash",
  ".trashed",
  ".thumbnails",
  "lost+found",
]);

interface DiscoveredFile {
  name: string;
  relativePath: string; // e.g. "Semester 3/marksheet.pdf"
  sizeBytes: number;
  modifiedAtMs: number;
  uri?: string;
  webFile?: File;
}

// Keep Web directory handles in memory for the current session so users can re-scan without re-picking
const webDirectoryHandles = new Map<string, any>();

/** Decode human-readable folder or file name from an Android SAF content:// URI or file path. */
export const decodeEntryName = (uriOrPath: string): string => {
  try {
    const decoded = decodeURIComponent(uriOrPath);
    // SAF document URIs look like content://.../document/primary:Documents/College/file.pdf
    const colonIdx = decoded.lastIndexOf(":");
    const tailSource = colonIdx !== -1 ? decoded.slice(colonIdx + 1) : decoded;
    const parts = tailSource.split(/[\\/]/).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : "Folder";
  } catch {
    const parts = uriOrPath.split(/[\\/]/).filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1] : "Folder";
  }
};

export const getReadableFolderPath = (uriOrPath: string): string => {
  try {
    const decoded = decodeURIComponent(uriOrPath);
    const treeMatch = decoded.match(/\/tree\/([^/]+)$/);
    if (treeMatch) return treeMatch[1];
    const docMatch = decoded.match(/\/document\/(.+)$/);
    if (docMatch) return docMatch[1];
    return decoded;
  } catch {
    return uriOrPath;
  }
};

const shouldIgnoreDirectory = (name: string): boolean => {
  const lower = name.toLowerCase();
  return IGNORED_DIRS.has(lower) || lower.startsWith(".");
};

const buildContentHash = (sizeBytes: number, modifiedAtMs: number, relativePath: string): string => {
  return `${sizeBytes}:${Math.floor(modifiedAtMs)}:${relativePath}`;
};

const createSafeDocId = (folderId: string, relativePath: string): string => {
  // Deterministic lightweight hash so re-scans map cleanly to the same document id
  let hash = 5381;
  const key = `${folderId}::${relativePath}`;
  for (let i = 0; i < key.length; i++) {
    hash = ((hash << 5) + hash + key.charCodeAt(i)) >>> 0;
  }
  return `scan_${hash.toString(36)}`;
};

const toIsoDate = (ms: number): string => {
  if (!ms || Number.isNaN(ms)) return new Date().toISOString().split("T")[0];
  const date = new Date(ms);
  return Number.isNaN(date.getTime())
    ? new Date().toISOString().split("T")[0]
    : date.toISOString().split("T")[0];
};

// ── Android SAF Recursive Discovery ─────────────────────────────────────────

const walkSafDirectory = async (
  dirUri: string,
  relativePrefix: string,
  depth: number,
  discovered: DiscoveredFile[],
  stats: { subfoldersVisited: number; skipped: number; errors: string[] },
  onProgress?: (currentPath: string) => void
): Promise<void> => {
  if (depth > MAX_RECURSION_DEPTH) {
    stats.errors.push(`Max folder depth (${MAX_RECURSION_DEPTH}) reached at ${relativePrefix || "/"}`);
    return;
  }

  let entries: string[] = [];
  try {
    entries = await FileSystem.StorageAccessFramework.readDirectoryAsync(dirUri);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Permission denied or unreadable folder";
    stats.errors.push(`Cannot read "${relativePrefix || "/"}": ${msg}`);
    return;
  }

  onProgress?.(relativePrefix || "/");

  for (const childUri of entries) {
    const name = decodeEntryName(childUri);
    const childRelPath = relativePrefix ? `${relativePrefix}/${name}` : name;

    let isDir = false;
    let sizeBytes = 0;
    let modifiedAtMs = Date.now();

    try {
      const info = await FileSystem.getInfoAsync(childUri);
      if (info.exists) {
        isDir = Boolean(info.isDirectory);
        if (!isDir && "size" in info && typeof info.size === "number") {
          sizeBytes = info.size;
        }
        if ("modificationTime" in info && typeof info.modificationTime === "number") {
          // Expo returns seconds on some platforms and ms on others
          modifiedAtMs =
            info.modificationTime < 1e12 ? info.modificationTime * 1000 : info.modificationTime;
        }
      }
    } catch {
      // Some SAF providers throw on getInfoAsync for folders; probe with readDirectoryAsync
      try {
        await FileSystem.StorageAccessFramework.readDirectoryAsync(childUri);
        isDir = true;
      } catch {
        isDir = false;
      }
    }

    if (isDir) {
      if (shouldIgnoreDirectory(name)) {
        stats.skipped++;
        continue;
      }
      stats.subfoldersVisited++;
      await walkSafDirectory(childUri, childRelPath, depth + 1, discovered, stats, onProgress);
      continue;
    }

    if (name.startsWith(".") || !isSupportedFile(name)) {
      stats.skipped++;
      continue;
    }

    discovered.push({
      name,
      relativePath: childRelPath,
      sizeBytes,
      modifiedAtMs,
      uri: childUri,
    });
  }
};

// ── Web Recursive Discovery ─────────────────────────────────────────────────

const walkWebDirectoryHandle = async (
  dirHandle: any,
  relativePrefix: string,
  depth: number,
  discovered: DiscoveredFile[],
  stats: { subfoldersVisited: number; skipped: number; errors: string[] },
  onProgress?: (currentPath: string) => void
): Promise<void> => {
  if (depth > MAX_RECURSION_DEPTH) {
    stats.errors.push(`Max folder depth (${MAX_RECURSION_DEPTH}) reached at ${relativePrefix || "/"}`);
    return;
  }

  onProgress?.(relativePrefix || dirHandle.name || "/");

  try {
    for await (const entry of dirHandle.values()) {
      const name: string = entry.name || "unnamed";
      const childRelPath = relativePrefix ? `${relativePrefix}/${name}` : name;

      if (entry.kind === "directory") {
        if (shouldIgnoreDirectory(name)) {
          stats.skipped++;
          continue;
        }
        stats.subfoldersVisited++;
        await walkWebDirectoryHandle(entry, childRelPath, depth + 1, discovered, stats, onProgress);
      } else if (entry.kind === "file") {
        if (name.startsWith(".") || !isSupportedFile(name)) {
          stats.skipped++;
          continue;
        }
        try {
          const file: File = await entry.getFile();
          discovered.push({
            name: file.name,
            relativePath: childRelPath,
            sizeBytes: file.size,
            modifiedAtMs: file.lastModified || Date.now(),
            webFile: file,
          });
        } catch (fileErr) {
          stats.errors.push(
            `Could not access "${childRelPath}": ${fileErr instanceof Error ? fileErr.message : "read error"}`
          );
        }
      }
    }
  } catch (e) {
    stats.errors.push(
      `Failed reading "${relativePrefix || dirHandle.name}": ${e instanceof Error ? e.message : "permission error"}`
    );
  }
};

const pickWebFolderFallback = (): Promise<{ folderName: string; files: DiscoveredFile[]; subfoldersVisited: number; skipped: number } | null> => {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(null);
      return;
    }

    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.setAttribute("webkitdirectory", "");
    input.setAttribute("directory", "");

    let settled = false;
    const finish = (value: { folderName: string; files: DiscoveredFile[]; subfoldersVisited: number; skipped: number } | null) => {
      if (!settled) {
        settled = true;
        input.remove();
        resolve(value);
      }
    };

    input.addEventListener("change", () => {
      const fileList = Array.from(input.files || []);
      if (fileList.length === 0) {
        finish(null);
        return;
      }

      const firstRel = (fileList[0] as any).webkitRelativePath || fileList[0].name;
      const rootName = firstRel.includes("/") ? firstRel.split("/")[0] : "Selected Folder";
      const seenSubfolders = new Set<string>();
      const files: DiscoveredFile[] = [];
      let skipped = 0;

      for (const file of fileList) {
        const fullRel: string = (file as any).webkitRelativePath || file.name;
        const strippedRel = fullRel.startsWith(`${rootName}/`)
          ? fullRel.slice(rootName.length + 1)
          : fullRel;

        const parts = strippedRel.split("/");
        if (parts.length > 1) {
          const dirParts = parts.slice(0, -1);
          if (dirParts.some((d) => shouldIgnoreDirectory(d))) {
            skipped++;
            continue;
          }
          seenSubfolders.add(dirParts.join("/"));
        }

        if (file.name.startsWith(".") || !isSupportedFile(file.name)) {
          skipped++;
          continue;
        }

        files.push({
          name: file.name,
          relativePath: strippedRel,
          sizeBytes: file.size,
          modifiedAtMs: file.lastModified || Date.now(),
          webFile: file,
        });
      }

      finish({
        folderName: rootName,
        files,
        subfoldersVisited: seenSubfolders.size,
        skipped,
      });
    });

    input.addEventListener("cancel", () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
};

// ── Incremental Indexing Engine ─────────────────────────────────────────────

const indexDiscoveredFiles = async (
  folder: SyncFolder,
  discovered: DiscoveredFile[],
  subfoldersVisited: number,
  skippedOutside: number,
  discoveryErrors: string[],
  onProgress?: (progress: ScanProgress) => void
): Promise<ScanResult> => {
  let effectiveFolder: SyncFolder = folder;
  let useBackend = false;

  if (await isBackendOnline()) {
    try {
      const serverFolder = await registerClientFolderInBackend(
        folder.name,
        folder.path,
        folder.recursive !== false
      );
      effectiveFolder = {
        ...folder,
        id: serverFolder.id,
        status: "syncing",
      };
      useBackend = true;
    } catch (e) {
      console.warn("[FolderScanner] Backend folder registration failed, using local index:", e);
    }
  }

  const existingDocs = await getStoredDocuments();
  const folderDocsByPath = new Map<string, DocumentItem>();
  const otherDocs: DocumentItem[] = [];

  for (const doc of existingDocs) {
    const sameFolder =
      (doc.folderId === effectiveFolder.id || doc.folderId === folder.id) &&
      doc.source === "folder_scan" &&
      doc.relativePath;
    if (sameFolder && doc.relativePath) {
      folderDocsByPath.set(doc.relativePath, doc);
    } else {
      otherDocs.push(doc);
    }
  }

  const nextFolderDocs: DocumentItem[] = [];
  const seenPaths = new Set<string>();
  const errors = [...discoveryErrors];

  let added = 0;
  let updated = 0;
  let skipped = skippedOutside;
  let failed = 0;

  const emitProgress = (currentPath: string) => {
    onProgress?.({
      folderName: effectiveFolder.name,
      currentPath,
      filesScanned: nextFolderDocs.length + failed,
      filesAdded: added,
      filesUpdated: updated,
      filesSkipped: skipped - skippedOutside,
      filesFailed: failed,
      subfoldersVisited,
    });
  };

  for (const file of discovered) {
    seenPaths.add(file.relativePath);
    const contentHash = buildContentHash(file.sizeBytes, file.modifiedAtMs, file.relativePath);
    const existing = folderDocsByPath.get(file.relativePath);

    // Incremental skip when unchanged
    if (existing && existing.contentHash === contentHash && (!useBackend || !existing.id.startsWith("scan_"))) {
      nextFolderDocs.push({ ...existing, synced: true });
      skipped++;
      emitProgress(file.relativePath);
      continue;
    }

    emitProgress(file.relativePath);

    try {
      if (useBackend) {
        if (file.sizeBytes > 50 * 1024 * 1024) {
          throw new Error(`Exceeded 50 MB backend upload limit (${formatBytes(file.sizeBytes)}).`);
        }
        const parentRel = file.relativePath.includes("/")
          ? file.relativePath.slice(0, file.relativePath.lastIndexOf("/"))
          : "";
        const dirPath = parentRel ? `${effectiveFolder.name}/${parentRel}` : effectiveFolder.name;

        const uploaded = await uploadFileToBackend({
          file: file.webFile,
          uri: file.uri,
          name: file.name,
          folder: effectiveFolder.name,
          relativePath: file.relativePath,
          directoryPath: dirPath,
          source: "folder_scan",
          syncFolderId: effectiveFolder.id,
          contentHash,
        });

        nextFolderDocs.push({
          ...uploaded,
          localUri: file.uri || existing?.localUri,
          contentHash,
        });
        if (existing) {
          updated++;
        } else {
          added++;
        }
        continue;
      }

      const folderContext = `${effectiveFolder.name}/${file.relativePath}`;
      let parsed;

      if (file.sizeBytes > MAX_PARSE_FILE_BYTES) {
        parsed = {
          text: `Large file: ${file.name} (${formatBytes(file.sizeBytes)}). Located at ${folderContext}. Skipped full content parsing to stay fast.`,
          summary: `Large file (${formatBytes(file.sizeBytes)}) in ${effectiveFolder.name} — indexed by metadata.`,
          tags: [detectDocType(file.name), effectiveFolder.name.toLowerCase(), "large"],
          extractionStatus: "metadata_only" as const,
          extractionNote: `Exceeded ${formatBytes(MAX_PARSE_FILE_BYTES)} local parsing limit.`,
        };
      } else if (file.webFile) {
        parsed = await parseWebFile(file.webFile, folderContext);
      } else if (file.uri) {
        parsed = await parseDocument(file.uri, file.name, folderContext);
      } else {
        throw new Error("Missing file handle or URI");
      }

      const docId = existing?.id || createSafeDocId(effectiveFolder.id, file.relativePath);
      const item: DocumentItem = {
        id: docId,
        name: file.name,
        type: detectDocType(file.name),
        folder: effectiveFolder.name,
        folderId: effectiveFolder.id,
        relativePath: file.relativePath,
        source: "folder_scan",
        size: formatBytes(file.sizeBytes),
        sizeBytes: file.sizeBytes,
        modifiedAt: toIsoDate(file.modifiedAtMs),
        summary: parsed.summary,
        tags: parsed.tags,
        synced: true,
        localUri: file.uri || existing?.localUri,
        contentHash,
        extractionStatus: parsed.extractionStatus,
        extractionNote: parsed.extractionNote,
      };

      await setDocumentFullText(docId, parsed.text);
      nextFolderDocs.push(item);

      if (existing) {
        updated++;
      } else {
        added++;
      }
    } catch (e) {
      failed++;
      errors.push(
        `Failed to index "${file.relativePath}": ${e instanceof Error ? e.message : "unknown error"}`
      );
      if (existing) {
        nextFolderDocs.push(existing);
      }
    }
  }

  // Remove stale index entries for files deleted inside the permissioned folder
  let removed = 0;
  for (const [relPath, oldDoc] of folderDocsByPath.entries()) {
    if (!seenPaths.has(relPath)) {
      await deleteDocumentFullText(oldDoc.id);
      removed++;
    }
  }

  if (useBackend) {
    try {
      const prunedFolder = await pruneClientFolderInBackend(
        effectiveFolder.id,
        Array.from(seenPaths),
        subfoldersVisited,
        skippedOutside,
        errors
      );
      effectiveFolder = { ...effectiveFolder, ...prunedFolder };
    } catch (e) {
      console.warn("[FolderScanner] Backend prune failed:", e);
    }
  }

  // Save updated document list
  const mergedDocs = [...nextFolderDocs, ...otherDocs];
  await saveStoredDocuments(mergedDocs);

  // Save updated folder record
  const updatedFolder: SyncFolder = {
    ...effectiveFolder,
    fileCount: nextFolderDocs.length,
    subfolderCount: subfoldersVisited,
    skippedCount: skippedOutside,
    lastSynced: new Date().toISOString(),
    status: failed > 0 && nextFolderDocs.length === 0 ? "error" : "synced",
    permissionGranted: true,
    recursive: true,
    errorMessage: errors.length > 0 ? errors.slice(0, 3).join("; ") : undefined,
  };

  const allFolders = await getStoredSyncFolders();
  const cleanedFolders = allFolders.filter(
    (f) => f.id !== folder.id && f.id !== updatedFolder.id
  );
  await saveStoredSyncFolders([updatedFolder, ...cleanedFolders]);

  return {
    folder: updatedFolder,
    added,
    updated,
    skipped: skipped - skippedOutside,
    removed,
    failed,
    subfoldersVisited,
    errors,
  };
};

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * Prompts the user to grant permission to a folder and recursively scans all supported files inside.
 * Returns null if the user cancels the picker or denies permission.
 */
export const addAndScanPermissionedFolder = async (
  onProgress?: (progress: ScanProgress) => void
): Promise<ScanResult | null> => {
  // 1. Android: Native Storage Access Framework (SAF) persistent folder permission
  if (Platform.OS === "android") {
    const permissions =
      await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!permissions.granted || !permissions.directoryUri) {
      return null;
    }

    const dirUri = permissions.directoryUri;
    const folderName = decodeEntryName(dirUri);
    const readablePath = getReadableFolderPath(dirUri);
    const existingFolders = await getStoredSyncFolders();
    const existing = existingFolders.find((f) => f.path === dirUri);
    const folder: SyncFolder = existing || {
      id: `folder_${Date.now()}`,
      name: folderName,
      path: dirUri,
      fileCount: 0,
      subfolderCount: 0,
      skippedCount: 0,
      lastSynced: new Date().toISOString(),
      status: "syncing",
      permissionGranted: true,
      recursive: true,
      platform: "android",
    };

    const stats = { subfoldersVisited: 0, skipped: 0, errors: [] as string[] };
    const discovered: DiscoveredFile[] = [];

    onProgress?.({
      folderName: folder.name,
      currentPath: readablePath,
      filesScanned: 0,
      filesAdded: 0,
      filesUpdated: 0,
      filesSkipped: 0,
      filesFailed: 0,
      subfoldersVisited: 0,
    });

    await walkSafDirectory(dirUri, "", 0, discovered, stats, (currentPath) => {
      onProgress?.({
        folderName: folder.name,
        currentPath: `${folder.name}/${currentPath}`,
        filesScanned: 0,
        filesAdded: 0,
        filesUpdated: 0,
        filesSkipped: 0,
        filesFailed: 0,
        subfoldersVisited: stats.subfoldersVisited,
      });
    });

    return indexDiscoveredFiles(
      folder,
      discovered,
      stats.subfoldersVisited,
      stats.skipped,
      stats.errors,
      onProgress
    );
  }

  // 2. Web: File System Access API (showDirectoryPicker) with webkitdirectory fallback
  if (Platform.OS === "web") {
    const win = typeof window !== "undefined" ? (window as any) : null;

    if (win && typeof win.showDirectoryPicker === "function") {
      try {
        const dirHandle = await win.showDirectoryPicker({ mode: "read" });
        const folderName: string = dirHandle.name || "Selected Folder";
        const existingFolders = await getStoredSyncFolders();
        const existing = existingFolders.find(
          (f) => f.name === folderName && (f.platform === "web" || f.path === `/${folderName}`)
        );
        const folder: SyncFolder = existing || {
          id: `folder_${Date.now()}`,
          name: folderName,
          path: `/${folderName}`,
          fileCount: 0,
          subfolderCount: 0,
          skippedCount: 0,
          lastSynced: new Date().toISOString(),
          status: "syncing",
          permissionGranted: true,
          recursive: true,
          platform: "web",
        };

        webDirectoryHandles.set(folder.id, dirHandle);

        const stats = { subfoldersVisited: 0, skipped: 0, errors: [] as string[] };
        const discovered: DiscoveredFile[] = [];
        await walkWebDirectoryHandle(dirHandle, "", 0, discovered, stats, (currentPath) => {
          onProgress?.({
            folderName: folder.name,
            currentPath: `${folder.name}/${currentPath}`,
            filesScanned: 0,
            filesAdded: 0,
            filesUpdated: 0,
            filesSkipped: 0,
            filesFailed: 0,
            subfoldersVisited: stats.subfoldersVisited,
          });
        });

        return indexDiscoveredFiles(
          folder,
          discovered,
          stats.subfoldersVisited,
          stats.skipped,
          stats.errors,
          onProgress
        );
      } catch (e: any) {
        if (e?.name === "AbortError") return null;
        console.warn("[FolderScanner] showDirectoryPicker failed, trying fallback:", e);
      }
    }

    const fallback = await pickWebFolderFallback();
    if (!fallback) return null;

    const existingFolders = await getStoredSyncFolders();
    const existing = existingFolders.find(
      (f) =>
        f.name === fallback.folderName &&
        (f.platform === "web" || f.path === `/${fallback.folderName}`)
    );
    const folder: SyncFolder = existing || {
      id: `folder_${Date.now()}`,
      name: fallback.folderName,
      path: `/${fallback.folderName}`,
      fileCount: 0,
      subfolderCount: 0,
      skippedCount: 0,
      lastSynced: new Date().toISOString(),
      status: "syncing",
      permissionGranted: true,
      recursive: true,
      platform: "web",
    };

    return indexDiscoveredFiles(
      folder,
      fallback.files,
      fallback.subfoldersVisited,
      fallback.skipped,
      [],
      onProgress
    );
  }

  // 3. iOS / Other: Batch multi-select picker inside Files app
  const res = await DocumentPicker.getDocumentAsync({
    multiple: true,
    copyToCacheDirectory: true,
  });

  if (res.canceled || !res.assets || res.assets.length === 0) {
    return null;
  }

  const folder: SyncFolder = {
    id: `folder_${Date.now()}`,
    name: `Selected Batch (${new Date().toLocaleDateString()})`,
    path: "ios://document-picker",
    fileCount: 0,
    subfolderCount: 0,
    skippedCount: 0,
    lastSynced: new Date().toISOString(),
    status: "syncing",
    permissionGranted: true,
    recursive: false,
    platform: "ios",
  };

  const discovered: DiscoveredFile[] = [];
  let skipped = 0;

  for (const asset of res.assets) {
    if (!isSupportedFile(asset.name)) {
      skipped++;
      continue;
    }
    discovered.push({
      name: asset.name,
      relativePath: asset.name,
      sizeBytes: asset.size || 0,
      modifiedAtMs: Date.now(),
      uri: asset.uri,
    });
  }

  return indexDiscoveredFiles(folder, discovered, 0, skipped, [], onProgress);
};

/** Re-scans an already permissioned folder incrementally. */
export const rescanPermissionedFolder = async (
  folderId: string,
  onProgress?: (progress: ScanProgress) => void
): Promise<ScanResult> => {
  const folders = await getStoredSyncFolders();
  const folder = folders.find((f) => f.id === folderId);
  if (!folder) {
    throw new Error("Permissioned folder not found.");
  }

  if (folder.platform === "android" && folder.path.startsWith("content://")) {
    const stats = { subfoldersVisited: 0, skipped: 0, errors: [] as string[] };
    const discovered: DiscoveredFile[] = [];

    await walkSafDirectory(folder.path, "", 0, discovered, stats, (currentPath) => {
      onProgress?.({
        folderName: folder.name,
        currentPath: `${folder.name}/${currentPath}`,
        filesScanned: 0,
        filesAdded: 0,
        filesUpdated: 0,
        filesSkipped: 0,
        filesFailed: 0,
        subfoldersVisited: stats.subfoldersVisited,
      });
    });

    if (stats.errors.length > 0 && discovered.length === 0) {
      const failedFolder: SyncFolder = {
        ...folder,
        status: "error",
        permissionGranted: false,
        errorMessage: "Folder permission may have been revoked. Please grant access again.",
      };
      await saveStoredSyncFolders(
        folders.map((f) => (f.id === failedFolder.id ? failedFolder : f))
      );
      return {
        folder: failedFolder,
        added: 0,
        updated: 0,
        skipped: 0,
        removed: 0,
        failed: 1,
        subfoldersVisited: stats.subfoldersVisited,
        errors: stats.errors,
      };
    }

    return indexDiscoveredFiles(
      folder,
      discovered,
      stats.subfoldersVisited,
      stats.skipped,
      stats.errors,
      onProgress
    );
  }

  if (
    folder.platform === "web" ||
    (Platform.OS === "web" && folder.path.startsWith("/"))
  ) {
    const handle = webDirectoryHandles.get(folder.id);
    if (handle) {
      const stats = { subfoldersVisited: 0, skipped: 0, errors: [] as string[] };
      const discovered: DiscoveredFile[] = [];
      await walkWebDirectoryHandle(handle, "", 0, discovered, stats, (currentPath) => {
        onProgress?.({
          folderName: folder.name,
          currentPath: `${folder.name}/${currentPath}`,
          filesScanned: 0,
          filesAdded: 0,
          filesUpdated: 0,
          filesSkipped: 0,
          filesFailed: 0,
          subfoldersVisited: stats.subfoldersVisited,
        });
      });

      return indexDiscoveredFiles(
        folder,
        discovered,
        stats.subfoldersVisited,
        stats.skipped,
        stats.errors,
        onProgress
      );
    }

    // Browser session was reloaded — prompt user to re-select folder to refresh permission
    const win = typeof window !== "undefined" ? (window as any) : null;
    if (win && typeof win.showDirectoryPicker === "function") {
      const dirHandle = await win.showDirectoryPicker({ mode: "read" });
      webDirectoryHandles.set(folder.id, dirHandle);
      const stats = { subfoldersVisited: 0, skipped: 0, errors: [] as string[] };
      const discovered: DiscoveredFile[] = [];
      await walkWebDirectoryHandle(dirHandle, "", 0, discovered, stats);
      return indexDiscoveredFiles(
        folder,
        discovered,
        stats.subfoldersVisited,
        stats.skipped,
        stats.errors,
        onProgress
      );
    }

    const fallback = await pickWebFolderFallback();
    if (!fallback) {
      throw new Error("Re-scan cancelled. Browser requires re-selecting the folder after reload.");
    }
    return indexDiscoveredFiles(
      folder,
      fallback.files,
      fallback.subfoldersVisited,
      fallback.skipped,
      [],
      onProgress
    );
  }

  if (
    (folder.platform === "server" ||
      (!folder.platform &&
        !folder.path.startsWith("content://") &&
        !folder.path.startsWith("ios://") &&
        !folder.path.startsWith("/"))) &&
    (await isBackendOnline())
  ) {
    return await rescanServerFolder(folder.id);
  }

  throw new Error(
    "On iOS, please use 'Grant Folder Access & Scan' to select updated files from the Files app."
  );
};

/** Re-scans all active permissioned folders. */
export const rescanAllPermissionedFolders = async (
  onProgress?: (progress: ScanProgress) => void
): Promise<ScanResult[]> => {
  const folders = await getStoredSyncFolders();
  const results: ScanResult[] = [];
  for (const folder of folders) {
    if (folder.status === "revoked") continue;
    try {
      const res = await rescanPermissionedFolder(folder.id, onProgress);
      results.push(res);
    } catch (e) {
      results.push({
        folder: {
          ...folder,
          status: "error",
          errorMessage: e instanceof Error ? e.message : "Re-scan failed",
        },
        added: 0,
        updated: 0,
        skipped: 0,
        removed: 0,
        failed: 1,
        subfoldersVisited: folder.subfolderCount || 0,
        errors: [e instanceof Error ? e.message : "Re-scan failed"],
      });
    }
  }
  return results;
};

/** Removes a permissioned folder record and optionally deletes its indexed metadata (never deletes real user files on disk). */
export const removePermissionedFolder = async (
  folderId: string,
  deleteIndexedDocs = true
): Promise<void> => {
  webDirectoryHandles.delete(folderId);

  if (await isBackendOnline()) {
    await deleteBackendSyncFolder(folderId).catch(() => {});
  }

  const folders = await getStoredSyncFolders();
  await saveStoredSyncFolders(folders.filter((f) => f.id !== folderId));

  if (deleteIndexedDocs) {
    const docs = await getStoredDocuments();
    const keep: DocumentItem[] = [];
    for (const doc of docs) {
      if (doc.folderId === folderId && doc.source === "folder_scan") {
        await deleteDocumentFullText(doc.id);
      } else {
        keep.push(doc);
      }
    }
    await saveStoredDocuments(keep);
  }
};
