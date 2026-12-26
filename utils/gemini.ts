import { GROQ_API_KEY, GROQ_MODEL } from "@/constants/config";

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";

console.log(`[Groq Util] Initialized. Configured key present: ${!!GROQ_API_KEY}, length: ${GROQ_API_KEY ? GROQ_API_KEY.length : 0}`);

export const isGeminiKeyConfigured = (): boolean => {
  return typeof GROQ_API_KEY === "string" && GROQ_API_KEY.trim().length > 0;
};

export interface GeminiAnalysisResult {
  text: string;
  summary: string;
  tags: string[];
}

export const queryGeminiChat = async (
  query: string,
  context: string,
  history: { role: "user" | "model" | "assistant"; parts?: { text: string }[]; content?: string }[]
): Promise<string> => {
  console.log(`[Groq Chat] queryGeminiChat called. Query: "${query}", Context length: ${context.length}, History length: ${history.length}`);

  console.log("=== RETRIEVED CONTEXT ===");
  console.log(context);
  console.log("=========================");

  if (!isGeminiKeyConfigured()) {
    console.error("[Groq Chat] Key check failed.");
    throw new Error("AI is temporarily unavailable.");
  }

  const systemMessage = {
    role: "system",
    content:
      "You are DocMind, a RAG document assistant backed by extracted file contents and keywords. " +
      "Answer the user's question accurately using ONLY the provided document context (file names, directories, " +
      "relative paths, types, keywords, summaries, extraction status, and extracted text/snippets). " +
      "For EVERY matching file you reference, you MUST explicitly state its **Directory** and **File Name** " +
      "(for example: Directory: `Folder/Subfolder`, File Name: `file.pdf`). " +
      "If a file is marked metadata_only (for example a scanned image without OCR), " +
      "mention that clearly instead of guessing its contents.",
  };

  const formattedHistory: { role: "user" | "assistant"; content: string }[] = [];
  for (const item of history) {
    const textContent = item.content || (item.parts && item.parts[0]?.text) || "";
    if (!textContent) continue;
    const role = item.role === "model" ? "assistant" : item.role === "assistant" ? "assistant" : "user";
    formattedHistory.push({ role, content: textContent });
  }

  const userMessage = {
    role: "user",
    content: `Document Context:\n${context}\n\nQuestion:\n${query}`,
  };

  const messages = [systemMessage, ...formattedHistory, userMessage];

  try {
    console.log(`[Groq Chat] Sending POST payload to ${GROQ_API_URL} (Model: ${GROQ_MODEL})...`);
    const response = await fetch(GROQ_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${GROQ_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages,
        temperature: 0,
        max_tokens: 1000,
      }),
    });

    console.log(`[Groq Chat] Response status: ${response.status} ${response.statusText}`);

    if (!response.ok) {
      const errText = await response.text();
      console.error(`[Groq Chat API Error] ${response.status}: ${errText}`);
      throw new Error("AI is temporarily unavailable.");
    }

    const data = await response.json();
    const replyContent = data.choices?.[0]?.message?.content || "";

    console.log("=== RAW LLM RESPONSE ===");
    console.log(replyContent);
    console.log("========================");

    return replyContent.trim() || "Information found in your uploaded document(s).";
  } catch (error) {
    console.error("[Groq Chat Catch]", error);
    throw new Error("AI is temporarily unavailable.");
  }
};