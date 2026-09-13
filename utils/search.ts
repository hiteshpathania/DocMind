import { DocumentItem } from "@/constants/types";

export interface SearchResult {
  doc: DocumentItem;
  score: number;
  snippet: string;
}

const STOP_WORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
  "in", "on", "at", "to", "for", "of", "with", "by", "from", "up", "about",
  "into", "through", "after", "over", "between", "out", "against", "during",
  "without", "before", "under", "around", "among", "my", "your", "his", "her",
  "its", "our", "their", "i", "me", "you", "he", "she", "it", "we", "they",
  "this", "that", "these", "those", "which", "what", "who", "whom", "whose",
  "where", "when", "why", "how", "do", "does", "did", "have", "has", "had",
  "can", "could", "would", "should", "will", "shall", "may", "might", "must",
  "show", "find", "open", "get", "give", "summarize", "summary", "fetch",
  "bring", "search", "locate", "display", "view", "tell", "please", "file",
  "files", "document", "documents", "uploaded", "stored", "scanned", "copy",
  "detail", "details", "info", "information", "where's", "whats", "what's"
]);

const SYNONYMS: Record<string, string[]> = {
  aadhaar: ["aadhar", "adhar", "adhaar", "uidai", "identity", "idcard", "id"],
  aadhar: ["aadhaar", "adhar", "adhaar", "uidai", "identity", "idcard", "id"],
  marksheet: ["mark sheet", "marksheets", "transcript", "grades", "result", "scorecard", "diploma", "degree"],
  resume: ["cv", "bio", "biodata", "curriculum"],
  cv: ["resume", "bio", "biodata", "curriculum"],
  bill: ["receipt", "invoice", "statement", "utility"],
  letter: ["admission", "offer", "acceptance"],
};

const cleanText = (str: string): string => {
  return (str || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
};

const removeExtension = (filename: string): string => {
  return filename.replace(/\.[^/.]+$/, "");
};

const isMetaDocumentQuery = (queryStr: string): boolean => {
  const q = cleanText(queryStr);
  const isListingQuery =
    (q.includes("which") || q.includes("what") || q.includes("show") || q.includes("list") || q.includes("all")) &&
    (q.includes("document") || q.includes("documents") || q.includes("file") || q.includes("files") || q.includes("upload") || q.includes("uploaded") || q.includes("have i"));

  if (!isListingQuery) return false;

  const specificKeywords = ["aadhaar", "aadhar", "marksheet", "resume", "cv", "bill", "passport", "pan", "tax", "license"];
  const hasSpecificKeyword = specificKeywords.some((kw) => q.includes(kw));

  return !hasSpecificKeyword;
};

export const searchDocuments = (
  documents: DocumentItem[],
  query: string,
  fullTexts: Record<string, string>
): SearchResult[] => {
  const rawQ = query.trim();
  const cleanedQ = cleanText(query);

  if (!cleanedQ) {
    return documents.map((d) => ({ doc: d, score: 0, snippet: d.summary }));
  }

  // Check if this is a meta query like "Which documents have I uploaded?"
  if (isMetaDocumentQuery(query)) {
    return documents.map((doc, idx) => ({
      doc,
      score: 100 - idx,
      snippet: doc.summary || `${doc.name} (Uploaded document)`,
    }));
  }

  const allQueryTokens = cleanedQ.split(" ").filter((t) => t.length > 1);
  let contentTokens = allQueryTokens.filter((t) => !STOP_WORDS.has(t));

  // If filtering stop words leaves nothing, fallback to all tokens
  if (contentTokens.length === 0) {
    contentTokens = allQueryTokens;
  }

  const results: SearchResult[] = [];

  for (const doc of documents) {
    const rawText = fullTexts[doc.id] || "";
    const text = cleanText(rawText);

    const baseName = removeExtension(doc.name);
    const cleanBase = cleanText(baseName);
    const cleanFull = cleanText(doc.name);
    const docSummary = cleanText(doc.summary);
    const docTags = doc.tags.map((t) => cleanText(t));

    let score = 0;

    // Expand content tokens with synonyms
    const expandedTokens: string[] = [];
    for (const token of contentTokens) {
      expandedTokens.push(token);
      if (SYNONYMS[token]) {
        expandedTokens.push(...SYNONYMS[token]);
      }
    }

    // 1. FILENAME MATCHES (HIGHEST PRIORITY)
    if (cleanBase === cleanedQ || cleanBase === contentTokens.join(" ")) {
      score += 1000;
    } else if (cleanBase.length >= 3 && cleanedQ.includes(cleanBase)) {
      score += 800;
    } else if (cleanedQ.length >= 3 && cleanBase.includes(cleanedQ)) {
      score += 600;
    }

    for (const token of expandedTokens) {
      if (cleanBase.split(" ").includes(token)) {
        score += 400; // exact word match in base filename
      } else if (cleanBase.includes(token)) {
        score += 250; // substring match in base filename
      } else if (cleanFull.includes(token)) {
        score += 200; // match in full filename with extension
      }
    }

    // 2. TAGS MATCHING
    for (const token of expandedTokens) {
      if (docTags.some((t) => t === token || t.includes(token))) {
        score += 150;
      }
    }

    // 3. SUMMARY MATCHING
    if (docSummary.includes(cleanedQ)) {
      score += 100;
    }
    for (const token of expandedTokens) {
      if (docSummary.includes(token)) {
        score += 40;
      }
    }

    // 4. EXTRACTED TEXT MATCHING (Only for content tokens, not stop words)
    for (const token of contentTokens) {
      if (text.includes(token)) {
        score += 15;
        const occurrences = text.split(token).length - 1;
        score += Math.min(occurrences * 2, 20);
      }
    }

    // Extract snippet
    let snippet = doc.summary;
    const index = rawText.toLowerCase().indexOf(rawQ.toLowerCase());
    if (index !== -1) {
      const start = Math.max(0, index - 80);
      const end = Math.min(rawText.length, index + rawQ.length + 120);
      snippet = "..." + rawText.substring(start, end).replace(/\s+/g, " ").trim() + "...";
    }

    results.push({
      doc,
      score,
      snippet: snippet || doc.summary || "No summary available.",
    });
  }

  return results.sort((a, b) => b.score - a.score);
};
