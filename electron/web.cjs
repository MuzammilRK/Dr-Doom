const { pickSentences } = require("./extract.cjs");

/**
 * Optional web search tool. It uses DuckDuckGo's HTML endpoint and returns
 * short results with sources. No key is needed. This is the same role that
 * firecrawl / browser-use fill in the agent folders, kept small and local.
 */
async function webSearch(query, limit = 5) {
  const q = String(query || "").trim();
  if (!q) return { ok: false, results: [], error: "Empty query." };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const res = await fetch("https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36",
      },
      body: `q=${encodeURIComponent(q)}`,
      signal: controller.signal,
    });
    clearTimeout(timer);
    const html = await res.text();
    const results = [];
    const re = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]*class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = re.exec(html)) && results.length < limit) {
      const url = decodeURIComponent(m[1].replace(/^\/\//, "https://").replace(/&amp;/g, "&"));
      const title = m[2].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim();
      const snippet = m[3].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim();
      results.push({ title, url, snippet });
    }
    return { ok: true, query: q, results };
  } catch (err) {
    return { ok: false, query: q, results: [], error: err.message };
  }
}

module.exports = { webSearch, pickSentences };
