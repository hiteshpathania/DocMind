import { Platform } from "react-native";

console.log("[Config] Initializing config.ts...");
console.log("[Config] Platform OS:", Platform.OS);

// Log environment variables loaded in process.env
try {
  const envKeys = Object.keys(process.env || {});
  console.log("[Config] Available process.env keys:", envKeys.filter(k => k.startsWith("EXPO_")));
} catch (e) {
  console.log("[Config] Failed to read process.env keys:", e);
}

const getGeminiKey = (): string => {
  const key = 
    process.env.EXPO_PUBLIC_GEMINI_API_KEY || 
    (process.env as any)?.EXPO_PUBLIC_GEMINI_API_KEY ||
    (global as any)?.process?.env?.EXPO_PUBLIC_GEMINI_API_KEY ||
    "";
  return key;
};

const getGeminiVersion = (): string => {
  return (
    process.env.EXPO_PUBLIC_GEMINI_API_VERSION ||
    (process.env as any)?.EXPO_PUBLIC_GEMINI_API_VERSION ||
    "v1"
  );
};

const getGeminiModel = (): string => {
  return (
    process.env.EXPO_PUBLIC_GEMINI_MODEL ||
    (process.env as any)?.EXPO_PUBLIC_GEMINI_MODEL ||
    "gemini-1.5-flash"
  );
};

export const GEMINI_API_KEY = getGeminiKey();
export const GEMINI_API_VERSION = getGeminiVersion();
export const GEMINI_MODEL = getGeminiModel();

console.log("[Config] Loaded GEMINI_API_KEY length:", GEMINI_API_KEY ? GEMINI_API_KEY.length : 0);
console.log("[Config] Gemini API Version:", GEMINI_API_VERSION);
console.log("[Config] Gemini Model:", GEMINI_MODEL);

export const STORAGE_KEYS = {
  DOCUMENTS: "docmind_documents",
  CHAT_MESSAGES: "docmind_chat_messages",
};