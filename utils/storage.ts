import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Platform, Alert } from "react-native";
import { STORAGE_KEYS } from "@/constants/config";
import { DocumentItem, ChatMessage, SyncFolder } from "@/constants/types";

export const DOCUMENTS_DIR =
  Platform.OS === "web" ? "documents/" : `${FileSystem.documentDirectory}documents/`;
export const TEXTS_DIR =
  Platform.OS === "web" ? "texts/" : `${FileSystem.documentDirectory}texts/`;

const IDB_DB_NAME = "docmind_web_storage";
const IDB_DB_VERSION = 1;
const IDB_STORE_FILES = "files";
const IDB_STORE_TEXTS = "texts";
const IDB_URI_PREFIX = "idb://";
const WEB_INLINE_FALLBACK_MAX_BYTES = 256 * 1024;

let webDbPromise: Promise<IDBDatabase> | null = null;
let webMigrationPromise: Promise<void> | null = null;
let webMigrationDone = false;

const isIndexedDbAvailable = (): boolean => {
  return Platform.OS === "web" && typeof indexedDB !== "undefined";
};

const isIdbUri = (uri?: string | null): boolean => {
  return typeof uri === "string" && uri.startsWith(IDB_URI_PREFIX);
};

const isQuotaExceededError = (err: unknown): boolean => {
  if (!err || typeof err !== "object") return false;
  const anyErr = err as { name?: string; code?: number; message?: string };
  return (
    anyErr.name === "QuotaExceededError" ||
    anyErr.name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    anyErr.code === 22 ||
    anyErr.code === 1014 ||
    (typeof anyErr.message === "string" && anyErr.message.toLowerCase().includes("quota"))
  );
};

const openWebDb = (): Promise<IDBDatabase> => {
  if (!isIndexedDbAvailable()) {
    return Promise.reject(new Error("IndexedDB is unavailable in this browser context."));
  }
  if (webDbPromise) return webDbPromise;

  webDbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const request = indexedDB.open(IDB_DB_NAME, IDB_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE_FILES)) {
          db.createObjectStore(IDB_STORE_FILES);
        }
        if (!db.objectStoreNames.contains(IDB_STORE_TEXTS)) {
          db.createObjectStore(IDB_STORE_TEXTS);
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          webDbPromise = null;
        };
        db.onclose = () => {
          webDbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        webDbPromise = null;
        reject(request.error || new Error("Failed to open IndexedDB."));
      };
      request.onblocked = () => {
        webDbPromise = null;
        reject(new Error("IndexedDB open was blocked."));
      };
    } catch (e) {
      webDbPromise = null;
      reject(e);
    }
  });

  return webDbPromise;
};

const idbRequest = <T>(req: IDBRequest<T>): Promise<T> => {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB request failed."));
  });
};

const idbPut = async (storeName: string, key: string, value: unknown): Promise<void> => {
  const db = await openWebDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(`Failed writing to ${storeName}.`));
    tx.onabort = () => reject(tx.error || new Error(`Transaction aborted on ${storeName}.`));
    tx.objectStore(storeName).put(value, key);
  });
};

const idbGet = async <T>(storeName: string, key: string): Promise<T | undefined> => {
  const db = await openWebDb();
  const tx = db.transaction(storeName, "readonly");
  return await idbRequest<T | undefined>(tx.objectStore(storeName).get(key));
};

const idbGetMany = async <T>(storeName: string, keys: string[]): Promise<Map<string, T>> => {
  const result = new Map<string, T>();
  if (keys.length === 0) return result;
  const db = await openWebDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readonly");
    const store = tx.objectStore(storeName);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(`Failed reading batch from ${storeName}.`));
    tx.onabort = () => reject(tx.error || new Error(`Batch read aborted on ${storeName}.`));
    for (const key of keys) {
      const req = store.get(key);
      req.onsuccess = () => {
        if (req.result !== undefined) {
          result.set(key, req.result as T);
        }
      };
    }
  });
  return result;
};

const idbDelete = async (storeName: string, key: string): Promise<void> => {
  const db = await openWebDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error(`Failed deleting from ${storeName}.`));
    tx.onabort = () => reject(tx.error || new Error(`Delete aborted on ${storeName}.`));
    tx.objectStore(storeName).delete(key);
  });
};

const idbClearAll = async (): Promise<void> => {
  if (!isIndexedDbAvailable()) return;
  const db = await openWebDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([IDB_STORE_FILES, IDB_STORE_TEXTS], "readwrite");
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Failed clearing browser storage."));
    tx.onabort = () => reject(tx.error || new Error("Clear aborted on browser storage."));
    tx.objectStore(IDB_STORE_FILES).clear();
    tx.objectStore(IDB_STORE_TEXTS).clear();
  });
};

const dataUrlToBlob = (dataUrl: string): Blob => {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) {
    throw new Error("Invalid data URI");
  }
  const header = dataUrl.slice(5, commaIdx);
  const payload = dataUrl.slice(commaIdx + 1);
  const isBase64 = /;base64/i.test(header);
  const mime = header.split(";")[0] || "application/octet-stream";

  if (isBase64) {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  }

  return new Blob([decodeURIComponent(payload)], { type: mime });
};

const blobToDataUrl = (blob: Blob): Promise<string> => {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Failed to read Blob as data URL."));
      }
    };
    reader.onerror = () => reject(reader.error || new Error("File conversion error."));
    reader.readAsDataURL(blob);
  });
};

const blobToBase64 = async (blob: Blob): Promise<string> => {
  const dataUrl = await blobToDataUrl(blob);
  const commaIdx = dataUrl.indexOf(",");
  return commaIdx !== -1 ? dataUrl.slice(commaIdx + 1) : dataUrl;
};

const blobToText = async (blob: Blob): Promise<string> => {
  if (typeof blob.text === "function") {
    return await blob.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error || new Error("Failed to read Blob as text."));
    reader.readAsText(blob);
  });
};

const assetToBlob = async (asset: { uri?: string; file?: unknown }): Promise<Blob> => {
  if (typeof Blob !== "undefined" && asset.file instanceof Blob) {
    return asset.file;
  }
  if (typeof asset.uri === "string" && asset.uri.startsWith("data:")) {
    return dataUrlToBlob(asset.uri);
  }
  if (typeof asset.uri === "string" && asset.uri.length > 0) {
    const response = await fetch(asset.uri);
    if (!response.ok) {
      throw new Error(`Failed to fetch file data: ${response.statusText}`);
    }
    return await response.blob();
  }
  throw new Error("No readable file data was returned by the file picker.");
};

/**
 * Migrates any legacy Web documents/texts stored as huge base64 Data URLs or raw
 * text entries inside window.localStorage into IndexedDB so localStorage quota is freed.
 */
const migrateLegacyWebStorageIfNeeded = async (): Promise<void> => {
  if (webMigrationDone || !isIndexedDbAvailable()) return;
  if (webMigrationPromise) return webMigrationPromise;

  webMigrationPromise = (async () => {
    try {
      const rawDocs = await AsyncStorage.getItem(STORAGE_KEYS.DOCUMENTS);
      if (rawDocs) {
        const docs = JSON.parse(rawDocs) as DocumentItem[];
        let docsChanged = false;
        for (const doc of docs) {
          if (doc.localUri && doc.localUri.startsWith("data:")) {
            try {
              const blob = dataUrlToBlob(doc.localUri);
              await idbPut(IDB_STORE_FILES, doc.id, blob);
              doc.localUri = `${IDB_URI_PREFIX}${doc.id}`;
              docsChanged = true;
            } catch (e) {
              console.warn(`[Storage] Could not migrate inline file for ${doc.id}:`, e);
            }
          }
        }
        if (docsChanged) {
          await AsyncStorage.setItem(STORAGE_KEYS.DOCUMENTS, JSON.stringify(docs));
        }
      }

      const rawMsgs = await AsyncStorage.getItem(STORAGE_KEYS.CHAT_MESSAGES);
      if (rawMsgs) {
        const msgs = JSON.parse(rawMsgs) as ChatMessage[];
        let msgsChanged = false;
        for (const msg of msgs) {
          if (!Array.isArray(msg.documents)) continue;
          for (const doc of msg.documents) {
            if (doc.localUri && doc.localUri.startsWith("data:")) {
              try {
                const existing = await idbGet<Blob>(IDB_STORE_FILES, doc.id);
                if (!existing) {
                  await idbPut(IDB_STORE_FILES, doc.id, dataUrlToBlob(doc.localUri));
                }
                doc.localUri = `${IDB_URI_PREFIX}${doc.id}`;
                msgsChanged = true;
              } catch (e) {
                console.warn(`[Storage] Could not migrate chat doc URI for ${doc.id}:`, e);
              }
            }
          }
        }
        if (msgsChanged) {
          await AsyncStorage.setItem(STORAGE_KEYS.CHAT_MESSAGES, JSON.stringify(msgs));
        }
      }

      const allKeys = await AsyncStorage.getAllKeys();
      for (const key of allKeys) {
        if (!key.startsWith(STORAGE_KEYS.FULL_TEXT_PREFIX)) continue;
        const docId = key.slice(STORAGE_KEYS.FULL_TEXT_PREFIX.length);
        try {
          const text = await AsyncStorage.getItem(key);
          if (typeof text === "string") {
            const existing = await idbGet<string>(IDB_STORE_TEXTS, docId);
            if (existing === undefined) {
              await idbPut(IDB_STORE_TEXTS, docId, text);
            }
          }
          await AsyncStorage.removeItem(key);
        } catch (e) {
          console.warn(`[Storage] Could not migrate text key ${key}:`, e);
        }
      }

      const legacyFullTexts = await AsyncStorage.getItem(STORAGE_KEYS.FULL_TEXTS);
      if (legacyFullTexts) {
        try {
          const map = JSON.parse(legacyFullTexts) as Record<string, unknown>;
          for (const [docId, value] of Object.entries(map)) {
            if (typeof value === "string") {
              const existing = await idbGet<string>(IDB_STORE_TEXTS, docId);
              if (existing === undefined) {
                await idbPut(IDB_STORE_TEXTS, docId, value);
              }
            }
          }
          await AsyncStorage.removeItem(STORAGE_KEYS.FULL_TEXTS);
        } catch (e) {
          console.warn("[Storage] Could not migrate legacy full texts map:", e);
        }
      }

      webMigrationDone = true;
    } catch (e) {
      console.warn("[Storage] Legacy Web storage migration warning:", e);
    } finally {
      webMigrationPromise = null;
    }
  })();

  return webMigrationPromise;
};

const ensureDir = async (dir: string) => {
  if (Platform.OS === "web") return;
  const dirInfo = await FileSystem.getInfoAsync(dir);
  if (!dirInfo.exists) {
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  }
};

const getNativeTextPath = (docId: string): string => {
  const safeId = docId.replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${TEXTS_DIR}${safeId}.txt`;
};

export const ensureDirectoryExists = async () => {
  await ensureDir(DOCUMENTS_DIR);
};

export const getStoredDocuments = async (): Promise<DocumentItem[]> => {
  await migrateLegacyWebStorageIfNeeded();
  try {
    const data = await AsyncStorage.getItem(STORAGE_KEYS.DOCUMENTS);
    return data ? JSON.parse(data) : [];
  } catch (e) {
    console.error("Failed to load documents", e);
    return [];
  }
};

export const saveStoredDocuments = async (docs: DocumentItem[]): Promise<void> => {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.DOCUMENTS, JSON.stringify(docs));
  } catch (e) {
    console.error("Failed to save documents", e);
    if (isQuotaExceededError(e)) {
      throw new Error("Storage quota exceeded while saving documents.");
    }
    throw e instanceof Error ? e : new Error("Failed to save documents.");
  }
};

export const saveFileLocally = async (asset: any, docId?: string): Promise<string> => {
  const name = typeof asset?.name === "string" && asset.name.trim() ? asset.name : "document";
  const uri = asset?.uri;
  console.log(`[Storage] Saving file: ${name}, original URI length: ${uri?.length || 0}`);

  if (Platform.OS === "web") {
    const blob = await assetToBlob(asset || {});
    if (isIndexedDbAvailable()) {
      const fileKey = docId || `file_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      await idbPut(IDB_STORE_FILES, fileKey, blob);
      const idbUri = `${IDB_URI_PREFIX}${fileKey}`;
      console.log(`[Storage] Saved Web file to IndexedDB (${blob.size} bytes): ${idbUri}`);
      return idbUri;
    }

    if (blob.size <= WEB_INLINE_FALLBACK_MAX_BYTES) {
      return await blobToDataUrl(blob);
    }

    throw new Error("Browser IndexedDB storage is unavailable; cannot persist large uploaded files.");
  }

  await ensureDirectoryExists();
  const safeName = `${Date.now()}_${name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
  const destUri = `${DOCUMENTS_DIR}${safeName}`;

  console.log(`[Storage] Copying from ${uri} to ${destUri}...`);
  await FileSystem.copyAsync({
    from: uri,
    to: destUri,
  });
  console.log(`[Storage] File copy successful!`);
  return destUri;
};

export const deleteLocalFile = async (uri: string) => {
  if (!uri) return;
  if (Platform.OS === "web") {
    if (isIdbUri(uri) && isIndexedDbAvailable()) {
      try {
        await idbDelete(IDB_STORE_FILES, uri.slice(IDB_URI_PREFIX.length));
      } catch (e) {
        console.error("Failed to delete Web file from IndexedDB", e);
      }
    }
    return;
  }
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists) {
      await FileSystem.deleteAsync(uri, { idempotent: true });
    }
  } catch (e) {
    console.error("Failed to delete local file", e);
  }
};

export const getStoredChatMessages = async (): Promise<ChatMessage[]> => {
  await migrateLegacyWebStorageIfNeeded();
  try {
    const data = await AsyncStorage.getItem(STORAGE_KEYS.CHAT_MESSAGES);
    return data ? JSON.parse(data) : [];
  } catch (e) {
    console.error("Failed to load chat history", e);
    return [];
  }
};

export const saveStoredChatMessages = async (msgs: ChatMessage[]) => {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.CHAT_MESSAGES, JSON.stringify(msgs));
  } catch (e) {
    console.error("Failed to save chat history", e);
  }
};

export const formatBytes = (bytes: number, decimals = 1): string => {
  if (bytes === 0) return "0 B";
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ["B", "KB", "MB", "GB"];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + " " + sizes[i];
};

export const decodeBase64 = (str: string): string => {
  if (typeof atob === "function") {
    try {
      return decodeURIComponent(escape(atob(str)));
    } catch (e) {
      return atob(str);
    }
  }

  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let output = "";
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str[i];
    const idx = chars.indexOf(char);
    if (idx >= 0) {
      buffer = (buffer << 6) | idx;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        output += String.fromCharCode((buffer >> bits) & 0xff);
      }
    }
  }
  return output;
};

export const readFileContent = async (uri: string, encoding: "utf8" | "base64"): Promise<string> => {
  console.log(`[Storage] Reading file content (URI length: ${uri?.length}), encoding: ${encoding}`);

  if (isIdbUri(uri)) {
    const key = uri.slice(IDB_URI_PREFIX.length);
    const blob = await idbGet<Blob>(IDB_STORE_FILES, key);
    if (!blob) {
      throw new Error("Stored file data was not found in browser storage.");
    }
    return encoding === "base64" ? await blobToBase64(blob) : await blobToText(blob);
  }

  if (uri && uri.startsWith("data:")) {
    console.log(`[Storage] Data URL detected. Decoding inline data...`);
    const commaIndex = uri.indexOf(",");
    if (commaIndex === -1) {
      throw new Error("Invalid data URI");
    }
    const base64Data = uri.substring(commaIndex + 1);
    if (encoding === "base64") {
      return base64Data;
    } else {
      return decodeBase64(base64Data);
    }
  }

  if (Platform.OS === "web") {
    console.log(`[Storage] Web detected with non-data URI. Fetching content via browser fetch...`);
    const res = await fetch(uri);
    if (!res.ok) {
      throw new Error(`Failed to fetch file content on web: ${res.statusText}`);
    }
    if (encoding === "base64") {
      const blob = await res.blob();
      return await blobToBase64(blob);
    } else {
      return await res.text();
    }
  }

  return await FileSystem.readAsStringAsync(uri, {
    encoding: encoding === "base64" ? FileSystem.EncodingType.Base64 : FileSystem.EncodingType.UTF8,
  });
};

export const getWebFileBlob = async (uri: string): Promise<Blob | undefined> => {
  if (!isIdbUri(uri) || !isIndexedDbAvailable()) return undefined;
  return await idbGet<Blob>(IDB_STORE_FILES, uri.slice(IDB_URI_PREFIX.length));
};

export const openLocalDocument = async (uri: string, filename: string) => {
  if (!uri) {
    if (Platform.OS === "web") {
      alert("Error: Local file path is missing.");
    } else {
      Alert.alert("Error", "Local file path is missing.");
    }
    return;
  }

  if (Platform.OS === "web") {
    console.log(`[Storage] Web open/download triggered for: ${filename}`);
    let objectUrl: string | null = null;
    try {
      let href = uri;
      if (isIdbUri(uri)) {
        const blob = await idbGet<Blob>(IDB_STORE_FILES, uri.slice(IDB_URI_PREFIX.length));
        if (!blob) {
          alert(`File data for "${filename}" is no longer available in browser storage.`);
          return;
        }
        objectUrl = URL.createObjectURL(blob);
        href = objectUrl;
      }

      const link = document.createElement("a");
      link.href = href;
      if (href.startsWith("http://") || href.startsWith("https://")) {
        link.target = "_blank";
        link.rel = "noopener noreferrer";
      } else {
        link.download = filename;
      }
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      console.log(`[Storage] Web download triggered successfully.`);
      if (objectUrl) {
        const urlToRevoke = objectUrl;
        setTimeout(() => URL.revokeObjectURL(urlToRevoke), 60_000);
      }
    } catch (e) {
      console.error("[Storage] Failed to download file in browser:", e);
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      } else {
        window.open(uri, "_blank");
      }
    }
    return;
  }

  try {
    const isAvailable = await Sharing.isAvailableAsync();
    if (!isAvailable) {
      Alert.alert("Error", "Local file viewer is not supported on this platform.");
      return;
    }
    if (uri.startsWith("content://")) {
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists) {
        Alert.alert("File Unavailable", `${filename} could not be accessed. Please re-scan its folder.`);
        return;
      }
      // Copy content:// URI to cache before sharing if needed for broader viewer compatibility
      const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
      const tempUri = `${FileSystem.cacheDirectory}${safeName}`;
      await FileSystem.copyAsync({ from: uri, to: tempUri });
      await Sharing.shareAsync(tempUri);
      return;
    }
    await Sharing.shareAsync(uri);
  } catch (e) {
    console.error("Failed to open doc natively:", e);
    Alert.alert("Error", "Failed to open document.");
  }
};

export const getStoredSyncFolders = async (): Promise<SyncFolder[]> => {
  try {
    const data = await AsyncStorage.getItem(STORAGE_KEYS.SYNC_FOLDERS);
    return data ? JSON.parse(data) : [];
  } catch (e) {
    console.error("Failed to load sync folders", e);
    return [];
  }
};

export const saveStoredSyncFolders = async (folders: SyncFolder[]): Promise<void> => {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.SYNC_FOLDERS, JSON.stringify(folders));
  } catch (e) {
    console.error("Failed to save sync folders", e);
    if (isQuotaExceededError(e)) {
      throw new Error("Storage quota exceeded while saving folder list.");
    }
    throw e instanceof Error ? e : new Error("Failed to save sync folders.");
  }
};

export const setDocumentFullText = async (docId: string, text: string): Promise<void> => {
  if (isIndexedDbAvailable()) {
    await idbPut(IDB_STORE_TEXTS, docId, text);
    await AsyncStorage.removeItem(`${STORAGE_KEYS.FULL_TEXT_PREFIX}${docId}`).catch(() => {});
    return;
  }

  if (Platform.OS !== "web") {
    await ensureDir(TEXTS_DIR);
    await FileSystem.writeAsStringAsync(getNativeTextPath(docId), text, {
      encoding: FileSystem.EncodingType.UTF8,
    });
    await AsyncStorage.removeItem(`${STORAGE_KEYS.FULL_TEXT_PREFIX}${docId}`).catch(() => {});
    return;
  }

  try {
    await AsyncStorage.setItem(`${STORAGE_KEYS.FULL_TEXT_PREFIX}${docId}`, text);
  } catch (e) {
    console.error(`Failed to save extracted text for ${docId}`, e);
    if (isQuotaExceededError(e)) {
      throw new Error("Storage quota exceeded while saving extracted document text.");
    }
    throw e instanceof Error ? e : new Error(`Failed to save extracted text for ${docId}.`);
  }
};

const getLegacyAsyncStorageText = async (docId: string): Promise<string> => {
  try {
    const perDoc = await AsyncStorage.getItem(`${STORAGE_KEYS.FULL_TEXT_PREFIX}${docId}`);
    if (perDoc !== null) return perDoc;

    const legacy = await AsyncStorage.getItem(STORAGE_KEYS.FULL_TEXTS);
    if (legacy) {
      const map = JSON.parse(legacy);
      return typeof map[docId] === "string" ? map[docId] : "";
    }
  } catch (e) {
    console.warn(`Failed reading legacy text for ${docId}`, e);
  }
  return "";
};

export const getDocumentFullText = async (docId: string): Promise<string> => {
  await migrateLegacyWebStorageIfNeeded();
  try {
    if (isIndexedDbAvailable()) {
      const idbText = await idbGet<string>(IDB_STORE_TEXTS, docId);
      if (typeof idbText === "string") return idbText;
    } else if (Platform.OS !== "web") {
      const nativePath = getNativeTextPath(docId);
      const info = await FileSystem.getInfoAsync(nativePath);
      if (info.exists) {
        return await FileSystem.readAsStringAsync(nativePath, {
          encoding: FileSystem.EncodingType.UTF8,
        });
      }
    }

    return await getLegacyAsyncStorageText(docId);
  } catch (e) {
    console.error(`Failed to load extracted text for ${docId}`, e);
    return "";
  }
};

export const deleteDocumentFullText = async (docId: string): Promise<void> => {
  try {
    if (isIndexedDbAvailable()) {
      await idbDelete(IDB_STORE_TEXTS, docId);
    } else if (Platform.OS !== "web") {
      const nativePath = getNativeTextPath(docId);
      const info = await FileSystem.getInfoAsync(nativePath);
      if (info.exists) {
        await FileSystem.deleteAsync(nativePath, { idempotent: true });
      }
    }

    await AsyncStorage.removeItem(`${STORAGE_KEYS.FULL_TEXT_PREFIX}${docId}`);
    const legacy = await AsyncStorage.getItem(STORAGE_KEYS.FULL_TEXTS);
    if (legacy) {
      const map = JSON.parse(legacy);
      if (docId in map) {
        delete map[docId];
        await AsyncStorage.setItem(STORAGE_KEYS.FULL_TEXTS, JSON.stringify(map));
      }
    }
  } catch (e) {
    console.error(`Failed to delete extracted text for ${docId}`, e);
  }
};

export const getAllFullTextsForDocs = async (docs: DocumentItem[]): Promise<Record<string, string>> => {
  await migrateLegacyWebStorageIfNeeded();
  const result: Record<string, string> = {};
  if (docs.length === 0) return result;

  try {
    const missingIds: string[] = [];

    if (isIndexedDbAvailable()) {
      const idbTexts = await idbGetMany<string>(
        IDB_STORE_TEXTS,
        docs.map((d) => d.id)
      );
      for (const doc of docs) {
        const text = idbTexts.get(doc.id);
        if (typeof text === "string") {
          result[doc.id] = text;
        } else {
          missingIds.push(doc.id);
        }
      }
    } else if (Platform.OS !== "web") {
      const dirInfo = await FileSystem.getInfoAsync(TEXTS_DIR);
      const existingFiles = dirInfo.exists
        ? new Set(await FileSystem.readDirectoryAsync(TEXTS_DIR))
        : new Set<string>();
      for (const doc of docs) {
        const safeName = `${doc.id.replace(/[^a-zA-Z0-9_-]/g, "_")}.txt`;
        if (existingFiles.has(safeName)) {
          result[doc.id] = await FileSystem.readAsStringAsync(`${TEXTS_DIR}${safeName}`, {
            encoding: FileSystem.EncodingType.UTF8,
          });
        } else {
          missingIds.push(doc.id);
        }
      }
    } else {
      missingIds.push(...docs.map((d) => d.id));
    }

    if (missingIds.length > 0) {
      try {
        const keys = missingIds.map((id) => `${STORAGE_KEYS.FULL_TEXT_PREFIX}${id}`);
        const pairs = await AsyncStorage.multiGet(keys);
        const stillMissing: string[] = [];

        pairs.forEach(([, value], index) => {
          const id = missingIds[index];
          if (value !== null) {
            result[id] = value;
          } else {
            stillMissing.push(id);
          }
        });

        if (stillMissing.length > 0) {
          const legacyRaw = await AsyncStorage.getItem(STORAGE_KEYS.FULL_TEXTS);
          if (legacyRaw) {
            const legacyMap = JSON.parse(legacyRaw);
            for (const id of stillMissing) {
              if (typeof legacyMap[id] === "string") {
                result[id] = legacyMap[id];
              }
            }
          }
        }
      } catch {
        // Fallback per-key so one oversized legacy row on Android doesn't fail all docs
        for (const id of missingIds) {
          const fallbackText = await getLegacyAsyncStorageText(id);
          if (fallbackText) {
            result[id] = fallbackText;
          }
        }
      }
    }
  } catch (e) {
    console.error("Failed to batch-load extracted texts", e);
  }
  return result;
};

export const clearAllLocalData = async (): Promise<void> => {
  if (Platform.OS !== "web") {
    const docsInfo = await FileSystem.getInfoAsync(DOCUMENTS_DIR);
    if (docsInfo.exists) {
      await FileSystem.deleteAsync(DOCUMENTS_DIR, { idempotent: true });
    }
    const textsInfo = await FileSystem.getInfoAsync(TEXTS_DIR);
    if (textsInfo.exists) {
      await FileSystem.deleteAsync(TEXTS_DIR, { idempotent: true });
    }
  } else {
    await idbClearAll();
  }
  webMigrationDone = false;
  webMigrationPromise = null;
  await AsyncStorage.clear();
};

export const formatRelativeTime = (isoString: string | undefined): string => {
  if (!isoString) return "Never";
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return isoString;

  const diffSeconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSeconds < 60) return "Just now";
  if (diffSeconds < 3600) return `${Math.floor(diffSeconds / 60)} min ago`;
  if (diffSeconds < 86400) return `${Math.floor(diffSeconds / 3600)} hr ago`;
  return `${Math.floor(diffSeconds / 86400)} days ago`;
};
