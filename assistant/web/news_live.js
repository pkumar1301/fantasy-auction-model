/* Live news tools for the server (Vercel) version: a port of rss_news / search_news from
 * assistant/tools/news.py, plus roster_news, which checks every player on my roster at once.
 * Node 18+ (global fetch). Not used by the published Claude page, which can't reach other sites.
 */
"use strict";
const G = require("./gm_core.js");

const GOOGLE_NEWS_RSS = q => `https://news.google.com/rss/search?q=${encodeURIComponent(q).replace(/%20/g, "+")}&hl=en-US&gl=US&ceid=US:en`;
const RSS_FEEDS = {
  ESPN: "https://www.espn.com/espn/rss/nba/news",
  "CBS Sports": "https://www.cbssports.com/rss/headlines/nba/",
  "Yahoo Sports": "https://sports.yahoo.com/nba/rss.xml",
  RotoWire: "https://www.rotowire.com/rss/news.php?sport=NBA",
};
const TIMEOUT_MS = 8000;
const UA = "Mozilla/5.0 (fantasy-auction-model assistant; course project)";

async function get(url, opts = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try { return await fetch(url, Object.assign({ headers: { "User-Agent": UA } }, opts, { signal: ctl.signal })); }
  finally { clearTimeout(t); }
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
function unescapeXml(s) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : (ENTITIES[e.toLowerCase()] || m));
}
function tag(item, name) {
  const m = new RegExp(`<${name}(\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i").exec(item);
  return m ? { attrs: m[1] || "", text: unescapeXml(m[2]).trim() } : null;
}
function parseRss(xml, source) {
  const items = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)) {
    const it = m[0];
    const g = n => (tag(it, n) || { text: "" }).text;
    const src = tag(it, "source");
    const site = src && /url=["']([^"']+)["']/.exec(src.attrs);
    let pub = null;
    const d = new Date(g("pubDate"));
    if (!isNaN(d)) pub = d.toISOString();
    const link = g("link");
    items.push({ source: src && src.text ? `${src.text} (via ${source})` : source, publisher_site: site ? site[1] : null,
      title: g("title"), summary: g("description").replace(/<[^>]+>/g, "").slice(0, 600), url: link, published: pub,
      url_note: link.includes("news.google.com") ? "Google News redirect link; open in a browser, or search the title on publisher_site" : null });
  }
  return items;
}
const mentions = (text, player) => { const k = G.normName(player); return !!k && G.normName(text).includes(k); };

async function rssNews({ player, days = 14 } = {}) {
  const feeds = Object.assign({ "Google News search": GOOGLE_NEWS_RSS(`"${player}" NBA`) }, RSS_FEEDS);
  const cutoff = Date.now() - days * 86400000;
  const found = [], errors = {}, scanned = {}, seen = new Set();
  await Promise.all(Object.entries(feeds).map(async ([name, url]) => {
    try {
      const r = await get(url);
      if (!r.ok) throw new Error("HTTP " + r.status);
      const items = parseRss(await r.text(), name);
      scanned[name] = items.length;
      for (const it of items) {
        if (it.published && Date.parse(it.published) < cutoff) continue;
        const inTitle = mentions(it.title, player);
        if (!(inTitle || mentions(it.summary, player))) continue;
        const key = it.title.toLowerCase().replace(/\W+/g, " ").trim().slice(0, 100);
        if (seen.has(key)) continue;
        seen.add(key);
        it.name_in = inTitle ? "headline" : "summary only";
        found.push(it);
      }
    } catch (e) { errors[name] = e.name === "AbortError" ? "Timeout" : (e.message || "Error"); }
  }));
  found.sort((a, b) => ((b.name_in === "headline") - (a.name_in === "headline")) || ((b.published || "") < (a.published || "") ? -1 : (b.published || "") > (a.published || "") ? 1 : 0));
  const heads = found.filter(x => x.name_in === "headline"), summ = found.filter(x => x.name_in !== "headline");
  const keepS = Math.min(3, summ.length);
  const shown = heads.slice(0, 15 - keepS).concat(summ.slice(0, keepS));
  let note = null;
  if (!found.length) note = "No feed items mention this player in the window. That's thin coverage, not proof of no news: try search_news.";
  else if (!heads.length) note = "He appears only in summaries, which are often about someone else. Treat as no direct news; try search_news.";
  const dates = shown.map(x => x.published).filter(Boolean).sort();
  return { player, days, items_scanned_by_feed: scanned, items: shown, headline_matches: heads.length, summary_only_matches: summ.length,
    shown: shown.length, newest_first: true, oldest_shown: dates[0] || null, feeds_failed: Object.keys(errors).length ? errors : null, note };
}

async function searchNews({ query, days = 30, max_results = 8 } = {}) {
  const env = process.env;
  const host = u => { try { return new URL(u).hostname; } catch (e) { return null; } };
  if (env.TAVILY_API_KEY) {
    const r = await get("https://api.tavily.com/search", { method: "POST", headers: { "content-type": "application/json", "User-Agent": UA },
      body: JSON.stringify({ api_key: env.TAVILY_API_KEY, query, topic: "news", days, max_results }) });
    if (!r.ok) throw new Error("Tavily HTTP " + r.status);
    const j = await r.json();
    return { provider: "Tavily", query, days, items: (j.results || []).map(x => ({ source: host(x.url), title: x.title, summary: (x.content || "").slice(0, 600), url: x.url, published: x.published_date || null })) };
  }
  if (env.BRAVE_API_KEY) {
    const fresh = days <= 1 ? "pd" : days <= 7 ? "pw" : days <= 31 ? "pm" : "py";
    const r = await get(`https://api.search.brave.com/res/v1/news/search?q=${encodeURIComponent(query)}&count=${max_results}&freshness=${fresh}`,
      { headers: { "X-Subscription-Token": env.BRAVE_API_KEY, Accept: "application/json", "User-Agent": UA } });
    if (!r.ok) throw new Error("Brave HTTP " + r.status);
    const j = await r.json();
    return { provider: "Brave", query, days, items: (j.results || []).map(x => ({ source: (x.meta_url || {}).hostname || null, title: x.title, summary: (x.description || "").slice(0, 600), url: x.url, published: x.page_age || x.age || null })) };
  }
  if (env.EXA_API_KEY) {
    const start = new Date(Date.now() - days * 86400000).toISOString().replace(/\.\d+Z$/, "Z");
    const r = await get("https://api.exa.ai/search", { method: "POST", headers: { "x-api-key": env.EXA_API_KEY, "content-type": "application/json", "User-Agent": UA },
      body: JSON.stringify({ query, numResults: max_results, category: "news", startPublishedDate: start, contents: { text: { maxCharacters: 600 } } }) });
    if (!r.ok) throw new Error("Exa HTTP " + r.status);
    const j = await r.json();
    return { provider: "Exa", query, days, items: (j.results || []).map(x => ({ source: host(x.url), title: x.title, summary: (x.text || "").slice(0, 600), url: x.url, published: x.publishedDate || null })) };
  }
  return { error: "No search API key set (TAVILY_API_KEY, BRAVE_API_KEY or EXA_API_KEY). Use rss_news instead." };
}

/* roster_news: the alert check, on demand. For each player on my roster, the newest headline about him in
 * the last `days` days; when it mentions an injury, timeline or role change, news_impact re-values him. */
// tb: a roto Toolbox (gm_core) or any object with rosterNames() and newsImpact(name, text) (the head-to-head tools)
function rosterAdapter(tb) {
  if (tb.rosterNames && tb.newsImpact) return tb;
  return {
    rosterNames: () => tb.board.me.roster.map(r => r[0].name),
    newsImpact: (name, text) => { const imp = tb.news.news_impact({ player: name, news_text: text });
      return { games_missed_estimate: imp.games_missed_estimate, estimate_basis: imp.estimate_basis,
        exp_games_before: imp.before.exp_games, exp_games_after: imp.after.exp_games,
        value_before: imp.before.base, value_after: imp.after.base, my_team_roto_pts_change: (imp.my_team || {}).change ?? null,
        _change: (imp.my_team || {}).change || 0 }; },
  };
}

async function rosterNews(tb, { days = 7 } = {}) {
  const ad = rosterAdapter(tb);
  const players = ad.rosterNames();
  if (!players.length) return { players: [], note: "My roster is empty, so there's no news to check." };
  const results = await Promise.all(players.map(async name => {
    try {
      const n = await rssNews({ player: name, days });
      const top = n.items.find(x => x.name_in === "headline");
      if (!top) return { player: name, newest_headline: null, status: "no headline news in the window" };
      const text = (top.title + ". " + (top.summary || "")).slice(0, 700);
      const imp = ad.newsImpact(name, text), change = imp._change; delete imp._change;
      const flagged = imp.games_missed_estimate > 0 || change !== 0;
      return Object.assign({ player: name, newest_headline: top.title, published: top.published, source: top.source, url: top.url, flagged },
        imp, { status: flagged ? "value changes if this news holds" : "no injury or timeline in the headline" });
    } catch (e) { return { player: name, error: e.message }; }
  }));
  return { days, checked: players.length, flagged: results.filter(r => r.flagged).map(r => r.player), players: results,
    note: "Headlines are read automatically; an estimate from a headline alone is rough. Open the link before acting." };
}

const LIVE_TOOL_SPECS = [
  { name: "rss_news", description: "Recent news about a player from free sources: a Google News search for him plus ESPN, CBS, Yahoo and RotoWire feeds. Headline mentions are listed first; 'summary only' items may be about someone else.",
    input_schema: { type: "object", properties: { player: { type: "string" }, days: { type: "integer", default: 14 } }, required: ["player"] } },
  { name: "search_news", description: "Search the web for news (trades, injuries, role changes). Use for specific questions the feeds don't answer.",
    input_schema: { type: "object", properties: { query: { type: "string" }, days: { type: "integer", default: 30 } }, required: ["query"] } },
  { name: "roster_news", description: "Check the news for every player on my roster at once: newest headline per player, and a re-valuation when it mentions an injury, timeline or role change. Use for 'any news on my team?' or an alert check.",
    input_schema: { type: "object", properties: { days: { type: "integer", default: 7 } } } },
];

module.exports = { parseRss, rssNews, searchNews, rosterNews, rosterAdapter, LIVE_TOOL_SPECS, unescapeXml };
