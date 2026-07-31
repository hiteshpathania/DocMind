import { DocumentItem } from "@/constants/types";

export interface SearchResult {
  doc: DocumentItem;
  score: number;
  snippet: string;
}

export const searchDocuments = (
  documents: DocumentItem[],
  query: string,
  fullTexts: Record<string, string>
): SearchResult[] => {
  const q = query.toLowerCase().trim();
  if (!q) {
    return documents.map(d => ({ doc: d, score: 0, snippet: d.summary }));
  }

  const queryTerms = q.split(/\s+/).filter(t => t.length > 1);
  if (queryTerms.length === 0) {
    queryTerms.push(q);
  }

  const results: SearchResult[] = [];

  for (const doc of documents) {
    const text = (fullTexts[doc.id] || "").toLowerCase();
    const docName = doc.name.toLowerCase();
    const docSummary = doc.summary.toLowerCase();
    const docTags = doc.tags.map(t => t.toLowerCase());

    let score = 0;

    if (text.includes(q)) score += 10;
    if (docName.includes(q)) score += 15;
    if (docSummary.includes(q)) score += 5;

    for (const term of queryTerms) {
      if (docName.includes(term)) {
        score += 8;
      }
      if (docTags.some(t => t.includes(term))) {
        score += 5;
      }
      const occurrences = (text.split(term).length - 1);
      if (occurrences > 0) {
        score += Math.min(occurrences * 0.5, 5);
      }
    }

    if (score > 0) {
      let snippet = doc.summary;
      const index = text.indexOf(q);
      if (index !== -1) {
        const start = Math.max(0, index - 60);
        const end = Math.min(text.length, index + q.length + 100);
        snippet = "..." + (fullTexts[doc.id] || "").substring(start, end).replace(/\s+/g, " ").trim() + "...";
      } else {
        const firstTerm = queryTerms.find(t => text.includes(t));
        if (firstTerm) {
          const tIdx = text.indexOf(firstTerm);
          const start = Math.max(0, tIdx - 60);
          const end = Math.min(text.length, tIdx + firstTerm.length + 100);
          snippet = "..." + (fullTexts[doc.id] || "").substring(start, end).replace(/\s+/g, " ").trim() + "...";
        }
      }

      results.push({
        doc,
        score,
        snippet: snippet || doc.summary || "No summary available.",
      });
    }
  }

  return results.sort((a, b) => b.score - a.score);
};
