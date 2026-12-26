import { Platform } from "react-native";

console.log("[Config] Initializing config.ts...");
console.log("[Config] Platform OS:", Platform.OS);

const getGroqKey = (): string => {
  const key = 
    process.env.EXPO_PUBLIC_GROQ_API_KEY || 
    (process.env as any)?.EXPO_PUBLIC_GROQ_API_KEY ||
    (global as any)?.process?.env?.EXPO_PUBLIC_GROQ_API_KEY ||
    "";
  return key;
};

export const GROQ_API_KEY = getGroqKey();
export const GEMINI_API_KEY = GROQ_API_KEY; // Backwards compatibility export
export const GROQ_MODEL = "llama-3.1-8b-instant";

console.log("[Config] Loaded GROQ_API_KEY length:", GROQ_API_KEY ? GROQ_API_KEY.length : 0);
console.log("[Config] Groq Model:", GROQ_MODEL);

export const BACKEND_API_URL =
  process.env.EXPO_PUBLIC_API_URL ||
  (process.env as any)?.EXPO_PUBLIC_API_URL ||
  "";

export const STORAGE_KEYS = {
  DOCUMENTS: "docmind_documents",
  CHAT_MESSAGES: "docmind_chat_messages",
  FULL_TEXTS: "docmind_full_texts",
  FULL_TEXT_PREFIX: "docmind_text_",
  SYNC_FOLDERS: "docmind_sync_folders",
};