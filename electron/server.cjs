/**
 * Victor local backend.
 *
 * A small HTTP API on 127.0.0.1. The app itself talks over IPC; this server
 * lets a helper service (for example a camera or vision service) send gesture
 * events and read state. It listens on loopback only and needs no cloud key.
 */
const http = require("http");

function json(res, code, body) {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Cache-Control": "no-store",
  });
  res.end(data);
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Body is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("Body must be JSON."));
      }
    });
    req.on("error", reject);
  });
}

function createServer(ctx, port) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "OPTIONS") return json(res, 204, {});

    try {
      if (req.method === "GET" && url.pathname === "/api/health") {
        return json(res, 200, { ok: true, service: "radha-local-backend", version: ctx.version(), port });
      }
      if (req.method === "GET" && url.pathname === "/api/state") {
        return json(res, 200, { ok: true, data: ctx.state() });
      }
      if (req.method === "POST" && url.pathname === "/api/chat") {
        const body = await readBody(req);
        const userId = ctx.userId();
        if (!userId) return json(res, 401, { ok: false, error: "Sign in inside the app first." });
        const result = await ctx.chat(userId, String(body.text || ""));
        return json(res, 200, { ok: true, ...result });
      }
      if (req.method === "POST" && url.pathname === "/api/task") {
        const body = await readBody(req);
        const userId = ctx.userId();
        if (!userId) return json(res, 401, { ok: false, error: "Sign in inside the app first." });
        const result = await ctx.startTask(userId, body);
        return json(res, result.ok ? 200 : 400, result);
      }
      if (req.method === "POST" && url.pathname === "/api/voice") {
        const body = await readBody(req);
        const result = await ctx.speak(String(body.text || ""), body.voiceId);
        return json(res, result.ok ? 200 : 502, result);
      }
      if (req.method === "GET" && url.pathname === "/api/skills") {
        return json(res, 200, { ok: true, skills: ctx.skills() });
      }
      if (req.method === "GET" && url.pathname === "/api/system") {
        return json(res, 200, { ok: true, system: await ctx.check() });
      }
      if (req.method === "POST" && url.pathname === "/api/command") {
        const body = await readBody(req);
        const userId = ctx.userId();
        if (!userId) return json(res, 401, { ok: false, error: "Sign in inside the app first." });
        const result = await ctx.command(userId, String(body.text || ""));
        return json(res, result.status === "failed" ? 502 : 200, result);
      }
      if (req.method === "POST" && url.pathname === "/api/gesture") {
        const body = await readBody(req);
        const gesture = String(body.gesture || "").trim();
        if (!gesture) return json(res, 400, { ok: false, error: "gesture is required" });
        ctx.gesture({ gesture, confidence: Number(body.confidence) || 0, ts: new Date().toISOString() });
        return json(res, 200, { ok: true });
      }
      return json(res, 404, { ok: false, error: "Unknown route." });
    } catch (err) {
      return json(res, 500, { ok: false, error: err instanceof Error ? err.message : "Server error." });
    }
  });

  server.on("error", () => {
    /* port in use: the app keeps working over IPC */
  });

  server.listen(port, "127.0.0.1");
  return server;
}

module.exports = { createServer };
