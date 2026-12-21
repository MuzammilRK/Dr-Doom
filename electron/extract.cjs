const fs = require("fs");
const path = require("path");
const { recognizeImage } = require("./ocr.cjs");

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff", ".gif"];
// OCR is slow on big files, so we cap the number of scanned pages per file.
const MAX_OCR_PAGES = 40;
const MIN_PAGE_TEXT = 25;

function cleanText(raw) {
  return String(raw || "")
    .replace(/\s+/g, " ")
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

async function extractPdf(filePath, name, onProgress) {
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
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      let page;
      try {
        page = await pdf.getPage(n);
        const content = await page.getTextContent();
        let text = cleanText(content.items.map((item) => item.str || "").join(" "));
        if (text.length < MIN_PAGE_TEXT) {
          // No useful text layer: this is a scanned page, so read the pixels.
          if (ocrPages < MAX_OCR_PAGES) {
            try {
              const ocr = await ocrPdfPage(page, n, onProgress);
              if (ocr.text && ocr.text.length > text.length) {
                text = cleanText(ocr.text);
                ocrPages += 1;
                pages.push({ page: n, text, ocr: true, confidence: ocr.confidence });
              }
            } catch {
              // Keep whatever the text layer had.
            }
          } else {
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
  if (!pages.length) noteParts.push("This PDF has no readable text, even with OCR.");
  if (ocrPages) noteParts.push(`OCR read ${ocrPages} scanned page(s) on this computer.`);
  if (ocrSkipped) noteParts.push(`${ocrSkipped} scanned page(s) were skipped because the file is long.`);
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
      return await extractPdf(filePath, name, options.onProgress);
    } catch (err) {
      return { name, kind: "pdf", text: "", pages: [], error: `Could not read PDF: ${err.message}` };
    }
  }
  if (IMAGE_EXTS.includes(ext)) {
    return extractImage(filePath, name, ext);
  }
  if (ext === ".docx" || ext === ".doc") {
    try {
      const mammoth = require("mammoth");
      const result = await mammoth.extractRawText({ path: filePath });
      return { name, kind: "docx", text: String(result.value || ""), pages: [] };
    } catch (err) {
      return { name, kind: "docx", text: "", pages: [], error: `Could not read document: ${err.message}` };
    }
  }
  if (["txt", "md", "json", "csv", "html", "js", "ts", "py"].includes(ext.replace(".", ""))) {
    const text = fs.readFileSync(filePath, "utf8");
    return { name, kind: "text", text, pages: [] };
  }
  return { name, kind: ext.replace(".", "") || "file", text: "", pages: [], note: "No text extraction for this file type." };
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

module.exports = { extractFromFile, pickSentences, findTopics, IMAGE_EXTS };
