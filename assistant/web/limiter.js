/* Usage limits for the public web version, so a shared link can't drain the Parley key.
 *   per visitor: RATE_LIMIT_PER_HOUR questions an hour (default 20), by a salted hash of the IP address
 *   whole site:  DAILY_LIMIT questions a day, New York time (default 200)
 * Counts live in Upstash Redis (Vercel Marketplace, free tier), reached over its REST API with fetch:
 * UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (or the KV_REST_API_URL / KV_REST_API_TOKEN names).
 * Without Redis it falls back to counting in memory: still a brake, but each server copy counts separately.
 * If Redis can't be reached the question is allowed (fail open) and the error logged.
 */
"use strict";
const crypto = require("crypto");

const memory = new Map();   // fallback: key -> {n, expires}

function settings(env = process.env) {
  const url = env.UPSTASH_REDIS_REST_URL || env.KV_REST_API_URL || "";
  const token = env.UPSTASH_REDIS_REST_TOKEN || env.KV_REST_API_TOKEN || "";
  const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) >= 0 && v !== "" && v !== undefined ? Number(v) : d);
  return { url: url.replace(/\/+$/, ""), token, perHour: num(env.RATE_LIMIT_PER_HOUR, 20), perDay: num(env.DAILY_LIMIT, 200),
    salt: env.RATE_LIMIT_SALT || env.ANTHROPIC_API_KEY || "gm", mode: url && token ? "redis" : "memory" };
}

function visitorId(req, salt) {
  const h = (req && req.headers) || {};
  const ip = String(h["x-real-ip"] || String(h["x-forwarded-for"] || "").split(",")[0] || (req.socket && req.socket.remoteAddress) || "unknown").trim();
  return crypto.createHash("sha256").update(salt + "|" + ip).digest("hex").slice(0, 16);
}

function buckets(now = new Date()) {
  const ny = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return { hour: Math.floor(now.getTime() / 3600000), day: ny };
}

async function redisIncr(cfg, keys, fetchImpl) {
  const cmds = [];
  for (const [k, ttl] of keys) cmds.push(["INCR", k], ["EXPIRE", k, String(ttl)]);
  const r = await fetchImpl(cfg.url + "/pipeline", { method: "POST", headers: { Authorization: "Bearer " + cfg.token, "content-type": "application/json" },
    body: JSON.stringify(cmds) });
  if (!r.ok) throw new Error("Upstash HTTP " + r.status);
  const out = await r.json();
  return keys.map((_, i) => Number(out[i * 2] && out[i * 2].result));
}

function memoryIncr(keys, now = Date.now()) {
  return keys.map(([k, ttl]) => {
    const e = memory.get(k);
    if (!e || e.expires < now) { memory.set(k, { n: 1, expires: now + ttl * 1000 }); return 1; }
    e.n += 1; return e.n;
  });
}

/* Count this question; say whether it may go ahead. */
async function take(req, { env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const cfg = settings(env);
  if (cfg.perHour === 0 && cfg.perDay === 0) return { allowed: true, mode: "off" };
  const b = buckets(now), id = visitorId(req, cfg.salt);
  const keys = [[`gm:v:${id}:${b.hour}`, 3600], [`gm:day:${b.day}`, 172800]];
  let counts;
  try { counts = cfg.mode === "redis" ? await redisIncr(cfg, keys, fetchImpl) : memoryIncr(keys, now.getTime()); }
  catch (e) { console.error("limiter:", e.message); return { allowed: true, mode: cfg.mode, error: e.message }; }
  const [hourCount, dayCount] = counts;
  if (cfg.perDay && dayCount > cfg.perDay)
    return { allowed: false, mode: cfg.mode, message: `The assistant has hit its daily limit of ${cfg.perDay} questions. It resets at midnight New York time.` };
  if (cfg.perHour && hourCount > cfg.perHour) {
    const mins = 60 - now.getUTCMinutes();
    return { allowed: false, mode: cfg.mode, message: `You've asked ${cfg.perHour} questions this hour, the limit per person. Try again in about ${mins} minutes.` };
  }
  return { allowed: true, mode: cfg.mode, hour: hourCount, day: dayCount };
}

async function status({ env = process.env, fetchImpl = fetch, now = new Date() } = {}) {
  const cfg = settings(env);
  const out = { mode: cfg.perHour === 0 && cfg.perDay === 0 ? "off" : cfg.mode, per_visitor_per_hour: cfg.perHour, site_per_day: cfg.perDay };
  if (cfg.mode === "redis") {
    try {
      const r = await fetchImpl(cfg.url + "/get/" + encodeURIComponent(`gm:day:${buckets(now).day}`), { headers: { Authorization: "Bearer " + cfg.token } });
      const j = await r.json();
      out.questions_today = Number(j.result || 0);
    } catch (e) { out.redis_problem = e.message; }
  } else out.note = "Counting in memory only. Add Upstash Redis (Vercel Marketplace) for limits that hold across server copies.";
  return out;
}

module.exports = { take, status, settings, visitorId, buckets, _memory: memory };
