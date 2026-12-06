// Vercel function: GET /api/health?password=...  Checks the settings and makes one tiny tool-use call to the model.
"use strict";
const crypto = require("crypto");
const { health } = require("../assistant/web/server_agent.js");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const want = process.env.APP_PASSWORD, given = String((req.query && req.query.password) || "");
  if (want && !(given.length === want.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want)))) {
    res.status(401).json({ error: "Add ?password=... to the address." }); return;
  }
  res.status(200).json(await health());
};
