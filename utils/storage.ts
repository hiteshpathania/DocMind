import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system";
import { Platform } from "react-native";
import { STORAGE_KEYS } from "@/constants/config";
import { DocumentItem, ChatMessage } from "@/constants/types";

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
    if (file) {
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          console.log(`[Storage] Web base64 file conversion successful. Data URL length: ${reader.result?.toString().length}`);
          resolve(reader.result as string);
        };
        reader.onerror = (e) => reject(new Error("File conversion error: " + e));
        reader.readAsDataURL(file);
      });
    }
    console.log(`[Storage] Warning: No HTML5 File object found in asset. Returning original URI: ${uri}`);
    return uri;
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

const decodeBase64 = (str: string): string => {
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
