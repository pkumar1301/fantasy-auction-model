// Tests for the five league formats in the draft room: the head-to-head tools against the boards' own engine,
// the 12-team roto tools, state round trips with the boards' saved format, and the agent loop per format.
// No network, no key. Run: node assistant/web/test_formats.js
"use strict";
const assert = require("assert");
const B = require("./board_engine.js");
const { H2HTools } = require("./h2h_tools.js");
const A = require("./server_agent.js");
const NEWS = require("./news_live.js");
const DATA = require("./gm_data.json");
const results = [];
async function check(name, fn) {
  try { await fn(); results.push(true); console.log("ok   " + name); }
  catch (e) { results.push(false); console.log("FAIL " + name + "\n     " + (e.stack || e).toString().split("\n").slice(0, 3).join("\n     ")); }
}
const G = require("./gm_core.js");
const pidOf = (fmt, name) => { const i = B.data(fmt).players.findIndex(p => G.normName(p.name) === G.normName(name)); if (i < 0) throw new Error("no " + name + " in " + fmt); return i; };
const H2H_SALES = [["Nikola Jokic", 0, 70], ["Tyrese Maxey", 1, 55], ["Jalen Duren", 0, 20], ["Anthony Edwards", 1, 50],
  ["Alperen Sengun", 2, 45], ["Trey Murphy III", 0, 30], ["Cade Cunningham", 2, 55], ["Scottie Barnes", 1, 35], ["Evan Mobley", 2, 30]];
const h2hState = fmt => ({ sales: H2H_SALES.map(([n, team, price]) => ({ pid: pidOf(fmt, n), team, price })), tab: "avail", sortKey: "edge", sortDir: -1 });

(async () => {
  for (const fmt of ["h2h12", "h2h14", "h2h12b"]) {
    await check(`${fmt}: tool numbers are the board's own (live, my max, edge, gain)`, () => {
      const t = new H2HTools(fmt, h2hState(fmt), DATA.extra), E = B.load(fmt, h2hState(fmt));
      for (const name of ["Victor Wembanyama", "Luka Doncic", "Josh Giddey", "Jalen Brunson"]) {
        const c = t.player_card({ name }), p = E.P[pidOf(fmt, name)];
        assert.strictEqual(c.live, Math.round(p.live)); assert.strictEqual(c.my_max, p.mymax);
        assert.strictEqual(c.edge, p.edge === null ? null : Math.round(p.edge));
        assert.ok(Math.abs(c.my_gain_at_live - p.dme) < 0.006);
      }
      const s = t.team_summary();
      assert.strictEqual(s.budget_left, 200 - 120); assert.strictEqual(s.open_spots, 9); assert.strictEqual(s.max_single_bid, E.M.teams[0].maxBid);
      assert.strictEqual(s.playoff_odds_pct, Math.round(100 * E.M.teams[0].po));
    });
  }
  await check("h2h: playoff odds are the same on every load (seeded simulation)", () => {
    const a = new H2HTools("h2h12", h2hState("h2h12"), DATA.extra).standings(), b = new H2HTools("h2h12", h2hState("h2h12"), DATA.extra).standings();
    assert.deepStrictEqual(a.teams.map(x => x.playoff_odds_pct), b.teams.map(x => x.playoff_odds_pct));
  });
  await check("h2h: record and undo a sale; the exported state loads on the board with view settings intact", () => {
    const t = new H2HTools("h2h14", h2hState("h2h14"), DATA.extra);
    t.call("record_sale", { player: "Victor Wembanyama", team: "me", price: 60 });
    const st = t.exportState();
    assert.strictEqual(st.sales.length, H2H_SALES.length + 1); assert.strictEqual(st.tab, "avail");
    const E = B.load("h2h14", st);
    assert.strictEqual(E.M.teams[0].spent, 180); assert.ok(E.M.sold.has(pidOf("h2h14", "Victor Wembanyama")));
    assert.throws(() => t.call("record_sale", { player: "Victor Wembanyama", team: 3, price: 5 }), /already sold/);
    assert.throws(() => t.call("record_sale", { player: "Luka Doncic", team: "me", price: 50 }), /between \$1 and \$/);
    t.call("undo_sale", { player: "Wembanyama" });
    assert.strictEqual(t.exportState().sales.length, H2H_SALES.length);
  });
  await check("h2h: bid_check follows the board's rule (keep bidding below live + half the edge)", () => {
    const t = new H2HTools("h2h12", h2hState("h2h12"), DATA.extra);
    const p = t.M.avail.filter(x => x.mymax > x.live + 4)[0];
    assert.ok(p, "a player with an edge");
    assert.match(t.bid_check({ name: p.name, price: Math.round(p.live) }).verdict, /Undervalued/);
    assert.match(t.bid_check({ name: p.name, price: p.mymax }).verdict, /Close to your max/);
    assert.match(t.bid_check({ name: p.name, price: p.mymax + 1 }).verdict, /Stop/);
  });
  await check("h2h: targets and punts; hypotheticals leave the board alone", () => {
    const t = new H2HTools("h2h12", h2hState("h2h12"), DATA.extra);
    const before = JSON.stringify(t.exportState());
    const ps = t.punt_scenario({ categories: ["ft%", "turnovers"] });
    assert.deepStrictEqual(ps.punted, ["FT", "TO"]);
    assert.ok(ps.risers[0].change >= ps.fallers[0].change);
    const ft = t.find_targets({ targets: ["FG", "PTS", "REB", "BLK", "3PM"], position: "C", limit: 3 });
    assert.ok(ft.scenario.hypothetical && ft.targets.every(r => /C/.test(r.pos)));
    assert.strictEqual(JSON.stringify(t.exportState()), before);
    t.call("set_category_targets", { punt: ["FT", "TO"] });
    assert.strictEqual(t.exportState().targets.FT, false); assert.strictEqual(t.exportState().targets.PTS, true);
    t.call("set_playoff_weight", { weight: 2.3 });
    assert.strictEqual(t.exportState().poWeight, 2.5);
    assert.strictEqual(B.load("h2h12", t.exportState()).st.poWeight, 2.5);
  });
  await check("h2h: find_trades only returns trades both sides gain from; evaluate_trade agrees", () => {
    const t = new H2HTools("h2h12", h2hState("h2h12"), DATA.extra);
    const r = t.find_trades({ include_2_for_1: true, min_gain: 0.5, limit: 10 });
    assert.ok(r.trades_checked > 20);
    for (const x of r.trades) assert.ok(x.me.change >= 0.4 && x.them.change >= 0.4, JSON.stringify(x));
    const any = r.trades[0] || null;
    if (any) {
      const e = t.evaluate_trade({ give: any.i_give, get: any.i_get });
      assert.strictEqual(e.me.change, any.me.change); assert.match(e.verdict, /Both teams gain/);
    }
    const bad = t.evaluate_trade({ give: ["Jalen Duren"], get: ["Tyrese Maxey"] });
    assert.ok(bad.me.change > 0 && bad.them.change < 0); assert.match(bad.verdict, /expect a no/);
    assert.throws(() => t.evaluate_trade({ give: ["Tyrese Maxey"], get: ["Jalen Duren"] }), /isn't on my team/);
  });
  await check("h2h: news_impact lowers expected games; my team's net wins drop for my own injured player", () => {
    const t = new H2HTools("h2h12", h2hState("h2h12"), DATA.extra);
    const r = t.news_impact({ player: "Nikola Jokic", news_text: "Jokic out 3-4 weeks with a knee sprain" });
    assert.ok(r.games_missed_estimate > 8 && r.after.expected_games < r.before.expected_games);
    assert.ok(r.my_team && r.my_team.change < 0);
    const free = t.news_impact({ player: "Luka Doncic", games_missed: 20 });
    assert.ok(free.after.my_max <= free.before.my_max && !free.my_team);
    assert.strictEqual(JSON.stringify(t.exportState()), JSON.stringify(new H2HTools("h2h12", h2hState("h2h12"), DATA.extra).exportState()));
  });
  await check("h2h: builds, standings and unknown names", () => {
    const t = new H2HTools("h2h14", h2hState("h2h14"), DATA.extra);
    assert.ok(t.list_builds({ limit: 3 }).builds.length === 3);
    const s = t.standings(); assert.strictEqual(s.teams.length, 14); assert.ok(s.teams.find(x => x.me));
    assert.throws(() => t.player_card({ name: "Michael Jordan" }), /No player called/);
    assert.throws(() => t.call("constructor", {}), /Unknown tool/);
  });

  // ------------------------------------------------------------- 12-team roto
  await check("roto12: positions, $1 minimum, lineup slots, G/F filter", () => {
    const ses = A.session("roto12", { sales: [{ pid: pidOf("roto12", "Nikola Jokic"), team: 0, price: 60 }], tab: "teams" });
    const s = ses.call("team_summary", {});
    assert.strictEqual(s.budget_left, 140); assert.ok(Array.isArray(s.lineup_slots_still_needed) && !s.lineup_slots_still_needed.includes("C") === false);
    const g = ses.call("find_targets", { position: "G", limit: 5 });
    assert.ok(g.targets.length && g.targets.every(r => /PG|SG/.test(r.pos)));
    assert.match(ses.system, /at least \$1/);
    assert.strictEqual(ses.exportState().tab, "teams");
    const E = B.load("roto12", ses.exportState());
    assert.strictEqual(E.M.teams[0].spent, 60);
  });
  await check("roto14: board state with view settings is accepted and kept", () => {
    const ses = A.session("roto14", { sales: [{ pid: 0, team: 1, price: 90 }], sortKey: "live", tab: "board" });
    assert.strictEqual(ses.exportState().sortKey, "live");
    assert.throws(() => A.session("nba-jam", null), e => e.status === 400 && /Unknown league format/.test(e.message));
  });

  // ------------------------------------------------------------- server: roster news + agent loop per format
  const realFetch = global.fetch;
  global.fetch = async url => ({ ok: true, status: 200, text: async () => `<?xml version="1.0"?><rss><channel>${
    url.includes("Jokic") || url.includes("espn") ? `<item><title>Nikola Jokic out 2-3 weeks with knee sprain</title><link>https://espn.test/j</link><pubDate>${new Date(Date.now() - 86400000).toUTCString()}</pubDate></item>` : ""
  }</channel></rss>` });
  await check("h2h: roster_news flags my injured player with games missed and net-win change", async () => {
    const t = new H2HTools("h2h12", h2hState("h2h12"), DATA.extra);
    const r = await NEWS.rosterNews(t, {});
    assert.deepStrictEqual(r.flagged, ["Nikola Jokic"]);
    const j = r.players.find(p => p.player === "Nikola Jokic");
    assert.ok(j.games_missed_estimate > 5 && j.my_team_net_wins_change < 0);
  });
  global.fetch = realFetch;

  function fakeModel(script) {
    const seen = [];
    const impl = async (url, opts) => { const body = JSON.parse(opts.body); seen.push(body); return { ok: true, status: 200, text: async () => JSON.stringify(script[seen.length - 1](body)) }; };
    impl.seen = seen; return impl;
  }
  const env = { ANTHROPIC_BASE_URL: "https://parley.api.mit.edu", ANTHROPIC_API_KEY: "k" };
  await check("agent loop, head-to-head: h2h tools and rules, sale recorded, board state returned", async () => {
    const f = fakeModel([
      body => { assert.match(body.system[0].text, /14-team, 9-category head-to-head/);
        assert.ok(body.tools.some(t => t.name === "set_category_targets") && body.tools.some(t => t.name === "roster_news"));
        return { stop_reason: "tool_use", content: [{ type: "tool_use", id: "a", name: "record_sale", input: { player: "Wembanyama", team: "me", price: 60 } },
          { type: "tool_use", id: "b", name: "team_summary", input: {} }] }; },
      body => { const res = body.messages[body.messages.length - 1].content; assert.ok(!res[0].is_error, res[0].content);
        return { stop_reason: "end_turn", content: [{ type: "text", text: "Recorded." }] }; },
    ]);
    const r = await A.answer({ format: "h2h14", state: h2hState("h2h14"), question: "Wemby to me for 60" }, { env, fetchImpl: f });
    assert.strictEqual(r.format, "h2h14"); assert.ok(r.state_changed);
    assert.strictEqual(r.state.sales.length, H2H_SALES.length + 1); assert.strictEqual(r.state.tab, "avail");
    assert.ok(r.state.targets && r.state.poWeight !== undefined);
  });
  await check("agent loop, 12-team roto: positions rules and tools", async () => {
    const f = fakeModel([
      body => { assert.match(body.system[0].text, /12-team, 9-category rotisserie/); assert.match(body.system[0].text, /Lineup slots/);
        return { stop_reason: "tool_use", content: [{ type: "tool_use", id: "a", name: "bid_check", input: { name: "Tyrese Maxey", price: 40 } }] }; },
      body => { const res = JSON.parse(body.messages[body.messages.length - 1].content[0].content); assert.ok(res.verdict, JSON.stringify(res));
        return { stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] }; },
    ]);
    const r = await A.answer({ format: "roto12", state: null, question: "Maxey at 40?" }, { env, fetchImpl: f });
    assert.strictEqual(r.format, "roto12"); assert.strictEqual(r.state_changed, false);
  });

  const n = results.filter(Boolean).length;
  console.log(`\n${n}/${results.length} passed`);
  process.exit(n === results.length ? 0 : 1);
})();
