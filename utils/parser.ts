import JSZip from "jszip";
import { DocumentType, ExtractionStatus } from "@/constants/types";
import { readFileContent, decodeBase64 } from "./storage";

export interface ParsedDocument {
  text: string;
  summary: string;
  tags: string[];
  extractionStatus: ExtractionStatus;
  extractionNote?: string;
}

export const SUPPORTED_EXTENSIONS = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "csv",
  "tsv",
  "json",
  "txt",
  "md",
  "log",
  "xml",
  "html",
  "htm",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
]);

const TAG_STOP_WORDS = new Set([
  "the", "and", "for", "with", "this", "that", "from", "have", "been", "were",
  "will", "would", "could", "should", "your", "about", "into", "their", "there",
  "which", "what", "when", "where", "while", "other", "than", "then", "them",
  "these", "those", "also", "more", "some", "such", "only", "over", "after",
  "before", "under", "between", "through", "during", "without", "because",
  "being", "does", "done", "each", "file", "files", "document", "documents",
  "locally", "indexed", "stored", "contents", "page", "pages", "http", "https",
]);

export const detectDocType = (filename: string): DocumentType => {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  if (ext === "pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) return "image";
  if (["doc", "docx"].includes(ext)) return "docx";
  if (["xls", "xlsx"].includes(ext)) return "xlsx";
  if (["csv", "tsv"].includes(ext)) return "csv";
  if (ext === "json") return "json";
  if (["txt", "md", "log", "xml", "html", "htm"].includes(ext)) return "txt";
  return "other";
};

export const isSupportedFile = (filename: string): boolean => {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  return SUPPORTED_EXTENSIONS.has(ext);
};

const decodeXmlEntities = (str: string): string => {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(parseInt(code, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
};

const decodePdfEscapes = (str: string): string => {
  return str
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, " ")
    .replace(/\\t/g, " ")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
};

const decodePdfHexString = (hex: string): string => {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  if (clean.length < 2) return "";
  let out = "";
  for (let i = 0; i + 1 < clean.length; i += 2) {
    const code = parseInt(clean.slice(i, i + 2), 16);
    if (code >= 32 && code <= 126) {
      out += String.fromCharCode(code);
    } else if (code === 10 || code === 13) {
      out += " ";
    }
  }
  return out;
};

export const extractPdfTextFromBase64 = (
  base64: string
): { text: string; compressedStreams: number } => {
  try {
    const binary = decodeBase64(base64);
    const compressedStreams = (binary.match(/\/FlateDecode\b/g) || []).length;
    const textBlocks: string[] = [];

    // PDF text objects use BT ... ET operators (not /BT ... /ET)
    const btMatches = binary.match(/\bBT\b[\s\S]*?\bET\b/g);
    if (btMatches) {
      for (const block of btMatches) {
        // Literal string Tj operators: (Hello) Tj
        const tjMatches = block.match(/\((?:\\.|[^\\()])*\)\s*Tj/g);
        if (tjMatches) {
          for (const tj of tjMatches) {
            const raw = tj.replace(/^\(|\)\s*Tj$/g, "");
            const decoded = decodePdfEscapes(raw).trim();
            if (decoded) textBlocks.push(decoded);
          }
        }

        // Hex string Tj operators: <48656c6c6f> Tj
        const hexTjMatches = block.match(/<[0-9a-fA-F\s]+>\s*Tj/g);
        if (hexTjMatches) {
          for (const htj of hexTjMatches) {
            const decoded = decodePdfHexString(htj).trim();
            if (decoded) textBlocks.push(decoded);
          }
        }

        // Array TJ operators: [(Hel) -20 (lo)] TJ
        const arrayTjMatches = block.match(/\[[\s\S]*?\]\s*TJ/g);
        if (arrayTjMatches) {
          for (const arrayTj of arrayTjMatches) {
            const parts: string[] = [];
            const tokenRegex = /\((?:\\.|[^\\()])*\)|<[0-9a-fA-F\s]+>/g;
            let m: RegExpExecArray | null;
            while ((m = tokenRegex.exec(arrayTj)) !== null) {
              const token = m[0];
              if (token.startsWith("(")) {
                parts.push(decodePdfEscapes(token.slice(1, -1)));
              } else {
                parts.push(decodePdfHexString(token.slice(1, -1)));
              }
            }
            const joined = parts.join("").trim();
            if (joined) textBlocks.push(joined);
          }
        }
      }
    }

    const result = textBlocks.join(" ").replace(/\s+/g, " ").trim();
    return { text: result, compressedStreams };
  } catch (e) {
    console.warn("[Local Parser] PDF stream extraction warning:", e);
    return { text: "", compressedStreams: 0 };
  }
};

export const generateLocalSummaryAndTags = (
  text: string,
  filename: string,
  docType: string,
  folderPath?: string
): { summary: string; tags: string[] } => {
  const cleanText = text.replace(/\s+/g, " ").trim();
  const summary =
    cleanText.length > 0
      ? cleanText.slice(0, 200) + (cleanText.length > 200 ? "..." : "")
      : `${docType.toUpperCase()} file: ${filename}.`;

  const words = cleanText
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !TAG_STOP_WORDS.has(w) && !/^\d+$/.test(w));

  const freq: Record<string, number> = {};
  for (const w of words) {
    freq[w] = (freq[w] || 0) + 1;
  }

  const sortedWords = Object.keys(freq).sort((a, b) => freq[b] - freq[a]);
  const autoTags = sortedWords.slice(0, 5);

  const nameTokens = filename
    .replace(/\.[^/.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !TAG_STOP_WORDS.has(w));

  const folderTokens = (folderPath || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !TAG_STOP_WORDS.has(w));

  const ext = filename.split(".").pop()?.toLowerCase() || docType;
  const tags = Array.from(
    new Set([docType, ext, ...nameTokens.slice(0, 2), ...folderTokens.slice(-2), ...autoTags])
  ).slice(0, 10);

  return { summary, tags };
};

export const parseTxtContent = (
  content: string,
  filename: string,
  docType: DocumentType = "txt",
  folderPath?: string
): ParsedDocument => {
  const trimmed = (content || "").trim();
  if (!trimmed) {
    const fallback = `Empty text document: ${filename}.`;
    const { summary, tags } = generateLocalSummaryAndTags(fallback, filename, docType, folderPath);
    return {
      text: fallback,
      summary,
      tags,
      extractionStatus: "metadata_only",
      extractionNote: "File contains no readable text.",
    };
  }
  const { summary, tags } = generateLocalSummaryAndTags(trimmed, filename, docType, folderPath);
  return { text: trimmed, summary, tags, extractionStatus: "extracted" };
};

export const parseJsonContent = (
  content: string,
  filename: string,
  folderPath?: string
): ParsedDocument => {
  try {
    const parsed = JSON.parse(content);
    const formatted = JSON.stringify(parsed, null, 2);
    const { summary, tags } = generateLocalSummaryAndTags(formatted, filename, "json", folderPath);
    return { text: formatted, summary, tags, extractionStatus: "extracted" };
  } catch {
    return parseTxtContent(content, filename, "json", folderPath);
  }
};

export const parseCsvContent = (
  content: string,
  filename: string,
  folderPath?: string
): ParsedDocument => {
  const lines = (content || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return parseTxtContent("", filename, "csv", folderPath);
  }
  const previewText = lines.slice(0, 500).join("\n");
  const { summary, tags } = generateLocalSummaryAndTags(previewText, filename, "csv", folderPath);
  return {
    text: previewText,
    summary: `${lines.length} rows — ${summary}`,
    tags,
    extractionStatus: lines.length > 500 ? "partial" : "extracted",
    extractionNote: lines.length > 500 ? `Indexed first 500 of ${lines.length} rows.` : undefined,
  };
};

export const parseDocxFromBase64 = async (
  base64: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  let text = "";
  let extractionStatus: ExtractionStatus = "metadata_only";
  let extractionNote: string | undefined;

  try {
    const zip = await JSZip.loadAsync(base64, { base64: true });
    const xmlFiles = Object.keys(zip.files).filter(
      (p) =>
        p === "word/document.xml" ||
        /^word\/header\d+\.xml$/.test(p) ||
        /^word\/footer\d+\.xml$/.test(p)
    );

    const sections: string[] = [];
    for (const path of xmlFiles) {
      const xml = await zip.file(path)?.async("string");
      if (!xml) continue;

      // Preserve paragraph boundaries so headings and rows stay readable
      const paragraphs = xml.split(/<\/w:p>/);
      for (const p of paragraphs) {
        const matches = p.match(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g);
        if (!matches) continue;
        const line = matches
          .map((m) => decodeXmlEntities(m.replace(/<w:t[^>]*>|<\/w:t>/g, "")))
          .join("")
          .trim();
        if (line) sections.push(line);
      }
    }

    text = sections.join("\n").trim();
    if (text) {
      extractionStatus = "extracted";
    } else {
      extractionNote = "No readable text nodes found inside DOCX.";
    }
  } catch (e) {
    console.warn("[Local Parser] DOCX JSZip reading warning:", e);
    extractionStatus = "error";
    extractionNote = "Could not decompress DOCX archive.";
  }

  if (!text) {
    text = `Word document: ${filename}. ${folderPath ? `Folder: ${folderPath}.` : ""}`.trim();
  }

  const { summary, tags } = generateLocalSummaryAndTags(text, filename, "docx", folderPath);
  return { text, summary, tags, extractionStatus, extractionNote };
};

export const parseXlsxFromBase64 = async (
  base64: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  let text = "";
  let extractionStatus: ExtractionStatus = "metadata_only";
  let extractionNote: string | undefined;

  try {
    const zip = await JSZip.loadAsync(base64, { base64: true });

    // Load shared strings table
    const sharedStrings: string[] = [];
    const ssXml = await zip.file("xl/sharedStrings.xml")?.async("string");
    if (ssXml) {
      const siBlocks = ssXml.match(/<si[\s\S]*?<\/si>/g) || [];
      for (const si of siBlocks) {
        const tMatches = si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || [];
        const val = tMatches
          .map((m) => decodeXmlEntities(m.replace(/<t[^>]*>|<\/t>/g, "")))
          .join("");
        sharedStrings.push(val);
      }
    }

    const sheetPaths = Object.keys(zip.files)
      .filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/.test(p))
      .sort();

    const lines: string[] = [];
    for (const sheetPath of sheetPaths) {
      const sheetXml = await zip.file(sheetPath)?.async("string");
      if (!sheetXml) continue;

      const sheetName = sheetPath.split("/").pop()?.replace(".xml", "") || "Sheet";
      lines.push(`[${sheetName}]`);

      const rows = sheetXml.match(/<row[\s\S]*?<\/row>/g) || [];
      for (const row of rows.slice(0, 300)) {
        const cellMatches = row.match(/<c\b[^>]*>[\s\S]*?<\/c>/g) || [];
        const rowValues: string[] = [];
        for (const cell of cellMatches) {
          const isSharedString = /\bt="s"/.test(cell);
          const vMatch = cell.match(/<v[^>]*>([\s\S]*?)<\/v>/);
          const inlineMatch = cell.match(/<t[^>]*>([\s\S]*?)<\/t>/);
          if (vMatch) {
            const rawVal = decodeXmlEntities(vMatch[1]);
            if (isSharedString) {
              const idx = parseInt(rawVal, 10);
              rowValues.push(sharedStrings[idx] ?? rawVal);
            } else {
              rowValues.push(rawVal);
            }
          } else if (inlineMatch) {
            rowValues.push(decodeXmlEntities(inlineMatch[1]));
          }
        }
        const cleaned = rowValues.map((v) => v.trim()).filter(Boolean);
        if (cleaned.length > 0) {
          lines.push(cleaned.join(" | "));
        }
      }
    }

    text = lines.join("\n").trim();
    if (text) {
      extractionStatus = "extracted";
    } else {
      extractionNote = "No cell data found inside spreadsheet.";
    }
  } catch (e) {
    console.warn("[Local Parser] XLSX parsing warning:", e);
    extractionStatus = "error";
    extractionNote = "Could not parse XLSX spreadsheet archive.";
  }

  if (!text) {
    text = `Spreadsheet file: ${filename}. ${folderPath ? `Folder: ${folderPath}.` : ""}`.trim();
  }

  const { summary, tags } = generateLocalSummaryAndTags(text, filename, "xlsx", folderPath);
  return { text, summary, tags, extractionStatus, extractionNote };
};

export const parsePdfFromBase64 = (
  base64: string,
  filename: string,
  folderPath?: string
): ParsedDocument => {
  const { text: extracted, compressedStreams } = extractPdfTextFromBase64(base64);
  if (extracted.trim().length > 0) {
    const { summary, tags } = generateLocalSummaryAndTags(extracted, filename, "pdf", folderPath);
    return {
      text: extracted,
      summary,
      tags,
      extractionStatus: compressedStreams > 0 ? "partial" : "extracted",
      extractionNote:
        compressedStreams > 0
          ? "Some compressed PDF streams require backend pypdf extraction for full text."
          : undefined,
    };
  }

  const note =
    compressedStreams > 0
      ? "PDF uses compressed streams. Connect backend server (pypdf) for full text extraction."
      : "PDF appears to be scanned/image-only or contains no extractable text.";
  const fallback = `PDF document: ${filename}. ${folderPath ? `Folder: ${folderPath}. ` : ""}${note}`;
  const { summary, tags } = generateLocalSummaryAndTags(fallback, filename, "pdf", folderPath);
  return {
    text: fallback,
    summary,
    tags,
    extractionStatus: "metadata_only",
    extractionNote: note,
  };
};

export const parseImageMetadata = (filename: string, folderPath?: string): ParsedDocument => {
  const note = "Image OCR is not available locally; indexed by filename and folder path.";
  const text = `Image file: ${filename}. ${folderPath ? `Folder: ${folderPath}. ` : ""}${note}`;
  const { summary, tags } = generateLocalSummaryAndTags(text, filename, "image", folderPath);
  return {
    text,
    summary,
    tags,
    extractionStatus: "metadata_only",
    extractionNote: note,
  };
};

export const parseTxtFile = async (
  uri: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  const content = await readFileContent(uri, "utf8");
  return parseTxtContent(content, filename, detectDocType(filename), folderPath);
};

export const parseDocxFile = async (
  uri: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  const base64 = await readFileContent(uri, "base64");
  return parseDocxFromBase64(base64, filename, folderPath);
};

export const parseXlsxFile = async (
  uri: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  const base64 = await readFileContent(uri, "base64");
  return parseXlsxFromBase64(base64, filename, folderPath);
};

export const parsePdfFile = async (
  uri: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  try {
    const base64 = await readFileContent(uri, "base64");
    return parsePdfFromBase64(base64, filename, folderPath);
  } catch (e) {
    console.warn("[Local Parser] PDF read warning:", e);
    return {
      text: `PDF document: ${filename}.`,
      summary: `PDF file: ${filename}.`,
      tags: ["pdf"],
      extractionStatus: "error",
      extractionNote: "Failed to read PDF file.",
    };
  }
};

export const parseImageFile = async (
  _uri: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  return parseImageMetadata(filename, folderPath);
};

export const parseDocument = async (
  uri: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  const docType = detectDocType(filename);
  console.log(`[Local Parser] Routing parsing for: ${filename} (type: ${docType})`);

  switch (docType) {
    case "txt": {
      const content = await readFileContent(uri, "utf8");
      return parseTxtContent(content, filename, "txt", folderPath);
    }
    case "json": {
      const content = await readFileContent(uri, "utf8");
      return parseJsonContent(content, filename, folderPath);
    }
    case "csv": {
      const content = await readFileContent(uri, "utf8");
      return parseCsvContent(content, filename, folderPath);
    }
    case "docx":
      return parseDocxFile(uri, filename, folderPath);
    case "xlsx":
      return parseXlsxFile(uri, filename, folderPath);
    case "pdf":
      return parsePdfFile(uri, filename, folderPath);
    case "image":
      return parseImageFile(uri, filename, folderPath);
    default: {
      const note = "Unsupported binary format; indexed by filename and folder path.";
      const text = `File: ${filename}. ${folderPath ? `Folder: ${folderPath}. ` : ""}${note}`;
      const { summary, tags } = generateLocalSummaryAndTags(text, filename, "other", folderPath);
      return { text, summary, tags, extractionStatus: "metadata_only", extractionNote: note };
    }
  }
};

/** Parse an in-memory Web File object directly (used by recursive folder scanning on web). */
export const parseWebFile = async (file: File, folderPath?: string): Promise<ParsedDocument> => {
  const docType = detectDocType(file.name);

  if (docType === "image") {
    return parseImageMetadata(file.name, folderPath);
  }
  if (docType === "txt") {
    return parseTxtContent(await file.text(), file.name, "txt", folderPath);
  }
  if (docType === "json") {
    return parseJsonContent(await file.text(), file.name, folderPath);
  }
  if (docType === "csv") {
    return parseCsvContent(await file.text(), file.name, folderPath);
  }
  if (docType === "docx" || docType === "xlsx" || docType === "pdf") {
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = reader.result as string;
        resolve(result.includes(",") ? result.split(",")[1] : result);
      };
      reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
      reader.readAsDataURL(file);
    });
    if (docType === "docx") return parseDocxFromBase64(base64, file.name, folderPath);
    if (docType === "xlsx") return parseXlsxFromBase64(base64, file.name, folderPath);
    return parsePdfFromBase64(base64, file.name, folderPath);
  }

  const note = "Unsupported format; indexed by filename and folder path.";
  const text = `File: ${file.name}. ${folderPath ? `Folder: ${folderPath}. ` : ""}${note}`;
  const { summary, tags } = generateLocalSummaryAndTags(text, file.name, "other", folderPath);
  return { text, summary, tags, extractionStatus: "metadata_only", extractionNote: note };
};
