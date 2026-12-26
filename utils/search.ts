import { DocumentItem, SyncFolder } from "@/constants/types";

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
  "detail", "details", "info", "information", "inside", "folder", "folders",
  "where's", "whats", "what's", "many", "indexed",
]);

const SYNONYMS: Record<string, string[]> = {
  aadhaar: ["aadhar", "adhar", "adhaar", "uidai", "identity", "idcard", "id"],
  aadhar: ["aadhaar", "adhar", "adhaar", "uidai", "identity", "idcard", "id"],
  marksheet: ["mark", "transcript", "grades", "result", "scorecard", "diploma", "degree"],
  resume: ["cv", "bio", "biodata", "curriculum"],
  cv: ["resume", "bio", "biodata", "curriculum"],
  bill: ["receipt", "invoice", "statement", "utility", "electricity"],
  letter: ["admission", "offer", "acceptance"],
  salary: ["payslip", "payroll", "compensation", "income"],
  payslip: ["salary", "payroll", "income"],
  tax: ["itr", "gst", "pan", "return"],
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

const escapeRegex = (str: string): string => {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
};

/** Uses word-boundary checks for short tokens so e.g. "id" never matches "inside" or "admission". */
const tokenMatchesText = (haystack: string, token: string): boolean => {
  if (!token || !haystack) return false;
  if (token.length <= 3) {
    return new RegExp(`\\b${escapeRegex(token)}\\b`, "i").test(haystack);
  }
  return haystack.includes(token);
};

const countTokenOccurrences = (haystack: string, token: string): number => {
  if (!token || !haystack) return 0;
  if (token.length <= 3) {
    const matches = haystack.match(new RegExp(`\\b${escapeRegex(token)}\\b`, "gi"));
    return matches ? matches.length : 0;
  }
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(token, pos)) !== -1) {
    count++;
    pos += token.length;
  }
  return count;
};

const isMetaDocumentQuery = (queryStr: string): boolean => {
  const q = cleanText(queryStr);
  const isListingQuery =
    (q.includes("which") ||
      q.includes("what") ||
      q.includes("show") ||
      q.includes("list") ||
      q.includes("all") ||
      q.includes("how many")) &&
    (q.includes("document") ||
      q.includes("documents") ||
      q.includes("file") ||
      q.includes("files") ||
      q.includes("upload") ||
      q.includes("uploaded") ||
      q.includes("indexed") ||
      q.includes("scanned") ||
      q.includes("folder") ||
      q.includes("have i"));

  if (!isListingQuery) return false;

  const specificKeywords = [
    "aadhaar", "aadhar", "marksheet", "resume", "cv", "bill",
    "passport", "pan", "tax", "license", "rent", "electricity",
    "admission", "salary", "payslip", "invoice",
  ];
  return !specificKeywords.some((kw) => tokenMatchesText(q, kw));
};

/** Finds the most relevant window in rawText containing the highest number of matched tokens. */
const extractBestSnippet = (
  rawText: string,
  rawQuery: string,
  tokens: string[],
  fallback: string
): string => {
  if (!rawText || !rawText.trim()) return fallback || "No extracted text available.";

  const lowerRaw = rawText.toLowerCase();
  const exactIdx = lowerRaw.indexOf(rawQuery.trim().toLowerCase());
  if (exactIdx !== -1 && rawQuery.trim().length >= 3) {
    const start = Math.max(0, exactIdx - 120);
    const end = Math.min(rawText.length, exactIdx + rawQuery.trim().length + 280);
    const prefix = start > 0 ? "..." : "";
    const suffix = end < rawText.length ? "..." : "";
    return `${prefix}${rawText.slice(start, end).replace(/\s+/g, " ").trim()}${suffix}`;
  }

  // Sliding window scored by distinct + total token matches
  const windowSize = 420;
  const step = 160;
  if (rawText.length <= windowSize) {
    return rawText.replace(/\s+/g, " ").trim();
  }

  let bestStart = 0;
  let bestScore = 0;

  for (let start = 0; start < rawText.length; start += step) {
    const slice = lowerRaw.slice(start, start + windowSize);
    let score = 0;
    for (const token of tokens) {
      if (tokenMatchesText(slice, token)) {
        score += 3;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestStart = start;
    }
  }

  if (bestScore === 0) {
    return fallback || rawText.slice(0, 260).replace(/\s+/g, " ").trim();
  }

  const end = Math.min(rawText.length, bestStart + windowSize);
  const prefix = bestStart > 0 ? "..." : "";
  const suffix = end < rawText.length ? "..." : "";
  return `${prefix}${rawText.slice(bestStart, end).replace(/\s+/g, " ").trim()}${suffix}`;
};

export const searchDocuments = (
  documents: DocumentItem[],
  query: string,
  fullTexts: Record<string, string>,
  folderFilter?: string | null
): SearchResult[] => {
  const scopedDocs = folderFilter
    ? documents.filter((d) => d.folderId === folderFilter || d.folder === folderFilter)
    : documents;

  const rawQ = query.trim();
  const cleanedQ = cleanText(query);

  if (!cleanedQ) {
    return scopedDocs.map((d) => ({ doc: d, score: 0, snippet: d.summary }));
  }

  // Check if this is a meta/overview query like "Which documents have I indexed?"
  if (isMetaDocumentQuery(query)) {
    return scopedDocs.map((doc, idx) => ({
      doc,
      score: 100 - Math.min(idx, 50),
      snippet: doc.summary || `${doc.name} (${doc.folder})`,
    }));
  }

  const allQueryTokens = cleanedQ.split(" ").filter((t) => t.length > 1);
  let contentTokens = allQueryTokens.filter((t) => !STOP_WORDS.has(t));
  if (contentTokens.length === 0) {
    contentTokens = allQueryTokens;
  }

  // Expand content tokens with synonyms once (deduplicated)
  const expandedSet = new Set<string>();
  for (const token of contentTokens) {
    expandedSet.add(token);
    if (SYNONYMS[token]) {
      for (const syn of SYNONYMS[token]) expandedSet.add(syn);
    }
  }
  const expandedTokens = Array.from(expandedSet);

  const results: SearchResult[] = [];

  for (const doc of scopedDocs) {
    const rawText = fullTexts[doc.id] || "";
    const text = cleanText(rawText);

    const baseName = removeExtension(doc.name);
    const cleanBase = cleanText(baseName);
    const cleanFull = cleanText(doc.name);
    const cleanFolder = cleanText(doc.folder);
    const cleanRelPath = cleanText(doc.relativePath || "");
    const docSummary = cleanText(doc.summary);
    const docTags = doc.tags.map((t) => cleanText(t));

    let score = 0;

    // 1. FILENAME MATCHES (HIGHEST PRIORITY)
    if (cleanBase === cleanedQ || (contentTokens.length > 0 && cleanBase === contentTokens.join(" "))) {
      score += 1000;
    } else if (cleanBase.length >= 3 && cleanedQ.includes(cleanBase)) {
      score += 800;
    } else if (cleanedQ.length >= 3 && cleanBase.includes(cleanedQ)) {
      score += 600;
    }

    for (const token of expandedTokens) {
      if (cleanBase.split(" ").includes(token)) {
        score += 400;
      } else if (tokenMatchesText(cleanBase, token)) {
        score += 250;
      } else if (tokenMatchesText(cleanFull, token)) {
        score += 180;
      }
    }

    // 2. FOLDER & RELATIVE SUBFOLDER PATH MATCHES
    for (const token of expandedTokens) {
      if (cleanFolder && tokenMatchesText(cleanFolder, token)) {
        score += 160;
      } else if (cleanRelPath && tokenMatchesText(cleanRelPath, token)) {
        score += 140;
      }
    }

    // 3. TAGS MATCHING
    for (const token of expandedTokens) {
      if (docTags.some((t) => t === token || tokenMatchesText(t, token))) {
        score += 150;
      }
    }

    // 4. SUMMARY MATCHING
    if (cleanedQ.length >= 3 && docSummary.includes(cleanedQ)) {
      score += 100;
    }
    for (const token of expandedTokens) {
      if (tokenMatchesText(docSummary, token)) {
        score += 40;
      }
    }

    // 5. EXTRACTED CONTENT MATCHING (now includes synonym expansion + boundary safety)
    for (const token of expandedTokens) {
      if (tokenMatchesText(text, token)) {
        score += contentTokens.includes(token) ? 20 : 12;
        const occurrences = countTokenOccurrences(text, token);
        score += Math.min(occurrences * 3, 24);
      }
    }

    const snippet = extractBestSnippet(rawText, rawQ, expandedTokens, doc.summary);

    results.push({
      doc,
      score,
      snippet: snippet || doc.summary || "No summary available.",
    });
  }

  return results.sort((a, b) => b.score - a.score);
};

/** Generates a deterministic local answer with exact folder paths and snippets when AI is unavailable or offline. */
export const buildLocalAnswer = (
  query: string,
  matches: SearchResult[],
  allDocs: DocumentItem[],
  folders: SyncFolder[],
  reason?: string
): string => {
  const notePrefix = reason ? `*(Offline/local result — ${reason})*\n\n` : "";

  if (allDocs.length === 0) {
    return (
      `${notePrefix}No documents are indexed yet. Go to **Sync** to grant permission to a folder ` +
      `and scan inside it, or use **Upload** in the **Files** tab.`
    );
  }

  if (isMetaDocumentQuery(query)) {
    const folderSummary =
      folders.length > 0
        ? folders.map((f) => `• **${f.name}** (${f.fileCount} files, ${f.subfolderCount || 0} subfolders)`).join("\n")
        : "• Local Uploads only (no permissioned folders scanned yet)";
    return (
      `${notePrefix}You currently have **${allDocs.length}** indexed document(s) across:\n${folderSummary}\n\n` +
      `Top matches are attached below.`
    );
  }

  if (matches.length === 0) {
    return (
      `${notePrefix}I couldn't find matching data for "${query}" in your indexed folders.\n` +
      `Try using a keyword, filename, subfolder name, or scan another permissioned folder from **Sync**.`
    );
  }

  const lines = matches.slice(0, 3).map((m, i) => {
    const rel = m.doc.relativePath || "";
    const parentDir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    const directory =
      m.doc.directory || (parentDir ? `${m.doc.folder}/${parentDir}` : m.doc.folder);
    const statusNote =
      m.doc.extractionStatus === "metadata_only"
        ? " *(metadata only — no readable text extracted)*"
        : "";
    const kwLine = m.doc.tags?.length ? `\nKeywords: ${m.doc.tags.slice(0, 6).join(", ")}` : "";
    return (
      `[${i + 1}] **${m.doc.name}**${statusNote}\n` +
      `Directory: \`${directory}\` • File Name: \`${m.doc.name}\`${kwLine}\n` +
      `${m.snippet}`
    );
  });

  return `${notePrefix}I found **${matches.length}** matching document(s) inside your indexed files:\n\n${lines.join("\n\n")}`;
};
