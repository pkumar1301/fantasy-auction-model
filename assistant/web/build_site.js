// Vercel build. Writes, under public/:
//   index.html      the draft room: the team's original boards (in a frame) beside the GM assistant chat
//   boards/*        the original board pages and player data, copied from docs/ unchanged
//   assistant.html  the earlier stand-alone assistant page (14-team roto, with its own ledger)
//   gm_data.json    data for assistant.html
// Run from the repo root: node assistant/web/build_site.js   (vercel.json runs it on every deploy)
"use strict";
const fs = require("fs");
const path = require("path");
const here = __dirname, root = path.resolve(here, "..", "..");
const out = path.join(root, "public");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, "boards"), { recursive: true });

fs.copyFileSync(path.join(here, "app.html"), path.join(out, "index.html"));
const docs = path.join(root, "docs");
const boards = fs.readdirSync(docs).filter(f => /\.(html|js)$/.test(f));
for (const f of boards) fs.copyFileSync(path.join(docs, f), path.join(out, "boards", f));

const page = fs.readFileSync(path.join(here, "page.html"), "utf8");
const core = fs.readFileSync(path.join(here, "gm_core.js"), "utf8");
if (core.includes("</script")) throw new Error("gm_core.js must not contain </script");
const skeleton = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  '<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0;font-size:14px;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style></head><body>';
const html = skeleton + page.replace("/*GM_MODE*/", 'window.GM_MODE = "server";').replace("/*GM_CORE*/", () => core) + "</body></html>";
fs.writeFileSync(path.join(out, "assistant.html"), html);
fs.copyFileSync(path.join(here, "gm_data.json"), path.join(out, "gm_data.json"));
console.log(`wrote public/index.html (draft room), public/boards/ (${boards.length} files), public/assistant.html, public/gm_data.json`);
