import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Platform, Alert } from "react-native";
import { STORAGE_KEYS } from "@/constants/config";
import { DocumentItem, ChatMessage, SyncFolder } from "@/constants/types";

export const DOCUMENTS_DIR = Platform.OS === "web" ? "documents/" : `${FileSystem.documentDirectory}documents/`;

export const ensureDirectoryExists = async () => {
  if (Platform.OS === "web") return;
  const dirInfo = await FileSystem.getInfoAsync(DOCUMENTS_DIR);
  if (!dirInfo.exists) {
    await FileSystem.makeDirectoryAsync(DOCUMENTS_DIR, { intermediates: true });
  }
};

export const getStoredDocuments = async (): Promise<DocumentItem[]> => {
  try {
    const data = await AsyncStorage.getItem(STORAGE_KEYS.DOCUMENTS);
    return data ? JSON.parse(data) : [];
  } catch (e) {
    console.error("Failed to load documents", e);
    return [];
  }
};

export const saveStoredDocuments = async (docs: DocumentItem[]) => {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.DOCUMENTS, JSON.stringify(docs));
  } catch (e) {
    console.error("Failed to save documents", e);
  }
};

export const saveFileLocally = async (asset: any): Promise<string> => {
  const { uri, name, file } = asset;
  console.log(`[Storage] Saving file: ${name}, original URI: ${uri}`);
  if (Platform.OS === "web") {
    console.log(`[Storage] Web detected. Converting file to Base64 Data URL for persistent storage.`);
    try {
      let blob: Blob;
      if (file instanceof Blob) {
        blob = file;
      } else {
        console.log(`[Storage] Fetching blob data from local URI: ${uri}`);
        const response = await fetch(uri);
        blob = await response.blob();
      }
      
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const base64Url = reader.result as string;
          console.log(`[Storage] Web base64 file conversion successful. Data URL length: ${base64Url.length}`);
          resolve(base64Url);
        };
        reader.onerror = (e) => reject(new Error("File conversion error: " + e));
        reader.readAsDataURL(blob);
      });
    } catch (err) {
      console.error("[Storage] Failed to convert file to base64 Data URL:", err);
      return uri;
    }
  }
  
  await ensureDirectoryExists();
  const safeName = `${Date.now()}_${name.replace(/[^a-zA-Z0-9.]/g, "_")}`;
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
  if (Platform.OS === "web") return;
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
  
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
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
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const base64data = reader.result as string;
          resolve(base64data.split(",")[1] || "");
        };
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    } else {
      return await res.text();
    }
  }

  return await FileSystem.readAsStringAsync(uri, {
    encoding: encoding === "base64" ? FileSystem.EncodingType.Base64 : FileSystem.EncodingType.UTF8,
  });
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
    try {
      const link = document.createElement("a");
      link.href = uri;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      console.log(`[Storage] Web download triggered successfully.`);
    } catch (e) {
      console.error("[Storage] Failed to download file in browser:", e);
      window.open(uri, "_blank");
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

export const saveStoredSyncFolders = async (folders: SyncFolder[]) => {
  try {
    await AsyncStorage.setItem(STORAGE_KEYS.SYNC_FOLDERS, JSON.stringify(folders));
  } catch (e) {
    console.error("Failed to save sync folders", e);
  }
};

export const setDocumentFullText = async (docId: string, text: string): Promise<void> => {
  try {
    await AsyncStorage.setItem(`${STORAGE_KEYS.FULL_TEXT_PREFIX}${docId}`, text);
  } catch (e) {
    console.error(`Failed to save extracted text for ${docId}`, e);
  }
};

export const getDocumentFullText = async (docId: string): Promise<string> => {
  try {
    const perDoc = await AsyncStorage.getItem(`${STORAGE_KEYS.FULL_TEXT_PREFIX}${docId}`);
    if (perDoc !== null) return perDoc;

    // Fallback to legacy single JSON map for previously uploaded documents
    const legacy = await AsyncStorage.getItem(STORAGE_KEYS.FULL_TEXTS);
    if (legacy) {
      const map = JSON.parse(legacy);
      return typeof map[docId] === "string" ? map[docId] : "";
    }
    return "";
  } catch (e) {
    console.error(`Failed to load extracted text for ${docId}`, e);
    return "";
  }
};

export const deleteDocumentFullText = async (docId: string): Promise<void> => {
  try {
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
  const result: Record<string, string> = {};
  if (docs.length === 0) return result;

  try {
    const keys = docs.map((d) => `${STORAGE_KEYS.FULL_TEXT_PREFIX}${d.id}`);
    const pairs = await AsyncStorage.multiGet(keys);
    const missingIds: string[] = [];

    pairs.forEach(([, value], index) => {
      const id = docs[index].id;
      if (value !== null) {
        result[id] = value;
      } else {
        missingIds.push(id);
      }
    });

    if (missingIds.length > 0) {
      const legacyRaw = await AsyncStorage.getItem(STORAGE_KEYS.FULL_TEXTS);
      if (legacyRaw) {
        const legacyMap = JSON.parse(legacyRaw);
        for (const id of missingIds) {
          if (typeof legacyMap[id] === "string") {
            result[id] = legacyMap[id];
          }
        }
      }
    }
  } catch (e) {
    console.error("Failed to batch-load extracted texts", e);
  }
  return result;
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
