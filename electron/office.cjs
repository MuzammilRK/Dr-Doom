/**
 * Local Office readers for .xlsx and .pptx files.
 *
 * These formats are ZIP archives of XML. This reader uses only Node built-ins
 * (zlib), keeps sheet, slide and row references, and never runs macros.
 */
const fs = require("fs");
const zlib = require("zlib");

const MAX_ARCHIVE = 250 * 1024 * 1024;
const MAX_XML = 32 * 1024 * 1024;

function decodeXml(text) {
  return String(text || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function stripTags(xml) {
  return decodeXml(
    String(xml || "")
      .replace(/<w:tab\b[^>]*\/>/g, "\t")
      .replace(/<w:br\b[^>]*\/>/g, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

function readZip(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length > MAX_ARCHIVE) throw new Error("File is too large to read here.");
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a ZIP-based Office file.");
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  let p = cdOffset;
  for (let i = 0; i < count && i < 6000 && p + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOff = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    entries.set(name, { method, compSize, localOff });
    p += 46 + nameLen + extraLen + commentLen;
  }
  const read = (name) => {
    const e = entries.get(name);
    if (!e) return null;
    const off = e.localOff;
    if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) return null;
    const nl = buf.readUInt16LE(off + 26);
    const el = buf.readUInt16LE(off + 28);
    const start = off + 30 + nl + el;
    const raw = buf.subarray(start, start + e.compSize);
    if (e.method === 0) return raw.subarray(0, MAX_XML).toString("utf8");
    if (e.method === 8) {
      return zlib.inflateRawSync(raw, { maxOutputLength: MAX_XML }).toString("utf8");
    }
    return null;
  };
  return { entries, read, names: () => [...entries.keys()] };
}

function colToNumber(col) {
  let n = 0;
  for (const ch of String(col).toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

function cellRef(ref) {
  const m = String(ref || "").match(/^([A-Z]+)(\d+)$/i);
  return m ? { col: colToNumber(m[1]), row: Number(m[2]) } : { col: 0, row: 0 };
}

function parseSharedStrings(zip) {
  const xml = zip.read("xl/sharedStrings.xml") || "";
  const out = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let m;
  while ((m = siRe.exec(xml))) {
    const parts = [];
    const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    let t;
    while ((t = tRe.exec(m[1]))) parts.push(decodeXml(t[1]));
    out.push(parts.join(""));
  }
  return out;
}

function parseSheet(xml, shared) {
  const rows = [];
  const widths = [];
  const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const cells = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cellRe.exec(rm[1]))) {
      const attrs = cm[1] || "";
      const body = cm[2] || "";
      const ref = (attrs.match(/\br="([^"]+)"/) || [])[1] || "";
      const type = (attrs.match(/\bt="([^"]+)"/) || [])[1] || "";
      const at = cellRef(ref);
      let value = "";
      if (type === "s") {
        const idx = Number(stripTags((body.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || ""));
        value = shared[idx] !== undefined ? shared[idx] : "";
      } else if (type === "inlineStr") {
        const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
        let t;
        const parts = [];
        while ((t = tRe.exec(body))) parts.push(decodeXml(t[1]));
        value = parts.join("");
      } else if (type === "b") {
        value = stripTags((body.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || "") === "1" ? "TRUE" : "FALSE";
      } else {
        value = stripTags((body.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || "");
      }
      const col = at.col > 0 ? at.col : cells.length + 1;
      cells[col - 1] = value;
      if (col > widths.length) widths.length = col;
    }
    rows.push(Array.from({ length: widths.length }, (_, i) => (cells[i] === undefined ? "" : cells[i])));
  }
  return rows.map((r) => Array.from({ length: widths.length }, (_, i) => (r[i] === undefined ? "" : r[i])));
}

function rowsToText(rows) {
  const lines = [];
  rows.forEach((row, i) => {
    const cells = row.map((c) => String(c == null ? "" : c).replace(/\s+/g, " ").trim());
    while (cells.length && !cells[cells.length - 1]) cells.pop();
    if (!cells.length) return;
    lines.push(`${i + 1}: ${cells.join(" | ")}`);
  });
  return lines.join("\n");
}

async function extractXlsx(filePath, name) {
  const zip = readZip(filePath);
  const shared = parseSharedStrings(zip);
  const wb = zip.read("xl/workbook.xml") || "";
  const rels = zip.read("xl/_rels/workbook.xml.rels") || "";
  const relMap = new Map();
  const relRe = /<Relationship\b[^>]*>/g;
  let rm;
  while ((rm = relRe.exec(rels))) {
    const id = (rm[0].match(/\bId="([^"]+)"/) || [])[1];
    const target = (rm[0].match(/\bTarget="([^"]+)"/) || [])[1];
    if (id && target) relMap.set(id, target.replace(/^\/?xl\//i, ""));
  }
  const sheets = [];
  const sheetRe = /<sheet\b[^>]*>/g;
  let sm;
  while ((sm = sheetRe.exec(wb))) {
    const title = decodeXml((sm[0].match(/\bname="([^"]+)"/) || [])[1] || `Sheet ${sheets.length + 1}`);
    const rid = (sm[0].match(/\br:id="([^"]+)"/) || [])[1] || "";
    const target = relMap.get(rid) || `worksheets/sheet${sheets.length + 1}.xml`;
    const xml = zip.read(`xl/${target}`) || zip.read(target);
    if (!xml) continue;
    const rows = parseSheet(xml, shared);
    sheets.push({ name: title, rows, text: rowsToText(rows) });
  }
  const text = sheets
    .map((s) => `Sheet: ${s.name}\n${s.text}`)
    .filter((s) => s.trim().length > 0)
    .join("\n\n");
  return {
    name,
    kind: "xlsx",
    text,
    sheets: sheets.map((s) => ({ name: s.name, rows: s.rows.length, text: s.text })),
    pages: [],
    note: sheets.length ? `Read ${sheets.length} sheet(s) with cell values.` : "No readable sheets were found in this workbook.",
  };
}

function slideOrder(zip) {
  const pres = zip.read("ppt/presentation.xml") || "";
  const rels = zip.read("ppt/_rels/presentation.xml.rels") || "";
  const relMap = new Map();
  const relRe = /<Relationship\b[^>]*>/g;
  let m;
  while ((m = relRe.exec(rels))) {
    const id = (m[0].match(/\bId="([^"]+)"/) || [])[1];
    const target = (m[0].match(/\bTarget="([^"]+)"/) || [])[1];
    if (id && target) relMap.set(id, target.replace(/^\/?ppt\//i, "").replace(/^slides\//, ""));
  }
  const order = [];
  const idRe = /<p:sldId\b[^>]*>/g;
  while ((m = idRe.exec(pres))) {
    const rid = (m[0].match(/\br:id="([^"]+)"/) || [])[1];
    const target = rid ? relMap.get(rid) : "";
    if (target) order.push(target.replace(/^.*\//, "").replace(/\.xml$/i, ""));
  }
  if (order.length) return order;
  return zip
    .names()
    .map((n) => (n.match(/^ppt\/slides\/slide(\d+)\.xml$/) || [])[1])
    .filter(Boolean)
    .sort((a, b) => Number(a) - Number(b))
    .map((n) => `slide${n}`);
}

async function extractPptx(filePath, name) {
  const zip = readZip(filePath);
  const ids = slideOrder(zip);
  const slides = [];
  for (let i = 0; i < ids.length; i++) {
    const xml = zip.read(`ppt/slides/${ids[i]}.xml`);
    if (!xml) continue;
    const lines = [];
    const pRe = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g;
    let pm;
    while ((pm = pRe.exec(xml))) {
      const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
      let t;
      const parts = [];
      while ((t = tRe.exec(pm[1]))) parts.push(decodeXml(t[1]));
      const line = parts.join("").trim();
      if (line) lines.push(line);
    }
    let notes = "";
    const nXml = zip.read(`ppt/notesSlides/notesSlide${ids[i].replace(/\D/g, "")}.xml`) || "";
    if (nXml) {
      const tRe = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/g;
      let t;
      const parts = [];
      while ((t = tRe.exec(nXml))) parts.push(decodeXml(t[1]));
      notes = parts.join(" ").replace(/\s+/g, " ").trim();
    }
    slides.push({ slide: i + 1, text: lines.join("\n"), notes });
  }
  const text = slides
    .map((s) => `Slide ${s.slide}:\n${s.text}${s.notes ? `\nNotes: ${s.notes}` : ""}`)
    .join("\n\n");
  return {
    name,
    kind: "pptx",
    text,
    slides,
    pages: slides.map((s) => ({ page: s.slide, text: `${s.text}${s.notes ? `\nNotes: ${s.notes}` : ""}` })),
    pageCount: slides.length,
    note: slides.length ? `Read ${slides.length} slide(s) including speaker notes.` : "No readable slides were found.",
  };
}

module.exports = { extractXlsx, extractPptx, readZip, decodeXml, stripTags };
