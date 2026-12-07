/* Runs a board's own valuation code (docs/*.html) in a Node sandbox, so tools and tests use exactly the
 * team's engine: the 12-team roto board, the head-to-head boards, and the 14-team board for parity checks.
 *
 *   const E = load("h2h12", state)  ->  { M, st, P, S, CATS, rebuild, deltaMe, maxBid, ... } after one rebuild
 *
 * The script is everything in the board's main <script> before its "render" section: data constants,
 * saved-state loading (fed `state` through a stub localStorage), and the valuation functions.
 */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const DOCS = path.resolve(__dirname, "..", "..", "docs");

const FORMATS = {
  roto14: { family: "roto", html: "index.html", data: "players.js", global: "FANTASY_DATA", key: "auction-board-v1",
            label: "14-team roto", short: "Roto · 14 teams" },
  roto12: { family: "roto", html: "roto12.html", data: "players_12.js", global: "FANTASY_DATA", key: "auction-board-12team-v1",
            label: "12-team roto (positions, $1 minimum)", short: "Roto · 12 teams" },
  h2h12: { family: "h2h", html: "h2h.html", data: "players_h2h.js", global: "H2H_DATA", key: "h2h-board-v1",
           label: "12-team head-to-head", short: "H2H · 12 teams" },
  h2h14: { family: "h2h", html: "h2h14.html", data: "players_h2h_14.js", global: "H2H_DATA", key: "h2h-board-14team-v1",
           label: "14-team head-to-head", short: "H2H · 14 teams" },
  h2h12b: { family: "h2h", html: "h2h_league2.html", data: "players_h2h.js", global: "H2H_DATA", key: "h2h-board-league2-v1",
            label: "12-team head-to-head, league 2", short: "H2H · 12 teams (league 2)" },
};

const cache = {};
function compiled(fmt) {
  if (cache[fmt]) return cache[fmt];
  const f = FORMATS[fmt];
  if (!f) throw new Error(`Unknown league format '${fmt}'. Formats: ${Object.keys(FORMATS).join(", ")}`);
  const html = fs.readFileSync(path.join(DOCS, f.html), "utf8");
  const dataSrc = fs.readFileSync(path.join(DOCS, f.data), "utf8");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  const main = scripts.find(s => s.includes("const D = window."));
  if (!main) throw new Error(`No engine script found in ${f.html}`);
  const cut = main.search(/\/\/ -+ render/);
  if (cut < 0) throw new Error(`No render section marker in ${f.html}`);
  const engine = main.slice(0, cut);
  const exportCode = `
;globalThis.__E = {
  get M(){ return M; }, get st(){ return st; }, set st(v){ st = v; },
  P, S, CATS, D, rebuild, deltaMe, maxBid,
  lineup: typeof lineup === "function" ? lineup : null,
  outlook: typeof outlook === "function" ? outlook : null,
  myScore: typeof myScore === "function" ? myScore : null,
  filler: typeof filler === "function" ? filler : null,
  sumAgg: typeof sumAgg === "function" ? sumAgg : null,
  add: typeof add === "function" ? add : null,
  teamTotals: typeof teamTotals === "function" ? teamTotals : null,
  rotoPoints: typeof rotoPoints === "function" ? rotoPoints : null,
  fitsRoster: typeof fitsRoster === "function" ? fitsRoster : null,
  REPL: typeof REPL !== "undefined" ? REPL : null,
  REG: typeof REG !== "undefined" ? REG : null, NW: typeof NW !== "undefined" ? NW : null,
};`;
  // the data file is plain `window.X = {...};` JSON: parse once and share (the engine copies players)
  const data = JSON.parse(dataSrc.slice(dataSrc.indexOf("{"), dataSrc.lastIndexOf("}") + 1));
  cache[fmt] = { script: new vm.Script(engine + exportCode, { filename: f.html }), data, f };
  return cache[fmt];
}

/* A fresh engine for one request. `state` is the board's saved state (sales use pid), or null for a new draft.
 * `dataOverride(data)` may return a modified copy of the data (e.g. a player's availability after news). */
function load(fmt, state, { dataOverride = null, rebuild = true } = {}) {
  const c = compiled(fmt);
  const data = dataOverride ? dataOverride(c.data) : c.data;
  const stored = state ? JSON.stringify(state) : null;
  const ctx = { window: { [c.f.global]: data }, localStorage: { getItem: () => stored, setItem: () => {} }, console };
  vm.createContext(ctx);
  // the H2H board's playoff odds come from a simulation: seed it so the same draft gives the same answer
  vm.runInContext("Math.random = (() => { let s = 20261206; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; })();", ctx);
  c.script.runInContext(ctx, { timeout: 20000 });
  const E = ctx.__E;
  E.format = fmt; E.family = c.f.family; E.label = c.f.label;
  if (rebuild) E.rebuild();
  return E;
}

function data(fmt) { return compiled(fmt).data; }

module.exports = { load, data, FORMATS, DOCS };
