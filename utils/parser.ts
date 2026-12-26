import JSZip from "jszip";
import { GROQ_API_KEY } from "@/constants/config";
import { DocumentType, ExtractionStatus } from "@/constants/types";
import { readFileContent } from "./storage";

export interface ParsedDocument {
  text: string;
  summary: string;
  tags: string[];
  extractionStatus: ExtractionStatus;
  extractionNote?: string;
}

const GROQ_VISION_MODEL = "meta-llama/llama-4-scout-17b-16e-instruct";
const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";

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
  "metadata", "extracted", "image", "upload", "uploads", "local", "true", "false",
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
    .replace(/\\b/g, "")
    .replace(/\\f/g, " ")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\")
    .replace(/\\([0-7]{1,3})/g, (_, oct) => {
      const code = parseInt(oct, 8);
      return code >= 32 && code <= 126 ? String.fromCharCode(code) : " ";
    });
};

const decodePdfHexString = (hex: string): string => {
  const clean = hex.replace(/[^0-9a-fA-F]/g, "");
  if (clean.length < 2) return "";

  // UTF-16BE BOM: FEFF
  if (clean.toUpperCase().startsWith("FEFF") && clean.length >= 8) {
    let out = "";
    for (let i = 4; i + 3 < clean.length; i += 4) {
      const code = parseInt(clean.slice(i, i + 4), 16);
      if (code >= 32 && code <= 0xffff) {
        out += String.fromCharCode(code);
      }
    }
    return out;
  }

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

const base64ToUint8Array = (base64: string): Uint8Array => {
  const clean = base64.replace(/\s+/g, "");
  if (typeof atob === "function") {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(clean, "base64"));
  }
  return new Uint8Array(0);
};

const uint8ArrayToLatin1 = (bytes: Uint8Array): string => {
  // Process in chunks to avoid call-stack limits on large streams
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return parts.join("");
};

const extractTextOperatorsFromStream = (content: string): string[] => {
  const textBlocks: string[] = [];
  const btMatches = content.match(/\bBT\b[\s\S]*?\bET\b/g);
  if (!btMatches) return textBlocks;

  for (const block of btMatches) {
    const tjMatches = block.match(/\((?:\\.|[^\\()])*\)\s*(?:Tj|'|")/g);
    if (tjMatches) {
      for (const tj of tjMatches) {
        const raw = tj.replace(/^\(|\)\s*(?:Tj|'|")$/g, "");
        const decoded = decodePdfEscapes(raw).trim();
        if (decoded) textBlocks.push(decoded);
      }
    }

    const hexTjMatches = block.match(/<[0-9a-fA-F\s]+>\s*(?:Tj|'|")/g);
    if (hexTjMatches) {
      for (const htj of hexTjMatches) {
        const decoded = decodePdfHexString(htj).trim();
        if (decoded) textBlocks.push(decoded);
      }
    }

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
  return textBlocks;
};

const inflatePdfBytes = async (compressed: Uint8Array): Promise<string | null> => {
  if (typeof DecompressionStream === "undefined") return null;
  for (const format of ["deflate", "deflate-raw"] as const) {
    try {
      const ds = new DecompressionStream(format);
      const stream = new Blob([compressed as unknown as BlobPart]).stream().pipeThrough(ds);
      const buf = await new Response(stream).arrayBuffer();
      return uint8ArrayToLatin1(new Uint8Array(buf));
    } catch {
      // Try next zlib framing format
    }
  }
  return null;
};

export const extractPdfTextFromBase64 = (
  base64: string
): { text: string; compressedStreams: number } => {
  try {
    const bytes = base64ToUint8Array(base64);
    const binary = uint8ArrayToLatin1(bytes);
    const compressedStreams = (binary.match(/\/FlateDecode\b/g) || []).length;
    const textBlocks = extractTextOperatorsFromStream(binary);
    const result = textBlocks.join(" ").replace(/\s+/g, " ").trim();
    return { text: result, compressedStreams };
  } catch (e) {
    console.warn("[Local Parser] PDF stream extraction warning:", e);
    return { text: "", compressedStreams: 0 };
  }
};

export const extractPdfTextFromBase64Async = async (
  base64: string
): Promise<{ text: string; compressedStreams: number; decompressedStreams: number }> => {
  try {
    const bytes = base64ToUint8Array(base64);
    const binary = uint8ArrayToLatin1(bytes);
    const compressedStreams = (binary.match(/\/FlateDecode\b/g) || []).length;
    const blocks = extractTextOperatorsFromStream(binary);
    let decompressedStreams = 0;

    // Decompress FlateDecode content streams using native browser/runtime DecompressionStream
    if (compressedStreams > 0 && typeof DecompressionStream !== "undefined") {
      const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n/g;
      let match: RegExpExecArray | null;
      while ((match = streamRegex.exec(binary)) !== null) {
        const dict = match[1] || "";
        if (!/\/FlateDecode\b/.test(dict)) continue;

        const dataStart = match.index + match[0].length;
        const endIdx = binary.indexOf("endstream", dataStart);
        if (endIdx === -1) continue;

        let dataEnd = endIdx;
        if (dataEnd > dataStart && binary[dataEnd - 1] === "\n") dataEnd--;
        if (dataEnd > dataStart && binary[dataEnd - 1] === "\r") dataEnd--;
        if (dataEnd <= dataStart) continue;

        const inflated = await inflatePdfBytes(bytes.subarray(dataStart, dataEnd));
        if (inflated) {
          decompressedStreams++;
          const streamTexts = extractTextOperatorsFromStream(inflated);
          if (streamTexts.length > 0) {
            blocks.push(...streamTexts);
          }
        }
      }
    }

    const result = blocks.join(" ").replace(/\s+/g, " ").trim();
    return { text: result, compressedStreams, decompressedStreams };
  } catch (e) {
    console.warn("[Local Parser] Async PDF extraction warning:", e);
    return { text: "", compressedStreams: 0, decompressedStreams: 0 };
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
      ? cleanText.slice(0, 220) + (cleanText.length > 220 ? "..." : "")
      : `${docType.toUpperCase()} file: ${filename}.`;

  const words = cleanText
    .toLowerCase()
    .replace(/[^a-z0-9\s_-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !TAG_STOP_WORDS.has(w) && (!/^\d+$/.test(w) || w.length === 4));

  const freq: Record<string, number> = {};
  for (const w of words) {
    freq[w] = (freq[w] || 0) + 1;
  }
  for (let i = 0; i < words.length - 1; i++) {
    const bg = `${words[i]} ${words[i + 1]}`;
    freq[bg] = (freq[bg] || 0) + 0.6;
  }

  const sortedWords = Object.keys(freq).sort((a, b) => freq[b] - freq[a]);
  const autoTags = sortedWords.slice(0, 12);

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
    new Set([docType, ext, ...nameTokens.slice(0, 3), ...folderTokens.slice(-3), ...autoTags])
  ).slice(0, 20);

  return { summary, tags };
};

export const parseTxtContent = (
  content: string,
  filename: string,
  docType: DocumentType = "txt",
  folderPath?: string
): ParsedDocument => {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  let processed = content || "";
  if (["html", "htm", "xml"].includes(ext)) {
    processed = processed
      .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " ");
    processed = decodeXmlEntities(processed).replace(/\s+/g, " ");
  }
  const trimmed = processed.trim();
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
  const previewText = lines.slice(0, 1000).join("\n");
  const { summary, tags } = generateLocalSummaryAndTags(previewText, filename, "csv", folderPath);
  return {
    text: previewText,
    summary: `${lines.length} rows — ${summary}`,
    tags,
    extractionStatus: lines.length > 1000 ? "partial" : "extracted",
    extractionNote: lines.length > 1000 ? `Indexed first 1000 of ${lines.length} rows.` : undefined,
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
      for (const row of rows.slice(0, 500)) {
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
      ? "PDF uses compressed streams. Start backend server (pypdf) for full text extraction."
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

export const parsePdfFromBase64Async = async (
  base64: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  const { text: extracted, compressedStreams, decompressedStreams } =
    await extractPdfTextFromBase64Async(base64);

  if (extracted.trim().length > 0) {
    const { summary, tags } = generateLocalSummaryAndTags(extracted, filename, "pdf", folderPath);
    const partial = compressedStreams > decompressedStreams;
    return {
      text: extracted,
      summary,
      tags,
      extractionStatus: partial ? "partial" : "extracted",
      extractionNote: partial
        ? "Some compressed PDF streams could not be decoded locally; backend pypdf provides complete extraction."
        : undefined,
    };
  }

  return parsePdfFromBase64(base64, filename, folderPath);
};

const runGroqImageOcr = async (base64: string, filename: string): Promise<string | null> => {
  if (!GROQ_API_KEY || !base64 || base64.length > 6 * 1024 * 1024) return null;
  const ext = filename.split(".").pop()?.toLowerCase() || "jpeg";
  const mime =
    ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "gif" ? "image/gif" : "image/jpeg";

  try {
    const response = await fetch(GROQ_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${GROQ_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: GROQ_VISION_MODEL,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text:
                  "Extract ALL readable text verbatim from this document image (headings, tables, IDs, dates, amounts, names). " +
                  "If there is little text, also provide a 1-line summary of what the image shows. Return plain text only.\n" +
                  `Filename: ${filename}`,
              },
              {
                type: "image_url",
                image_url: { url: `data:${mime};base64,${base64}` },
              },
            ],
          },
        ],
        temperature: 0,
        max_tokens: 1500,
      }),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const text = (data?.choices?.[0]?.message?.content || "").trim();
    return text || null;
  } catch {
    return null;
  }
};

export const parseImageMetadata = (filename: string, folderPath?: string): ParsedDocument => {
  const note = "Image OCR requires backend Vision OCR or GROQ_API_KEY; indexed by filename and folder path.";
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

export const parseImageFromBase64 = async (
  base64: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  const ocrText = await runGroqImageOcr(base64, filename);
  if (ocrText) {
    const { summary, tags } = generateLocalSummaryAndTags(ocrText, filename, "image", folderPath);
    return {
      text: ocrText,
      summary,
      tags,
      extractionStatus: "extracted",
    };
  }
  return parseImageMetadata(filename, folderPath);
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
    return await parsePdfFromBase64Async(base64, filename, folderPath);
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
  uri: string,
  filename: string,
  folderPath?: string
): Promise<ParsedDocument> => {
  if (GROQ_API_KEY && uri) {
    try {
      const base64 = await readFileContent(uri, "base64");
      return await parseImageFromBase64(base64, filename, folderPath);
    } catch {
      // Fallback to metadata below
    }
  }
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

  if (docType === "txt") {
    return parseTxtContent(await file.text(), file.name, "txt", folderPath);
  }
  if (docType === "json") {
    return parseJsonContent(await file.text(), file.name, folderPath);
  }
  if (docType === "csv") {
    return parseCsvContent(await file.text(), file.name, folderPath);
  }
  if (docType === "docx" || docType === "xlsx" || docType === "pdf" || docType === "image") {
    if (docType === "image" && !GROQ_API_KEY) {
      return parseImageMetadata(file.name, folderPath);
    }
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
    if (docType === "image") return parseImageFromBase64(base64, file.name, folderPath);
    return await parsePdfFromBase64Async(base64, file.name, folderPath);
  }

  const note = "Unsupported format; indexed by filename and folder path.";
  const text = `File: ${file.name}. ${folderPath ? `Folder: ${folderPath}. ` : ""}${note}`;
  const { summary, tags } = generateLocalSummaryAndTags(text, file.name, "other", folderPath);
  return { text, summary, tags, extractionStatus: "metadata_only", extractionNote: note };
};
