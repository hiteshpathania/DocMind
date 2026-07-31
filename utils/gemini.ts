import { GEMINI_API_KEY, GEMINI_API_VERSION, GEMINI_MODEL } from "@/constants/config";

const GEMINI_API_URL = `https://generativelanguage.googleapis.com/${GEMINI_API_VERSION}/models/${GEMINI_MODEL}:generateContent`;

console.log(`[Gemini Util] Loading config... Model: ${GEMINI_MODEL}, Version: ${GEMINI_API_VERSION}, Key exists: ${!!GEMINI_API_KEY}, length: ${GEMINI_API_KEY ? GEMINI_API_KEY.length : 0}`);
if (!GEMINI_API_KEY) {
  console.warn(
    "[Gemini Util] WARNING: EXPO_PUBLIC_GEMINI_API_KEY is not defined in the bundled JS. " +
    "If you just added it to your .env file, you MUST restart your Expo server with clear cache: npx expo start -c"
  );
}

export const isGeminiKeyConfigured = (): boolean => {
  const configured = typeof GEMINI_API_KEY === "string" && GEMINI_API_KEY.trim().length > 0;
  console.log(`[Gemini Util] isGeminiKeyConfigured() checked: ${configured} (key length: ${GEMINI_API_KEY ? GEMINI_API_KEY.length : 0})`);
  return configured;
};

export interface GeminiAnalysisResult {
  text: string;
  summary: string;
  tags: string[];
}

const cleanJsonResponse = (text: string): string => {
  let cleaned = text.trim();
  if (cleaned.startsWith("```")) {
    cleaned = cleaned.replace(/^```[a-zA-Z]*\n/, "");
    cleaned = cleaned.replace(/\n```$/, "");
    cleaned = cleaned.trim();
  }
  return cleaned;
};

export const analyzeTextDocument = async (text: string, filename: string): Promise<{ summary: string; tags: string[] }> => {
  console.log(`[Gemini Util] analyzeTextDocument called for ${filename}...`);
  if (!isGeminiKeyConfigured()) {
    console.log(`[Gemini Util] API key missing for ${filename} analysis, using offline fallback.`);
    return {
      summary: `Text document containing ${text.length} characters. First line: ${text.split("\n")[0] || ""}`,
      tags: ["text", "document", filename.split(".").pop() || "txt"],
    };
  }

  try {
    const prompt = `You are an AI document parser. Analyze the following document text and output a JSON object containing a "summary" (exactly 1 or 2 concise sentences summarizing the contents) and "tags" (an array of exactly 4-6 relevant lowercased string tags representing the content).
Do not include any formatting, markdown, or text outside the JSON object.

Document Filename: ${filename}
Document Text:
${text.slice(0, 8000)}

Output JSON:`;

    console.log(`[Gemini Util] Sending analysis query for ${filename} to Gemini...`);
    const response = await fetch(`${GEMINI_API_URL}?key=${GEMINI_API_KEY}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.2,
        },
      }),
    });

    console.log(`[Gemini Util] Analysis response status: ${response.status} ${response.statusText}`);
    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini API error: ${response.statusText} (${errText})`);
    }

    const data = await response.json();
    const resultText = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    console.log(`[Gemini Util] Analysis result text: ${resultText}`);
    
    let parsed: any = {};
    try {
      parsed = JSON.parse(cleanJsonResponse(resultText));
    } catch (jsonErr) {
      console.warn("[Gemini Util] Failed to parse JSON from analyzeTextDocument response, using defaults:", jsonErr);
      parsed = {
        summary: `Text document: ${filename}.`,
        tags: ["document"]
      };
    }

    return {
      summary: parsed.summary || `Parsed document ${filename}.`,
      tags: parsed.tags || ["document"],
    };
  } catch (error) {
    console.error("[Gemini Util] Failed to analyze text with Gemini:", error);
    return {
      summary: `Document: ${filename}. (Analysis failed)`,
      tags: ["document"],
    };
  }
};

export const parseMultimodalDocument = async (
  base64Data: string,
  mimeType: string,
  filename: string
): Promise<GeminiAnalysisResult> => {
  console.log(`[Gemini Util] parseMultimodalDocument called for ${filename} (MIME: ${mimeType}, base64 length: ${base64Data.length})...`);
  if (!isGeminiKeyConfigured()) {
    console.error("[Gemini Util] API key missing for multimodal parsing.");
    throw new Error("Gemini API key is not configured. Please configure EXPO_PUBLIC_GEMINI_API_KEY in your .env file and restart Expo Metro with the -c cache clear flag.");
  }

  const prompt = `You are an AI document extractor and parser. Please extract all the text content from this document (OCR the text if it is an image, parse and pull text if it is a PDF).
In addition, generate a concise 1-2 sentence summary of the contents and 4-6 relevant keyword tags.

Output your response strictly as a JSON object containing the fields:
"text": the extracted raw text contents of the document
"summary": a brief 1-2 sentence summary
"tags": an array of lowercased string tags

Do not include any formatting, markdown, or text outside the JSON object.

Document Filename: ${filename}`;

  try {
    console.log(`[Gemini Util] Sending multimodal payload for ${filename} to Gemini...`);
    const response = await fetch(`${GEMINI_API_URL}?key=${GEMINI_API_KEY}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              { text: prompt },
              {
                inlineData: {
                  mimeType: mimeType,
                  data: base64Data,
                },
              },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: "application/json",
          temperature: 0.1,
        },
      }),
    });

    console.log(`[Gemini Util] Multimodal response status: ${response.status} ${response.statusText}`);
    if (!response.ok) {
      const errText = await response.text();
      console.error(`[Gemini Util] Multimodal API error response: ${errText}`);
      throw new Error(`Gemini API error: ${response.status} ${errText}`);
    }

    const data = await response.json();
    const resultText = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
    console.log(`[Gemini Util] Multimodal parsing raw result: ${resultText.slice(0, 300)}...`);
    
    let parsed: any = {};
    try {
      parsed = JSON.parse(cleanJsonResponse(resultText));
    } catch (jsonErr) {
      console.warn("[Gemini Util] Failed to parse JSON from multimodal response, using raw response content as text:", jsonErr);
      parsed = {
        text: resultText,
        summary: `Extracted content from ${filename}`,
        tags: ["document"]
      };
    }

    return {
      text: parsed.text || "",
      summary: parsed.summary || `Extracted content from ${filename}`,
      tags: parsed.tags || ["document"],
    };
  } catch (error) {
    console.error("[Gemini Util] Multimodal parsing error:", error);
    throw error;
  }
};

export const queryGeminiChat = async (
  query: string,
  context: string,
  history: { role: "user" | "model"; parts: { text: string }[] }[]
): Promise<string> => {
  console.log(`[Gemini Util] queryGeminiChat called. Query: "${query}", Context length: ${context.length}, History messages count: ${history.length}`);
  
  if (!isGeminiKeyConfigured()) {
    console.error("[Gemini Util] API Key check failed inside queryGeminiChat.");
    throw new Error("Gemini API key is not configured. Please configure EXPO_PUBLIC_GEMINI_API_KEY in your .env file and restart Expo Metro with the -c cache clear flag.");
  }

  const systemInstruction = `You are DocMind, a personal document assistant.
1. If the user is engaging in normal conversation (like greetings, introductions, casual talk, or general non-document queries), respond in a friendly, conversational manner as DocMind without requiring or searching document context.
2. If the user is asking a question about their uploaded documents, files, or specific personal records, search the provided Document Context for the answer. If the context doesn't contain the answer, reply EXACTLY with: "I couldn't find this information in your uploaded documents."
Use **bold** for document names when referencing them. Be concise and helpful.`;

  // Build the message list
  const contents = [...history];
  
  // Append current prompt
  const userContent = `Document Context:
${context}

User Question: ${query}

Remember, if the answer is not in the context, say EXACTLY: "I couldn't find this information in your uploaded documents."`;

  contents.push({
    role: "user",
    parts: [{ text: userContent }],
  });

  try {
    console.log(`[Gemini Util] Dispatched POST request to Gemini API (Payload contents size: ${contents.length})...`);
    const response = await fetch(`${GEMINI_API_URL}?key=${GEMINI_API_KEY}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        contents,
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 1000,
        },
      }),
    });

    console.log(`[Gemini Util] Gemini response status: ${response.status} ${response.statusText}`);
    if (!response.ok) {
      const errText = await response.text();
      console.error(`[Gemini Util] Gemini API error response: ${errText}`);
      throw new Error(`Gemini API error: ${response.statusText} (${errText})`);
    }

    const data = await response.json();
    const replyText = data.candidates?.[0]?.content?.parts?.[0]?.text || "";
    console.log(`[Gemini Util] Returned answer from Gemini (length: ${replyText.length}): "${replyText.slice(0, 100)}..."`);
    return replyText || "No response generated.";
  } catch (error) {
    console.error("[Gemini Util] Gemini Chat query error:", error);
    throw error;
  }
};