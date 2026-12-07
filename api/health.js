// Vercel function: GET /api/health?password=...  Checks the settings and makes one tiny tool-use call to the model.
"use strict";
const crypto = require("crypto");
const { health } = require("../assistant/web/server_agent.js");
const limiter = require("../assistant/web/limiter.js");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const want = process.env.APP_PASSWORD, given = String((req.query && req.query.password) || "");
  if (want && !(given.length === want.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want)))) {
    res.status(401).json({ error: "Add ?password=... to the address." }); return;
  }
  const [h, limits] = await Promise.all([health(), limiter.status()]);
  res.status(200).json(Object.assign(h, { limits }));
};
