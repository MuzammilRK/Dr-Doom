const fs = require("fs");
const path = require("path");
const { recognizeImage } = require("./ocr.cjs");

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".gif"];
// OCR is slow on big files, so we cap the number of scanned pages per file.
const MAX_OCR_PAGES = 40;
const MIN_PAGE_TEXT = 25;
const TEXT_EXTS = new Set([
  "txt", "md", "markdown", "json", "csv", "tsv", "html", "htm", "xml", "log", "js", "mjs", "cjs", "ts", "tsx", "jsx",
  "py", "c", "cpp", "h", "hpp", "java", "cs", "go", "rs", "sql", "yml", "yaml", "ini", "cfg", "conf", "toml", "sh",
  "bat", "ps1", "css", "scss", "vue", "svelte", "rb", "php", "swift", "kt", "rtf",
]);

function cleanText(raw) {
  return String(raw || "")
    .replace(/\s+/g, " ")
    .trim();
}

function htmlToText(html) {
  return String(html || "")
    .replace(/<(script|style|noscript|template|svg)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|section|article|h[1-6]|li|tr|br)\s*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();
}

async function ocrPdfPage(page, pageNumber, onProgress) {
  const { createCanvas } = require("@napi-rs/canvas");
  const base = page.getViewport({ scale: 1 });
  const scale = Math.max(1.5, Math.min(2.5, 1800 / base.width));
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  if (onProgress) onProgress(pageNumber);
  const result = await recognizeImage(canvas.toBuffer("image/png"));
  canvas.width = 0;
  canvas.height = 0;
  return result;
}

async function extractPdf(filePath, name, onProgress, options = {}) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const data = new Uint8Array(fs.readFileSync(filePath));
  const pdf = await pdfjs.getDocument({
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: true,
    disableFontFace: true,
  }).promise;
  const pages = [];
  let ocrPages = 0;
  let ocrSkipped = 0;
  const allowOcr = options.ocr !== false;
  const maxPages = Math.max(1, Math.min(2000, Number(options.maxPages) || 600));
  try {
    const total = Math.min(pdf.numPages, maxPages);
    for (let n = 1; n <= total; n++) {
      let page;
      try {
        page = await pdf.getPage(n);
        const content = await page.getTextContent();
        let text = cleanText(content.items.map((item) => item.str || "").join(" "));
        if (text.length < MIN_PAGE_TEXT) {
          if (allowOcr && ocrPages < MAX_OCR_PAGES) {
            try {
              const ocr = await ocrPdfPage(page, n, onProgress);
              if (ocr.text && ocr.text.length > text.length) {
                text = cleanText(ocr.text);
                ocrPages += 1;
                pages.push({ page: n, text, ocr: true, confidence: ocr.confidence });
              }
            } catch {
              /* Keep whatever the text layer had. */
            }
          } else if (allowOcr) {
            ocrSkipped += 1;
          }
        }
        if (text && !pages.some((p) => p.page === n)) pages.push({ page: n, text, ocr: false });
        page.cleanup();
      } catch {
        if (page) page.cleanup();
      }
    }
  } finally {
    await pdf.destroy();
  }

  const noteParts = [];
  if (!pages.length) noteParts.push(allowOcr ? "This PDF has no readable text, even with OCR." : "This PDF has no text layer on its first pages.");
  if (ocrPages) noteParts.push(`OCR read ${ocrPages} scanned page(s) on this computer.`);
  if (ocrSkipped) noteParts.push(`${ocrSkipped} scanned page(s) were skipped in indexing mode.`);
  if (pdf.numPages > maxPages) noteParts.push(`Only the first ${maxPages} of ${pdf.numPages} pages were read.`);
  return {
    name,
    kind: "pdf",
    text: pages.map((p) => p.text).join("\n\n"),
    pages,
    pageCount: pdf.numPages,
    ocr: ocrPages > 0,
    ocrPages,
    note: noteParts.length ? noteParts.join(" ") : undefined,
  };
}

async function extractImage(filePath, name, ext) {
  try {
    const result = await recognizeImage(filePath);
    const text = cleanText(result.text);
    return {
      name,
      kind: "image",
      text,
      pages: text ? [{ page: 1, text, ocr: true, confidence: result.confidence }] : [],
      pageCount: 1,
      ocr: Boolean(text),
      ocrPages: text ? 1 : 0,
      note: text ? "Text was read from this image with OCR on this computer." : "This image has no readable text.",
    };
  } catch (err) {
    return { name, kind: "image", text: "", pages: [], pageCount: 1, error: `Could not read image: ${err.message}` };
  }
}

async function extractFromFile(filePath, options = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const name = path.basename(filePath);
  if (ext === ".pdf") {
    try {
      return await extractPdf(filePath, name, options.onProgress, options);
    } catch (err) {
      return { name, kind: "pdf", text: "", pages: [], error: `Could not read PDF: ${err.message}` };
    }
  }
  if (IMAGE_EXTS.includes(ext)) {
    if (options.ocr === false) return { name, kind: "image", text: "", pages: [], note: "Image text needs OCR." };
    return extractImage(filePath, name, ext);
  }
  if (ext === ".docx" || ext === ".doc") {
    try {
      const mammoth = require("mammoth");
      const result = await mammoth.extractRawText({ path: filePath });
      return { name, kind: "docx", text: String(result.value || ""), pages: [], note: ext === ".doc" ? "Read with the Word-compatible reader." : undefined };
    } catch (err) {
      return {
        name,
        kind: "docx",
        text: "",
        pages: [],
        error: ext === ".doc" ? "Old .doc files cannot be read here. Open it in Word and save it as .docx, or use a .txt copy." : `Could not read document: ${err.message}`,
      };
    }
  }
  if (ext === ".xlsx" || ext === ".xlsm") {
    try {
      const office = require("./office.cjs");
      return await office.extractXlsx(filePath, name);
    } catch (err) {
      return { name, kind: "xlsx", text: "", pages: [], error: `Could not read spreadsheet: ${err.message}` };
    }
  }
  if (ext === ".xls") {
    return { name, kind: "xls", text: "", pages: [], error: "Old .xls files need Excel. Open it and save as .xlsx, or export to .csv." };
  }
  if (ext === ".pptx") {
    try {
      const office = require("./office.cjs");
      return await office.extractPptx(filePath, name);
    } catch (err) {
      return { name, kind: "pptx", text: "", pages: [], error: `Could not read presentation: ${err.message}` };
    }
  }
  if (ext === ".ppt") {
    return { name, kind: "ppt", text: "", pages: [], error: "Old .ppt files need PowerPoint. Open it and save as .pptx." };
  }
  if (ext === ".zip") {
    try {
      const office = require("./office.cjs");
      const zip = office.readZip(filePath);
      const names = zip.names().slice(0, 300);
      return {
        name,
        kind: "zip",
        text: names.join("\n"),
        pages: [],
        note: `This ZIP holds ${zip.entries.size} entries. Listed the first ${names.length}.`,
      };
    } catch (err) {
      return { name, kind: "zip", text: "", pages: [], error: `Could not list ZIP: ${err.message}` };
    }
  }
  const bare = ext.replace(".", "");
  if (TEXT_EXTS.has(bare)) {
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      const text = bare === "html" || bare === "htm" ? htmlToText(raw) : raw;
      return { name, kind: bare === "html" || bare === "htm" ? "html" : "text", text, pages: [] };
    } catch (err) {
      return { name, kind: "text", text: "", pages: [], error: `Could not read file: ${err.message}` };
    }
  }
  return { name, kind: bare || "file", text: "", pages: [], note: "No text extraction for this file type." };
}

function pickSentences(text, count = 8) {
  const clean = String(text || "")
    .replace(/\s+/g, " ")
    .replace(/([.!?])\s+/g, "$1\n")
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s.length > 25);
  return clean.slice(0, count);
}

function findTopics(text, max = 8) {
  const lines = String(text || "")
    .split(/\n+/)
    .map((l) => l.trim())
    .filter((l) => l.length > 12 && l.length < 90);
  const seen = new Set();
  const topics = [];
  for (const line of lines) {
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const words = line.split(/\s+/).length;
    if (words <= 10) topics.push(line.replace(/[.:]$/, ""));
    if (topics.length >= max) break;
  }
  return topics;
}

module.exports = { extractFromFile, pickSentences, findTopics, IMAGE_EXTS, htmlToText };
