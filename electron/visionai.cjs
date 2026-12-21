/**
 * "Victor, look at this." Sends one camera picture to the connected model and
 * returns a short spoken description. The picture is never written to disk.
 */
const DEFAULT_PROMPT =
  "You can see one picture from the user's camera. Say what you see in simple English. " +
  "Name the main objects, any visible text, and anything the user should know. " +
  "Be brief: three short sentences at most. If the picture is unclear, say so.";

async function explain(store, userId, { image, question } = {}) {
  if (!image || !/^data:image\/(png|jpe?g|webp);base64,/.test(String(image))) {
    return { ok: false, reason: "bad-image", error: "The camera picture was empty." };
  }
  const prefs = store.profile(userId).prefs;
  const key = prefs.llmKey || process.env.OPENAI_API_KEY;
  if (!key) {
    return {
      ok: false,
      reason: "no-key",
      error: "No vision model is connected. Add a model key in Settings to let Victor explain a picture.",
    };
  }
  const base = (prefs.llmBaseUrl || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = prefs.llmModel || process.env.OPENAI_MODEL || "gpt-4o-mini";
  const ask = String(question || DEFAULT_PROMPT).slice(0, 1200);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0.3,
        max_tokens: 220,
        messages: [
          { role: "system", content: require("./persona.cjs").systemPrompt("You never claim something you cannot see.") },
          {
            role: "user",
            content: [
              { type: "text", text: ask },
              { type: "image_url", image_url: { url: image, detail: "low" } },
            ],
          },
        ],
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      return { ok: false, reason: "api", error: `The model returned ${res.status}. ${detail.slice(0, 160)}` };
    }
    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (!text) return { ok: false, reason: "empty", error: "The model sent no answer." };
    store.addUsage("tokens", data.usage?.total_tokens ?? 260, { kind: "vision" });
    store.save();
    return { ok: true, text: String(text).trim() };
  } catch (err) {
    clearTimeout(timer);
    return { ok: false, reason: "network", error: err.message };
  }
}

module.exports = { explain };
