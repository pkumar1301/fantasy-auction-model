// Offline tests for the Vercel server code (no network, no key): feed parsing, live news ranking,
// roster news, the agent loop with a fake model, error messages, password check and health.
// Run: node assistant/web/test_server.js
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const NEWS = require("./news_live.js");
const A = require("./server_agent.js");
const results = [];
async function check(name, fn) {
  try { await fn(); results.push(true); console.log("ok   " + name); }
  catch (e) { results.push(false); console.log("FAIL " + name + "\n     " + (e.message || e)); }
}
const STATE = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "eval", "mid_auction_state.json"), "utf8"));
const LATE = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "eval", "late_draft_state.json"), "utf8"));
const rss = items => `<?xml version="1.0"?><rss><channel>${items}</channel></rss>`;
const day = n => new Date(Date.now() - n * 86400000).toUTCString();

(async () => {
  await check("parseRss: CDATA, entities, publisher site, Google link note", () => {
    const xml = rss(`<item><title><![CDATA[Anunoby &amp; Knicks: calf update]]></title><description>&lt;p&gt;Out 2&#8211;3 weeks&lt;/p&gt;</description>
      <link>https://news.google.com/rss/articles/abc</link><pubDate>Tue, 24 Nov 2026 18:00:00 GMT</pubDate><source url="https://sny.tv">SNY</source></item>`);
    const [it] = NEWS.parseRss(xml, "Google News search");
    assert.strictEqual(it.title, "Anunoby & Knicks: calf update");
    assert.strictEqual(it.summary, "Out 2–3 weeks");
    assert.strictEqual(it.source, "SNY (via Google News search)");
    assert.strictEqual(it.publisher_site, "https://sny.tv");
    assert.ok(it.url_note && it.published.startsWith("2026-11-24"));
  });

  const realFetch = global.fetch;
  global.fetch = async url => {
    let body = "";
    if (url.includes("news.google.com")) {
      body = Array.from({ length: 20 }, (_, i) => `<item><title>OG Anunoby update ${i}</title><link>https://news.google.com/rss/articles/x${i}</link><pubDate>${day(1 + i % 5)}</pubDate><source url="https://sny.tv">SNY</source></item>`).join("")
        + `<item><title>Old OG Anunoby story</title><link>https://x/old</link><pubDate>${day(60)}</pubDate></item>`;
    } else if (url.includes("espn")) {
      body = `<item><title>Knicks notes</title><description>Coach on OG Anunoby and others</description><link>https://espn.test/k</link><pubDate>${day(2)}</pubDate></item>`
        + `<item><title>Jayson Tatum out 2-3 weeks with calf strain</title><link>https://espn.test/t</link><pubDate>${day(1)}</pubDate></item>`;
    } else if (url.includes("rotowire")) { return { ok: false, status: 503, text: async () => "" }; }
    return { ok: true, status: 200, text: async () => rss(body) };
  };
  await check("rssNews: window, de-duplication keeps digits, headline first, slots kept for passing mentions", async () => {
    const r = await NEWS.rssNews({ player: "OG Anunoby", days: 14 });
    assert.strictEqual(r.headline_matches, 20);
    assert.strictEqual(r.summary_only_matches, 1);
    assert.strictEqual(r.items.length, 15);
    assert.strictEqual(r.items[r.items.length - 1].name_in, "summary only");
    assert.ok(!r.items.some(x => x.title.startsWith("Old")), "60-day-old story excluded");
    assert.deepStrictEqual(r.feeds_failed, { RotoWire: "HTTP 503" });
    assert.ok(r.items_scanned_by_feed["Google News search"] === 21);
  });
  await check("rosterNews: flags Tatum with games missed, value and my-team change", async () => {
    const G = require("./gm_core.js");
    const DATA = require("./gm_data.json");
    const tb = new G.Toolbox(new G.Board(DATA.board, LATE), DATA.extra, { web: true });
    const r = await NEWS.rosterNews(tb, {});
    assert.deepStrictEqual(r.flagged, ["Jayson Tatum"]);
    const t = r.players.find(p => p.player === "Jayson Tatum");
    assert.ok(t.games_missed_estimate > 5 && t.value_after < t.value_before && t.my_team_roto_pts_change < 0);
  });
  global.fetch = realFetch;

  // a fake model: first asks for tools, then answers from their results
  function fakeModel(script) {
    const seen = [];
    const impl = async (url, opts) => {
      const body = JSON.parse(opts.body);
      seen.push({ url, headers: opts.headers, body });
      const step = script[seen.length - 1];
      if (typeof step === "number") return { ok: false, status: step, text: async () => JSON.stringify({ error: { message: "nope" } }) };
      return { ok: true, status: 200, text: async () => JSON.stringify(step(body)) };
    };
    impl.seen = seen;
    return impl;
  }
  const env = { ANTHROPIC_BASE_URL: "https://parley.api.mit.edu", ANTHROPIC_API_KEY: "k" };
  await check("answer: Parley defaults, tools run, sale recorded, state returned", async () => {
    const f = fakeModel([
      () => ({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "a", name: "bid_check", input: { name: "Trey Murphy III", price: 40 } },
        { type: "tool_use", id: "b", name: "record_sale", input: { player: "Trey Murphy III", team: "me", price: 46 } },
        { type: "tool_use", id: "c", name: "player_card", input: { name: "LeBron Jamesson" } }], usage: { input_tokens: 10, output_tokens: 5 } }),
      body => { const r = JSON.parse(body.messages[body.messages.length - 1].content[0].content); return { stop_reason: "end_turn", content: [{ type: "text", text: "Max $" + r.my_max }], usage: { input_tokens: 20, output_tokens: 5 } }; },
    ]);
    const r = await A.answer({ state: STATE, history: [{ role: "assistant", content: "x" }, { role: "user", content: "hi" }, { role: "user", content: "again" }], question: "Murphy at $40?" }, { env, fetchImpl: f });
    const first = f.seen[0];
    assert.strictEqual(first.url, "https://parley.api.mit.edu/v1/messages");
    assert.strictEqual(first.headers["x-api-key"], "k");
    assert.strictEqual(first.body.model, "claude-sonnet-5");
    assert.deepStrictEqual(first.body.thinking, { type: "disabled" });
    assert.strictEqual(first.body.tools.length, 17);
    const roles = first.body.messages.map(m => m.role);
    assert.deepStrictEqual(roles, ["user", "assistant", "user"], "history cleaned: starts with user, alternates");
    assert.strictEqual(r.answer, "Max $47");
    assert.deepStrictEqual(r.tool_calls.map(c => [c.tool, c.error]), [["bid_check", false], ["record_sale", false], ["player_card", true]]);
    assert.ok(r.state_changed && r.state.sales.length === 15);
  });
  await check("answer: clear errors for a bad key, rate limit, unknown model, missing key, bad input", async () => {
    await assert.rejects(A.answer({ question: "hi" }, { env, fetchImpl: fakeModel([401]) }), /rejected the API key/);
    await assert.rejects(A.answer({ question: "hi" }, { env, fetchImpl: fakeModel([429]) }), e => e.status === 429);
    await assert.rejects(A.answer({ question: "hi" }, { env, fetchImpl: fakeModel([404]) }), /ANTHROPIC_MODEL/);
    await assert.rejects(A.answer({ question: "hi" }, { env: {}, fetchImpl: fakeModel([]) }), /no ANTHROPIC_API_KEY/);
    await assert.rejects(A.answer({ question: "" }, { env, fetchImpl: fakeModel([]) }), e => e.status === 400);
    await assert.rejects(A.answer({ question: "hi", state: { sales: [{ player: "Nobody Atall", team: 0, price: 1 }] } }, { env, fetchImpl: fakeModel([]) }), /couldn't be read/);
  });
  await check("health: reports settings and whether tool use works", async () => {
    const ok = await A.health({ env, fetchImpl: fakeModel([() => ({ stop_reason: "tool_use", content: [] })]) });
    assert.ok(ok.ok && ok.tool_use_works && ok.model === "claude-sonnet-5" && ok.key_set);
    const bad = await A.health({ env, fetchImpl: fakeModel([401]) });
    assert.ok(!bad.ok && /API key/.test(bad.problem));
  });
  await check("api/chat: password required when APP_PASSWORD is set", async () => {
    process.env.APP_PASSWORD = "hoops";
    const chat = require("../../api/chat.js");
    const res = { code: 0, body: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; } };
    await chat({ method: "POST", body: { password: "wrong", question: "hi" } }, res);
    assert.strictEqual(res.code, 401);
    await chat({ method: "GET" }, res);
    assert.strictEqual(res.code, 405);
    delete process.env.APP_PASSWORD;
  });
  const L = require("./limiter.js");
  const reqFrom = ip => ({ headers: { "x-forwarded-for": ip + ", 10.0.0.1" } });
  await check("limiter (memory): per-visitor hourly cap, separate visitors, daily cap", async () => {
    L._memory.clear();
    const env = { RATE_LIMIT_PER_HOUR: "3", DAILY_LIMIT: "5", RATE_LIMIT_SALT: "s" };
    const now = new Date("2026-12-06T23:30:00Z");
    const a = [];
    for (let i = 0; i < 4; i++) a.push((await L.take(reqFrom("1.1.1.1"), { env, now })).allowed);
    assert.deepStrictEqual(a, [true, true, true, false]);
    assert.ok((await L.take(reqFrom("2.2.2.2"), { env, now })).allowed, "another visitor is counted separately");
    const d = await L.take(reqFrom("3.3.3.3"), { env, now });
    assert.ok(!d.allowed && /daily limit of 5/.test(d.message), "site-wide daily cap");
    L._memory.clear();
    assert.ok((await L.take(reqFrom("1.1.1.1"), { env: { RATE_LIMIT_PER_HOUR: "0", DAILY_LIMIT: "0" }, now })).mode === "off");
  });
  await check("limiter (redis): pipeline INCR+EXPIRE, limit message, fails open if Redis is down", async () => {
    const env = { UPSTASH_REDIS_REST_URL: "https://r.test/", UPSTASH_REDIS_REST_TOKEN: "t", RATE_LIMIT_PER_HOUR: "20", DAILY_LIMIT: "200" };
    let sent = null;
    const ok = async (url, opts) => { sent = { url, opts }; return { ok: true, json: async () => [{ result: 21 }, { result: 1 }, { result: 7 }, { result: 1 }] }; };
    const r = await L.take(reqFrom("1.1.1.1"), { env, fetchImpl: ok });
    assert.strictEqual(sent.url, "https://r.test/pipeline");
    assert.strictEqual(sent.opts.headers.Authorization, "Bearer t");
    const cmds = JSON.parse(sent.opts.body);
    assert.deepStrictEqual(cmds.map(c => c[0]), ["INCR", "EXPIRE", "INCR", "EXPIRE"]);
    assert.ok(!cmds[0][1].includes("1.1.1.1"), "the IP address is hashed, never stored");
    assert.ok(!r.allowed && /20 questions this hour/.test(r.message));
    const down = await L.take(reqFrom("1.1.1.1"), { env, fetchImpl: async () => ({ ok: false, status: 500 }) });
    assert.ok(down.allowed && down.error);
  });
  await check("api/chat: returns 429 with the limit message", async () => {
    L._memory.clear();
    process.env.RATE_LIMIT_PER_HOUR = "1";
    const chat = require("../../api/chat.js");
    const mk = () => ({ code: 0, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; } });
    const req = { method: "POST", headers: { "x-real-ip": "9.9.9.9" }, body: { question: "hi" } };
    const r1 = mk(); await chat(req, r1);
    const r2 = mk(); await chat(req, r2);
    assert.notStrictEqual(r1.code, 429);
    assert.strictEqual(r2.code, 429);
    assert.ok(/this hour/.test(r2.body.error));
    delete process.env.RATE_LIMIT_PER_HOUR;
  });
  console.log(`\n${results.filter(Boolean).length}/${results.length} passed`);
  process.exit(results.every(Boolean) ? 0 : 1);
})();
