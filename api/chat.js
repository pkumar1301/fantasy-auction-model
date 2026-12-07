// Vercel function: POST /api/chat  {password, state, history, question, fast} -> {answer, tool_calls, state, ...}
"use strict";
const crypto = require("crypto");
const { answer, ApiError } = require("../assistant/web/server_agent.js");
const limiter = require("../assistant/web/limiter.js");

function passwordOk(given) {
  const want = process.env.APP_PASSWORD;
  if (!want) return true;                                   // no password configured: open
  const a = Buffer.from(String(given || "")), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") { res.status(405).json({ error: "Use POST." }); return; }
  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = null; } }
  if (!body || typeof body !== "object") { res.status(400).json({ error: "Send JSON." }); return; }
  if (!passwordOk(body.password)) { res.status(401).json({ error: "Wrong password." }); return; }
  if (typeof body.question !== "string" || !body.question.trim()) { res.status(400).json({ error: "Ask a question." }); return; }
  const lim = await limiter.take(req);
  if (!lim.allowed) { res.status(429).json({ error: lim.message }); return; }
  try {
    res.status(200).json(await answer(body));
  } catch (e) {
    const status = e instanceof ApiError ? e.status : 500;
    if (status >= 500) console.error("chat error:", e && e.stack || e);
    res.status(status).json({ error: e instanceof ApiError ? e.message : "Something went wrong on the server. Try again." });
  }
};
