// Parity: gm_core.js (the tools' engine) must give the same numbers as the team's own boards.
// 14-team roto vs docs/index.html and 12-team roto vs docs/roto12.html, for every available player and team,
// in an empty draft, a mid draft and a punt. Run: node assistant/web/board_parity_test.js
"use strict";
const G = require("./gm_core.js");
const B = require("./board_engine.js");
const TOL = 1e-6;
const close = (a, b) => (a == null || b == null) ? a == b : Math.abs(a - b) <= TOL * Math.max(1, Math.abs(a), Math.abs(b));

function scenarios(fmt) {
  const d = B.data(fmt), n = d.settings.teams, names = d.players.map(p => p.name);
  const pick = ["Nikola Jokic", "Shai Gilgeous-Alexander", "Victor Wembanyama", "Luka Doncic", "Tyrese Maxey", "Anthony Edwards",
    "Jamal Murray", "Jayson Tatum", "Zion Williamson", "Alexandre Sarr", "Trey Murphy III", "OG Anunoby", "Jalen Duren", "Kevin Durant",
    "Evan Mobley", "Dyson Daniels", "Naz Reid", "Desmond Bane", "Brandon Miller", "Pascal Siakam"].filter(x => names.includes(x));
  const prices = [98, 90, 85, 80, 62, 60, 48, 38, 12, 13, 45, 28, 25, 35, 40, 20, 15, 30, 21, 22];
  // my team gets Maxey, Murray and Tatum; everyone else spreads over the other teams, all within budget
  const mine = new Set(["Tyrese Maxey", "Jamal Murray", "Jayson Tatum"]);
  let k = 0;
  const sales = pick.map((nm, i) => ({ pid: names.indexOf(nm), team: mine.has(nm) ? 0 : (k++ % (n - 1)) + 1, price: prices[i] }));
  const spent = {}; for (const s of sales) spent[s.team] = (spent[s.team] || 0) + s.price;
  if (Object.values(spent).some(v => v > d.settings.budget)) throw new Error("test draft overspends a team");
  const w = Object.fromEntries(d.settings.cats.map(c => [c, 1]));
  return [["empty", null], ["mid draft", { sales: sales.slice(0, 10) }], ["late draft", { sales }],
          ["punt FT", { sales: sales.slice(0, 10), weights: { ...w, FT: 0 } }], ["half TO", { sales, weights: { ...w, TO: 0.5, BLK: 2 } }]];
}

let fails = 0, checks = 0;
for (const fmt of ["roto14", "roto12"]) {
  for (const [label, state] of scenarios(fmt)) {
    const E = B.load(fmt, state);
    const b = new G.Board(B.data(fmt), state, { positions: fmt === "roto12" });
    const bad = [];
    const cmp = (k, a, x) => { checks++; if (!close(a, x)) bad.push(`${k}: js=${a} board=${x}`); };
    cmp("inflation", b.inflation, E.M.inflation); cmp("money", b.money, E.M.money);
    b.teams.forEach((t, i) => { const o = E.M.teams[i];
      cmp(`team${i}.pts`, t.pts.total, o.pts.total); cmp(`team${i}.rp`, t.rp.total, o.rp.total); cmp(`team${i}.maxbid`, t.max_bid, o.maxBid);
      if (fmt === "roto12") { checks++; if (JSON.stringify(t.need) !== JSON.stringify(o.need)) bad.push(`team${i}.need ${t.need} vs ${o.need}`); } });
    for (const p of b.avail) { const o = E.P[p.id];
      cmp(`${p.name}.live`, p.live, o.live); cmp(`${p.name}.base`, p.base, o.base);
      cmp(`${p.name}.mymax`, b.mymax(p), o.mymax); cmp(`${p.name}.dme`, b.dme(p), o.dme);
      if (fmt === "roto12") { checks++; if (p.fits !== o.fits) bad.push(`${p.name}.fits ${p.fits} vs ${o.fits}`); } }
    fails += bad.length;
    console.log(`${fmt.padEnd(7)} ${label.padEnd(11)} ${bad.length ? "FAIL" : "ok"}${bad.length ? "  " + bad.slice(0, 4).join("; ") : ""}`);
  }
}
console.log(`${checks - fails}/${checks} values match the boards`);
console.log(fails ? "FAIL" : "PASS");
process.exit(fails ? 1 : 0);
