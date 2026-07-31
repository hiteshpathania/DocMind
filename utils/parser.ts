import JSZip from "jszip";
import { parseMultimodalDocument, analyzeTextDocument } from "./gemini";
import { readFileContent } from "./storage";

export interface ParsedDocument {
  text: string;
  summary: string;
  tags: string[];
}

export const parseTxtFile = async (uri: string, filename: string): Promise<ParsedDocument> => {
  console.log(`[Parser] Parsing TXT file: ${filename}...`);
  const content = await readFileContent(uri, "utf8");
  const text = content || "";
  console.log(`[Parser] TXT parse successful. Character length: ${text.length}`);
  const analysis = await analyzeTextDocument(text, filename);
  return {
    text,
    summary: analysis.summary,
    tags: analysis.tags,
  };
};

export const parseDocxFile = async (uri: string, filename: string): Promise<ParsedDocument> => {
  console.log(`[Parser] Parsing DOCX file: ${filename}...`);
  const base64 = await readFileContent(uri, "base64");
  
  console.log(`[Parser] Loading zip from base64...`);
  const zip = await JSZip.loadAsync(base64, { base64: true });
  const docXml = await zip.file("word/document.xml")?.async("string");
  if (!docXml) {
    throw new Error("Invalid DOCX: missing word/document.xml");
  }

  console.log(`[Parser] Extracting XML text nodes from word/document.xml...`);
  const matches = docXml.match(/<w:t[^>]*>(.*?)<\/w:t>/g);
  const text = matches ? matches.map(val => val.replace(/<w:t[^>]*>|<\/w:t>/g, "")).join(" ") : "";
  console.log(`[Parser] DOCX parse successful. Word content character length: ${text.length}`);

  const analysis = await analyzeTextDocument(text, filename);
  return {
    text,
    summary: analysis.summary,
    tags: analysis.tags,
  };
};

export const parsePdfFile = async (uri: string, filename: string): Promise<ParsedDocument> => {
  console.log(`[Parser] Parsing PDF file (using Gemini fallback): ${filename}...`);
  const base64 = await readFileContent(uri, "base64");
  console.log(`[Parser] Read base64. Sending multimodal PDF payload to Gemini...`);
  const result = await parseMultimodalDocument(base64, "application/pdf", filename);
  console.log(`[Parser] PDF parsed by Gemini successfully. Text content length: ${result.text.length}`);
  return result;
};

export const parseImageFile = async (uri: string, filename: string): Promise<ParsedDocument> => {
  console.log(`[Parser] Parsing Image file (using Gemini OCR): ${filename}...`);
  const base64 = await readFileContent(uri, "base64");
  
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  const mimeType = ext === "png" ? "image/png" : "image/jpeg";
  
  console.log(`[Parser] Read base64. Sending image multimodal payload to Gemini...`);
  const result = await parseMultimodalDocument(base64, mimeType, filename);
  console.log(`[Parser] Image parsed by Gemini successfully. Text content length: ${result.text.length}`);
  return result;
};

export const parseDocument = async (uri: string, filename: string): Promise<ParsedDocument> => {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  console.log(`[Parser] Routing parsing for filename: ${filename}, detected extension: ${ext}`);
  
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
      console.warn(`[Parser] Unsupported extension: ${ext}, defaulting to TXT parser.`);
      return parseTxtFile(uri, filename);
  }
};
