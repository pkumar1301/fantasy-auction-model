// Local stand-in for Vercel: serves public/ and runs api/chat.js and api/health.js.
//   node assistant/web/build_site.js && node assistant/web/dev_server.js      then open http://localhost:3000
// Reads .env in the repo root (ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY, APP_PASSWORD, ...). PORT to change the port.
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const root = path.resolve(__dirname, "..", "..");

const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith("#") && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const routes = { "/api/chat": require(path.join(root, "api", "chat.js")), "/api/health": require(path.join(root, "api", "health.js")) };
const TYPES = { ".html": "text/html; charset=utf-8", ".json": "application/json", ".js": "text/javascript", ".css": "text/css" };

http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://localhost");
  const handler = routes[url.pathname];
  if (handler) {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    req.query = Object.fromEntries(url.searchParams);
    try { req.body = raw ? JSON.parse(raw) : undefined; } catch (e) { req.body = raw; }
    res.status = code => { res.statusCode = code; return res; };
    res.json = obj => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(obj)); };
    return handler(req, res);
  }
  const file = path.join(root, "public", url.pathname === "/" ? "index.html" : path.normalize(url.pathname).replace(/^[/\\]+/, ""));
  if (!file.startsWith(path.join(root, "public")) || !fs.existsSync(file)) { res.statusCode = 404; return res.end("Not found"); }
  res.setHeader("content-type", TYPES[path.extname(file)] || "application/octet-stream");
  fs.createReadStream(file).pipe(res);
}).listen(process.env.PORT || 3000, () => console.log(`GM assistant on http://localhost:${process.env.PORT || 3000}`));
