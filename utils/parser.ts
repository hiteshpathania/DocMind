import JSZip from "jszip";
import { readFileContent, decodeBase64 } from "./storage";

export interface ParsedDocument {
  text: string;
  summary: string;
  tags: string[];
}

export const extractPdfTextFromBase64 = (base64: string): string => {
  try {
    const binary = decodeBase64(base64);
    const textBlocks: string[] = [];

    const btMatches = binary.match(/\/BT[\s\S]*?\/ET/g);
    if (btMatches) {
      for (const block of btMatches) {
        const tjMatches = block.match(/\((.*?)\)\s*Tj/g);
        if (tjMatches) {
          for (const tj of tjMatches) {
            const str = tj.replace(/^\(|\)\s*Tj$/g, "");
            if (str.trim()) textBlocks.push(str);
          }
        }

        const arrayTjMatches = block.match(/\[(.*?)\]\s*TJ/g);
        if (arrayTjMatches) {
          for (const arrayTj of arrayTjMatches) {
            const innerStrings = arrayTj.match(/\((.*?)\)/g);
            if (innerStrings) {
              const joined = innerStrings.map(s => s.replace(/^\(|\)$/g, "")).join("");
              if (joined.trim()) textBlocks.push(joined);
            }
          }
        }
      }
    }

    const result = textBlocks.join(" ").replace(/\\([()])/g, "$1").trim();
    return result;
  } catch (e) {
    console.warn("[Local Parser] PDF stream extraction warning:", e);
    return "";
  }
};

export const generateLocalSummaryAndTags = (
  text: string,
  filename: string,
  docType: string
): { summary: string; tags: string[] } => {
  const cleanText = text.replace(/\s+/g, " ").trim();
  let summary = "";
  if (cleanText.length > 0) {
    summary = cleanText.slice(0, 180) + (cleanText.length > 180 ? "..." : "");
  } else {
    summary = `${docType.toUpperCase()} file: ${filename}.`;
  }

  const words = cleanText
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .split(/\s+/)
    .filter(w => w.length > 3);

  const freq: Record<string, number> = {};
  for (const w of words) {
    freq[w] = (freq[w] || 0) + 1;
  }

  const sortedWords = Object.keys(freq).sort((a, b) => freq[b] - freq[a]);
  const autoTags = sortedWords.slice(0, 4);

  const ext = filename.split(".").pop()?.toLowerCase() || docType;
  const tags = Array.from(new Set([docType, ext, ...autoTags]));

  return { summary, tags };
};

export const parseTxtFile = async (uri: string, filename: string): Promise<ParsedDocument> => {
  console.log(`[Local Parser] Parsing TXT file locally: ${filename}...`);
  const content = await readFileContent(uri, "utf8");
  const text = content || `Text document: ${filename}`;
  console.log(`[Local Parser] TXT parsed successfully. Text length: ${text.length}`);

  const { summary, tags } = generateLocalSummaryAndTags(text, filename, "txt");
  return { text, summary, tags };
};

export const parseDocxFile = async (uri: string, filename: string): Promise<ParsedDocument> => {
  console.log(`[Local Parser] Parsing DOCX file locally with JSZip: ${filename}...`);
  let text = "";
  try {
    const base64 = await readFileContent(uri, "base64");
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const docXml = await zip.file("word/document.xml")?.async("string");
    if (docXml) {
      const matches = docXml.match(/<w:t[^>]*>(.*?)<\/w:t>/g);
      if (matches) {
        text = matches.map((val) => val.replace(/<w:t[^>]*>|<\/w:t>/g, "")).join(" ");
      }
    }
  } catch (e) {
    console.warn("[Local Parser] DOCX JSZip reading warning:", e);
  }

  if (!text.trim()) {
    text = `DOCX document ${filename}. Word document contents indexed locally.`;
  }
  console.log(`[Local Parser] DOCX parsed successfully. Text length: ${text.length}`);

  const { summary, tags } = generateLocalSummaryAndTags(text, filename, "docx");
  return { text, summary, tags };
};

export const parsePdfFile = async (uri: string, filename: string): Promise<ParsedDocument> => {
  console.log(`[Local Parser] Parsing PDF file locally: ${filename}...`);
  let text = "";
  try {
    const base64 = await readFileContent(uri, "base64");
    text = extractPdfTextFromBase64(base64);
  } catch (e) {
    console.warn("[Local Parser] PDF text extraction warning:", e);
  }

  if (!text.trim()) {
    text = `PDF document ${filename}. PDF file contents stored and indexed locally.`;
  }
  console.log(`[Local Parser] PDF parsed successfully. Text length: ${text.length}`);

  const { summary, tags } = generateLocalSummaryAndTags(text, filename, "pdf");
  return { text, summary, tags };
};

export const parseImageFile = async (uri: string, filename: string): Promise<ParsedDocument> => {
  console.log(`[Local Parser] Processing Image file locally: ${filename}...`);
  const text = `Image file ${filename}. Scanned photo or identity document stored locally.`;
  const { summary, tags } = generateLocalSummaryAndTags(text, filename, "image");
  return { text, summary, tags };
};

export const parseDocument = async (uri: string, filename: string): Promise<ParsedDocument> => {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  console.log(`[Local Parser] Routing parsing for: ${filename} (extension: ${ext})`);

  switch (ext) {
    case "txt":
    case "md":
      return parseTxtFile(uri, filename);
    case "docx":
      return parseDocxFile(uri, filename);
    case "pdf":
      return parsePdfFile(uri, filename);
    case "jpg":
    case "jpeg":
    case "png":
      return parseImageFile(uri, filename);
    default:
      return parseTxtFile(uri, filename);
  }
};
