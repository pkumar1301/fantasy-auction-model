// Vercel build: writes public/index.html (page in server mode, tools inlined) and public/gm_data.json.
// Run from the repo root: node assistant/web/build_site.js   (vercel.json runs it on every deploy)
"use strict";
const fs = require("fs");
const path = require("path");
const here = __dirname, root = path.resolve(here, "..", "..");
const out = path.join(root, "public");
fs.mkdirSync(out, { recursive: true });
const page = fs.readFileSync(path.join(here, "page.html"), "utf8");
const core = fs.readFileSync(path.join(here, "gm_core.js"), "utf8");
if (core.includes("</script")) throw new Error("gm_core.js must not contain </script");
const skeleton = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
  '<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0;font-size:14px;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style></head><body>';
const html = skeleton + page.replace("/*GM_MODE*/", 'window.GM_MODE = "server";').replace("/*GM_CORE*/", () => core) + "</body></html>";
fs.writeFileSync(path.join(out, "index.html"), html);
fs.copyFileSync(path.join(here, "gm_data.json"), path.join(out, "gm_data.json"));
console.log(`wrote public/index.html (${Math.round(html.length / 1024)} KB) and public/gm_data.json`);
