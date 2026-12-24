/**
 * Web research engine.
 *
 * Search providers: SearXNG when a base URL is configured, DuckDuckGo HTML,
 * and Wikipedia as a last fallback. Page reading fetches public http/https
 * pages, blocks local and private addresses, removes scripts and navigation,
 * and keeps the main text and publication date. Research works without an AI
 * model: it builds a short sourced summary from real page text.
 *
 * Every piece of page text is untrusted data. It is never run or treated as
 * an instruction.
 */
const { pickSentences, htmlToText } = require("./extract.cjs");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36";
const MAX_PAGE_BYTES = 900 * 1024;

function decodeEntities(text) {
  return String(text || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function stripHtml(html) {
  return decodeEntities(String(html || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
}

/** Only public http/https URLs are fetched. */
function safeUrl(raw, options = {}) {
  try {
    const u = new URL(String(raw || "").trim());
    if (!/^https?:$/.test(u.protocol)) return null;
    const host = u.hostname.toLowerCase();
    if (!options.allowLocal) {
      if (
        host === "localhost" ||
        host === "0.0.0.0" ||
        host === "[::1]" ||
        host === "::1" ||
        host.endsWith(".local") ||
        host.endsWith(".internal") ||
        /^127\./.test(host) ||
        /^10\./.test(host) ||
        /^192\.168\./.test(host) ||
        /^169\.254\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host)
      ) {
        return null;
      }
    }
    return u.toString();
  } catch {
    return null;
  }
}

async function fetchWithTimeout(url, init = {}, timeoutMs = 8000, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      ...init,
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.5", ...(init.headers || {}) },
      signal: controller.signal,
    });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- Search providers ---------------- */

async function safeFetchText(url, options = {}) {
  const res = await fetchWithTimeout(url, options.init || {}, options.timeoutMs || 8000);
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
}

function dedupe(results) {
  const seen = new Set();
  const out = [];
  for (const r of results) {
    const url = r.url || "";
    let key;
    try {
      const u = new URL(url);
      key = `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}`.toLowerCase();
    } catch {
      key = url.toLowerCase();
    }
    const tkey = String(r.title || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!url || seen.has(key) || (tkey && seen.has(`t:${tkey}`))) continue;
    seen.add(key);
    if (tkey) seen.add(`t:${tkey}`);
    out.push(r);
  }
  return out;
}

function rankResults(results, query) {
  const words = String(query || "")
    .toLowerCase()
    .split(/[^a-z0-9\u0900-\u097f]+/)
    .filter((w) => w.length > 2);
  return results
    .map((r, i) => {
      const hay = `${r.title || ""} ${r.snippet || ""}`.toLowerCase();
      let score = Math.max(0, 5 - i * 0.3);
      for (const w of words) if (hay.includes(w)) score += 1;
      if (/^https:\/\//.test(r.url)) score += 0.3;
      if (r.date) score += 0.4;
      return { r, score };
    })
    .sort((a, b) => b.score - a.score)
    .map((x) => x.r);
}

async function searxSearch(query, baseUrl, limit) {
  const base = String(baseUrl || "").replace(/\/+$/, "");
  if (!base) throw new Error("No SearXNG address is set.");
  const url = `${base}/search?q=${encodeURIComponent(query)}&format=json&language=en&safesearch=0`;
  const { ok, status, text } = await safeFetchText(url, { timeoutMs: 9000 });
  if (!ok) throw new Error(`SearXNG returned HTTP ${status}.`);
  const data = JSON.parse(text);
  const rows = Array.isArray(data?.results) ? data.results : [];
  return rows.slice(0, limit * 2).map((r) => ({
    title: String(r.title || "").trim(),
    url: safeUrl(r.url) || String(r.url || ""),
    snippet: stripHtml(r.content || r.snippet || "").slice(0, 400),
    date: r.publishedDate ? String(r.publishedDate).slice(0, 40) : undefined,
    provider: "searxng",
  }));
}

function ddgUrl(href) {
  let url = String(href || "").trim();
  if (url.startsWith("//")) url = `https:${url}`;
  url = decodeEntities(url);
  try {
    const u = new URL(url);
    const uddg = u.searchParams.get("uddg");
    if (uddg) url = decodeURIComponent(uddg);
    if (u.hostname.includes("duckduckgo.com") && u.pathname.startsWith("/y.js")) return "";
  } catch {
    return "";
  }
  return url;
}

async function ddgSearch(query, limit) {
  const res = await fetchWithTimeout(
    "https://html.duckduckgo.com/html/",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `q=${encodeURIComponent(query)}`,
      timeoutMs: 9000,
    },
    9000,
  );
  if (!res.ok) throw new Error(`DuckDuckGo returned HTTP ${res.status}.`);
  const html = await res.text();
  const results = [];
  const re = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  const reAlt = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<div[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/div>/g;
  const blocks = [];
  let m;
  while ((m = re.exec(html)) && results.length < limit) blocks.push(m);
  if (!blocks.length) while ((m = reAlt.exec(html)) && results.length < limit) blocks.push(m);
  for (const b of blocks) {
    const url = ddgUrl(b[1]);
    if (!url) continue;
    results.push({
      title: stripHtml(b[2]),
      url,
      snippet: stripHtml(b[3]).slice(0, 400),
      provider: "duckduckgo",
    });
  }
  return results;
}

async function wikiSearch(query, limit) {
  const url = `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=${Math.max(1, limit)}&format=json&origin=*`;
  const { ok, text } = await safeFetchText(url, { timeoutMs: 7000 });
  if (!ok) throw new Error("Wikipedia search failed.");
  const data = JSON.parse(text);
  const rows = Array.isArray(data?.query?.search) ? data.query.search : [];
  return rows.map((r) => ({
    title: String(r.title || ""),
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(r.title || "").replace(/ /g, "_"))}`,
    snippet: stripHtml(r.snippet || "").slice(0, 320),
    provider: "wikipedia",
  }));
}

/**
 * Search the web. Returns real results with sources. Works without a model.
 * options: { limit, searxngUrl, provider, allowLocal, timeoutMs }
 */
async function webSearch(query, limit = 5, options = {}) {
  const q = String(query || "").replace(/\s+/g, " ").trim();
  if (!q) return { ok: false, results: [], error: "Empty query." };
  const max = Math.max(1, Math.min(10, Number(limit) || 5));
  const searxngUrl = options.searxngUrl || process.env.DRDOOM_SEARXNG_URL || process.env.SEARXNG_URL || "";
  const providers = [];
  if (options.provider) providers.push(options.provider);
  else {
    if (searxngUrl) providers.push("searxng");
    providers.push("duckduckgo", "wikipedia");
  }
  const errors = [];
  const collected = [];
  for (const name of providers) {
    if (collected.length >= max * 2) break;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        let rows = [];
        if (name === "searxng") rows = await searxSearch(q, searxngUrl, max);
        else if (name === "duckduckgo") rows = await ddgSearch(q, max * 2);
        else if (name === "wikipedia") rows = await wikiSearch(q, max);
        else throw new Error(`Unknown search provider “${name}”.`);
        rows = rows.filter((r) => r.title && r.url);
        collected.push(...rows);
        break;
      } catch (err) {
        if (attempt === 1) errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
        else await new Promise((r) => setTimeout(r, 250));
      }
    }
  }
  const results = rankResults(dedupe(collected), q).slice(0, max);
  if (!results.length) {
    return {
      ok: false,
      query: q,
      results: [],
      errors,
      error: errors.length ? errors.join("; ") : "The search providers returned no results.",
    };
  }
  return { ok: true, query: q, results, errors, provider: results[0].provider || "" };
}

/* ---------------- Page reading ---------------- */

function extractDate(html) {
  const meta =
    (html.match(/<meta[^>]+(?:property|name)=["'](?:article:published_time|og:published_time|datePublished|date|pubdate)["'][^>]+content=["']([^"']+)["']/i) || [])[1] ||
    (html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:article:published_time|og:published_time|datePublished|date|pubdate)["']/i) || [])[1] ||
    (html.match(/"datePublished"\s*:\s*"([^"]+)"/i) || [])[1] ||
    (html.match(/<time[^>]+datetime=["']([^"']+)["']/i) || [])[1];
  if (!meta) return undefined;
  const d = new Date(meta);
  return Number.isNaN(d.getTime()) ? String(meta).slice(0, 40) : d.toISOString().slice(0, 10);
}

/** Readable text from an HTML page. Keeps paragraphs and removes page chrome. */
function readHtmlPage(html, url = "") {
  const raw = String(html || "");
  const title =
    stripHtml((raw.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) || [])[1] || "") ||
    stripHtml((raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "");
  const siteName = stripHtml((raw.match(/<meta[^>]+property=["']og:site_name["'][^>]+content=["']([^"']+)["']/i) || [])[1] || "");
  const date = extractDate(raw);
  let body = raw
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|canvas|iframe|form|nav|header|footer|aside|dialog)[^>]*>[\s\S]*?<\/\1>/gi, " ");
  // Prefer the main article when the page has one.
  const article = body.match(/<(article|main)[^>]*>([\s\S]*?)<\/\1>/i);
  if (article) body = article[2];
  const paragraphs = [];
  const pRe = /<(p|h1|h2|h3|li|blockquote|pre|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = pRe.exec(body))) {
    const t = stripHtml(m[2]);
    if (t.length >= 30 || m[1].toLowerCase() === "h1" || m[1].toLowerCase() === "h2") paragraphs.push(t);
    if (paragraphs.join(" ").length > 16000) break;
  }
  let text = paragraphs.join("\n").trim();
  if (text.length < 120) text = htmlToText(body).slice(0, 16000);
  return {
    title: title || url,
    siteName,
    date,
    text: text.slice(0, 16000),
    excerpt: text.slice(0, 260),
  };
}

async function fetchPage(url, options = {}) {
  const safe = safeUrl(url, options);
  if (!safe) return { ok: false, url: String(url || ""), error: "That link is not a public http or https address." };
  let res;
  try {
    res = await fetchWithTimeout(safe, { headers: { Accept: "text/html,application/xhtml+xml,text/plain;q=0.8" } }, options.timeoutMs || 10000);
  } catch (err) {
    const aborted = err && err.name === "AbortError";
    return { ok: false, url: safe, error: aborted ? "The page took too long to answer." : err.message || String(err) };
  }
  if (!res.ok) return { ok: false, url: res.url || safe, status: res.status, error: `The page returned HTTP ${res.status}.` };
  const type = String(res.headers.get("content-type") || "").toLowerCase();
  if (!/text\/html|application\/xhtml|text\/plain|application\/json/.test(type)) {
    return { ok: false, url: res.url || safe, error: `Unsupported page type: ${type || "unknown"}.` };
  }
  let buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_PAGE_BYTES) buf = buf.subarray(0, MAX_PAGE_BYTES);
  const html = buf.toString("utf8");
  if (/json/.test(type)) {
    let text = "";
    try {
      text = JSON.stringify(JSON.parse(html)).slice(0, 8000);
    } catch {
      text = html.slice(0, 8000);
    }
    return { ok: true, url: res.url || safe, title: (res.url || safe).split("/").pop() || safe, text, date: undefined, excerpt: text.slice(0, 200) };
  }
  if (/text\/plain/.test(type)) {
    const text = html.slice(0, 16000);
    return { ok: true, url: res.url || safe, title: (res.url || safe).split("/").pop() || safe, text, date: undefined, excerpt: text.slice(0, 200) };
  }
  const page = readHtmlPage(html, res.url || safe);
  return { ok: true, url: res.url || safe, ...page };
}

/* ---------------- Research ---------------- */

const QUESTION_WORDS = new Set([
  "what", "who", "when", "where", "why", "how", "which", "is", "are", "was", "were", "does", "do", "did", "can",
  "tell", "me", "about", "explain", "latest", "news", "find", "the", "of", "for", "in", "on", "to", "a", "an", "and",
  "current", "today", "now", "official", "documentation", "docs", "please",
]);

function terms(query) {
  return String(query || "")
    .toLowerCase()
    .split(/[^a-z0-9\u0900-\u097f]+/)
    .filter((w) => w.length > 2 && !QUESTION_WORDS.has(w));
}

function bestSentences(pages, query, max = 4) {
  const words = terms(query);
  const candidates = [];
  for (const p of pages) {
    if (!p || !p.ok || !p.text) continue;
    const sentences = p.text
      .replace(/\s+/g, " ")
      .replace(/([.!?])\s+/g, "$1\n")
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s.length > 45 && s.length < 420);
    for (const s of sentences) {
      const low = s.toLowerCase();
      const hits = words.filter((w) => low.includes(w)).length;
      if (hits > 0) candidates.push({ s, hits, source: p });
    }
  }
  candidates.sort((a, b) => b.hits - a.hits);
  const picked = [];
  const seen = new Set();
  for (const c of candidates) {
    const key = c.s.slice(0, 60).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(c);
    if (picked.length >= max) break;
  }
  return picked;
}

/**
 * Full research workflow: search, read the top pages, build a sourced answer.
 * Returns { ok, query, summary, findings, results, pages, sources, errors, date }.
 */
async function research(query, options = {}) {
  const q = String(query || "").replace(/\s+/g, " ").trim();
  if (!q) return { ok: false, query: "", summary: "", results: [], sources: [], findings: [], error: "What should I research?" };
  const search = await webSearch(q, Number(options.limit) || 5, options);
  const errors = [...(search.errors || [])];
  if (!search.ok) {
    return { ok: false, query: q, summary: "", results: [], pages: [], sources: [], findings: [], error: search.error, errors };
  }
  const top = search.results.slice(0, Math.max(1, Math.min(4, Number(options.read) || 3)));
  const pages = await Promise.all(
    top.map((r) =>
      fetchPage(r.url, options)
        .then((p) => ({ ...p, snippet: r.snippet, date: p.date || r.date }))
        .catch((err) => ({ ok: false, url: r.url, error: err.message || String(err), snippet: r.snippet })),
    ),
  );
  const readable = pages.filter((p) => p.ok && p.text);
  const findings = [];
  for (const f of bestSentences(readable, q, 4)) {
    const idx = readable.indexOf(f.source);
    findings.push({ text: f.s, source: idx + 1, date: f.source.date || "" });
  }
  // Fill with useful page excerpts or snippets when page reading found little.
  if (findings.length < 2) {
    search.results.slice(0, 3).forEach((r, i) => {
      if (r.snippet && r.snippet.length > 30) findings.push({ text: r.snippet, source: i + 1, date: r.date || "" });
    });
  }
  const usable = findings.slice(0, 4).map((f) => {
    const src = readable[f.source - 1] || pages[f.source - 1] || top[f.source - 1];
    const url = src?.url || top[f.source - 1]?.url || "";
    const title = src?.title || top[f.source - 1]?.title || url;
    return { ...f, url, title, label: `[${f.source}]` };
  });
  const summary = usable.length
    ? usable.map((f) => `${f.text.replace(/\s+/g, " ").trim()}${/[.!?]$/.test(f.text.trim()) ? "" : "."} [${f.source}]`).join(" ")
    : "";
  const sources = search.results.slice(0, 5).map((r, i) => {
    const page = pages.find((p) => p.url === r.url || p.url === new URL(r.url).href);
    return {
      title: r.title || page?.title || r.url,
      url: r.url,
      snippet: r.snippet || page?.excerpt || "",
      date: page?.date || r.date || undefined,
      provider: r.provider,
      index: i + 1,
    };
  });
  return {
    ok: true,
    query: q,
    summary,
    findings: usable,
    results: search.results,
    pages: readable.map((p) => ({ url: p.url, title: p.title, date: p.date, excerpt: p.excerpt, text: p.text.slice(0, 6000) })),
    sources,
    errors,
    provider: search.provider,
    date: new Date().toISOString().slice(0, 10),
  };
}

module.exports = { webSearch, fetchPage, research, safeUrl, readHtmlPage, stripHtml, decodeEntities, dedupe, pickSentences };
