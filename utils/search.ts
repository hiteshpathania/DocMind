import { DocumentItem } from "@/constants/types";

export interface SearchResult {
  doc: DocumentItem;
  score: number;
  snippet: string;
}

const cleanText = (str: string): string => {
  return (str || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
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

  const queryTokens = cleanedQ.split(" ").filter((t) => t.length > 1);
  const results: SearchResult[] = [];

  for (const doc of documents) {
    const rawText = fullTexts[doc.id] || "";
    const text = cleanText(rawText);
    const docName = cleanText(doc.name);
    const docSummary = cleanText(doc.summary);
    const docTags = doc.tags.map((t) => cleanText(t));

    let score = 0;

    // 1. Exact string containment
    if (text.includes(cleanedQ)) score += 20;
    if (docName.includes(cleanedQ)) score += 30;
    if (docSummary.includes(cleanedQ)) score += 10;

    // 2. Token overlap & partial substring matching
    for (const token of queryTokens) {
      if (docName.includes(token)) {
        score += 15;
      }
      if (docSummary.includes(token)) {
        score += 8;
      }
      if (docTags.some((t) => t.includes(token))) {
        score += 10;
      }

      if (text.includes(token)) {
        score += 5;
        const occurrences = text.split(token).length - 1;
        score += Math.min(occurrences * 0.5, 10);
      }
    }

    // 3. Token overlap ratio
    const docTokens = new Set(text.split(" "));
    let matchedTokenCount = 0;
    for (const token of queryTokens) {
      if (docTokens.has(token)) {
        matchedTokenCount++;
      }
    }
    if (queryTokens.length > 0) {
      const overlapRatio = matchedTokenCount / queryTokens.length;
      score += overlapRatio * 15;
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
