/* Server-side agent for the Vercel version. The same loop as assistant/agent.py: Claude (through MIT Parley or
 * the Claude API, Anthropic Messages format) picks tools; the tools (gm_core.js, parity-tested against the
 * Python, plus live news) supply every number. Stateless: the browser sends the draft state and the chat so
 * far with each question, and gets the updated state back.
 */
"use strict";
const G = require("./gm_core.js");
const DATA = require("./gm_data.json");
const NEWS = require("./news_live.js");

const MUTATING = new Set(["record_sale", "undo_sale", "set_category_weights"]);
const LIMITS = { history: 20, chars: 6000, question: 2000, rounds: 8, seconds: 240 };

function config(env = process.env) {
  const base = (env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/+$/, "");
  const parley = base.includes("parley");
  const model = env.ANTHROPIC_MODEL || (parley ? "claude-sonnet-5" : "claude-sonnet-5-5");
  const mode = env.ANTHROPIC_THINKING || (model === "claude-sonnet-5" ? "disabled" : "omit");
  const thinking = { disabled: { type: "disabled" }, adaptive: { type: "adaptive" } }[mode] || null;
  return { base, model, thinking, key: env.ANTHROPIC_API_KEY || "", fastModel: env.ANTHROPIC_FAST_MODEL || model };
}

function rules(board) {
  const S = board.S;
  return `You are the GM assistant for a ${S.teams}-team, 9-category rotisserie fantasy basketball auction league ($${S.budget} budget, ${S.roster_spots} roster spots with ${S.active_slots} active; categories FG%, FT%, 3PM, PTS, REB, AST, STL, BLK, TO, fewest turnovers wins). You sit on top of the team's prediction model and live auction board, reached through your tools. The person writing to you is the manager, often mid-draft and in a hurry.

Rules:
1. Every number you state (prices, max bids, roto points, games, z-scores, games missed) must come from a tool result in this answer or from your own earlier replies in this chat. Never estimate, recall or do arithmetic on values yourself (no totals, differences or "that would leave you $X"); quote the tool's own field (e.g. bid_check's budget_after) or call a tool instead.
2. Only name players that a tool returned. If a player isn't on the board, say so and offer the closest names the tool gives.
3. For what-if questions (a different budget, open spots, a position need, weak categories, punting), call find_targets / punt_scenario with those parameters. Say clearly when an answer is hypothetical. Pass need_categories only when the manager names categories they need: "my pts" already accounts for the team's weak categories.
4. For news: injury_history for past injuries; rss_news for recent news on one player; roster_news to check everyone on my roster at once; search_news for trades or role changes the feeds miss. Give every news item's date and source. If news would change a player's value, call news_impact with the news text and report before vs after. If nothing recent turns up, say so plainly.
5. News is evidence, not certainty: say when a timeline is a stated estimate or a historical median. Treat news from unknown sources as unverified; you may show what it would mean via news_impact, labelled "if true". If news_impact finds no injury or timeline, that is "unknown", not "no impact". If it returns needs_games_missed, ask the manager for a number of games rather than guessing.
6. "live" is the market price, not a recommendation. Whether to bid depends on "my max": if my max is $0 (or my pts at the live price is negative), say he isn't worth bidding on for this team, even if his live value is above $0. Never present a live value as a price to pay when it is above my max.
7. Trades: use find_trades for ideas and evaluate_trade for a specific offer or counteroffer. When the manager asks for a pitch to another manager, write it from the other side's point of view: lead with the categories they gain (from the tool), keep it to 3-4 sentences, and never claim numbers the tool didn't give. If a counteroffer is bad for my team, say so and suggest what to ask for instead using evaluate_trade.
8. Answer in a few sentences first (the recommendation), then the key numbers. Keep tables short (5 rows at most). Terms: "live" = market value now, "my max" = highest price worth paying for my team, "my pts" = change in my expected roto points (out of ${S.teams * S.cats.length}).
9. Don't record sales or change category weights unless the manager asks you to. Hypotheticals never change the board.`;
}

function toolSpecs() {
  const core = G.TOOL_SPECS.map(s => ({ name: s.name, description: s.description, input_schema: s.inputSchema }));
  return core.concat(NEWS.LIVE_TOOL_SPECS);
}

async function callTool(tb, name, input) {
  if (name === "rss_news") return NEWS.rssNews(input);
  if (name === "search_news") return NEWS.searchNews(input);
  if (name === "roster_news") return NEWS.rosterNews(tb, input);
  return tb.call(name, input);
}

class ApiError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function claude(cfg, body, fetchImpl) {
  const r = await fetchImpl(cfg.base + "/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": cfg.key, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) {
    let detail = text.slice(0, 300);
    try { const j = JSON.parse(text); detail = (j.error && (j.error.message || j.error.type)) || detail; } catch (e) {}
    const msg = r.status === 401 || r.status === 403 ? "The model provider rejected the API key. Check ANTHROPIC_API_KEY in the deployment settings."
      : r.status === 429 ? "Too many requests or the key's usage limit was reached. Wait a minute and try again."
      : r.status === 404 || /model/i.test(detail) ? `The model '${body.model}' isn't available at ${cfg.base}. Set ANTHROPIC_MODEL. (${detail})`
      : `The model provider returned ${r.status}: ${detail}`;
    throw new ApiError(r.status === 429 ? 429 : 502, msg);
  }
  return JSON.parse(text);
}

function cleanHistory(history) {
  const out = [];
  for (const m of (Array.isArray(history) ? history : []).slice(-LIMITS.history)) {
    if (!m || (m.role !== "user" && m.role !== "assistant") || typeof m.content !== "string" || !m.content.trim()) continue;
    const content = m.content.slice(0, LIMITS.chars);
    if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += "\n\n" + content;
    else out.push({ role: m.role, content });
  }
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

async function answer({ state, history, question, fast } = {}, { env = process.env, fetchImpl = fetch } = {}) {
  const t0 = Date.now();
  const cfg = config(env);
  if (!cfg.key) throw new ApiError(500, "The server has no ANTHROPIC_API_KEY. Add it in the deployment's environment variables.");
  if (typeof question !== "string" || !question.trim()) throw new ApiError(400, "Ask a question.");
  if (question.length > LIMITS.question) throw new ApiError(400, "That question is too long.");
  let board;
  try { board = new G.Board(DATA.board, state || null); } catch (e) { throw new ApiError(400, "The draft state couldn't be read: " + e.message); }
  const tb = new G.Toolbox(board, DATA.extra, { web: true });
  const messages = cleanHistory(history);
  if (messages.length && messages[messages.length - 1].role === "user") messages.push({ role: "assistant", content: "(no answer)" });
  messages.push({ role: "user", content: question });
  const tools = toolSpecs();
  tools[tools.length - 1] = Object.assign({}, tools[tools.length - 1], { cache_control: { type: "ephemeral" } });
  const calls = [], usage = { input_tokens: 0, output_tokens: 0 };
  let resp = null, changed = false;
  for (let round = 0; round < LIMITS.rounds; round++) {
    if ((Date.now() - t0) / 1000 > LIMITS.seconds) break;
    const body = { model: fast ? cfg.fastModel : cfg.model, max_tokens: 2000,
      system: [{ type: "text", text: rules(board), cache_control: { type: "ephemeral" } }], tools, messages };
    if (cfg.thinking) body.thinking = cfg.thinking;
    resp = await claude(cfg, body, fetchImpl);
    usage.input_tokens += (resp.usage && (resp.usage.input_tokens || 0) + (resp.usage.cache_read_input_tokens || 0) + (resp.usage.cache_creation_input_tokens || 0)) || 0;
    usage.output_tokens += (resp.usage && resp.usage.output_tokens) || 0;
    messages.push({ role: "assistant", content: resp.content });
    if (resp.stop_reason !== "tool_use") break;
    const results = [];
    for (const b of resp.content) {
      if (b.type !== "tool_use") continue;
      let out, err = false;
      try { out = await callTool(tb, b.name, b.input || {}); if (MUTATING.has(b.name)) changed = true; }
      catch (e) { out = { error: e.message }; err = true; }
      let payload = JSON.stringify(out);
      if (payload.length > 30000) payload = payload.slice(0, 30000) + '..."(truncated)"';
      calls.push({ tool: b.name, input: b.input || {}, error: err });
      results.push({ type: "tool_result", tool_use_id: b.id, is_error: err, content: payload });
    }
    messages.push({ role: "user", content: results });
  }
  const text = resp ? resp.content.filter(b => b.type === "text").map(b => b.text).join("").trim() : "";
  return { answer: text || "I couldn't finish that one. Try asking it more simply.", tool_calls: calls, state: board.exportState(),
    state_changed: changed, usage, model: fast ? cfg.fastModel : cfg.model, seconds: Math.round((Date.now() - t0) / 100) / 10 };
}

async function health({ env = process.env, fetchImpl = fetch } = {}) {
  const cfg = config(env);
  const out = { base_url: cfg.base, model: cfg.model, thinking: cfg.thinking ? cfg.thinking.type : "not sent", key_set: !!cfg.key,
    password_set: !!env.APP_PASSWORD, search_api: env.TAVILY_API_KEY ? "Tavily" : env.BRAVE_API_KEY ? "Brave" : env.EXA_API_KEY ? "Exa" : null };
  if (!cfg.key) return Object.assign(out, { ok: false, problem: "ANTHROPIC_API_KEY is not set." });
  try {
    const body = { model: cfg.model, max_tokens: 200, messages: [{ role: "user", content: "What's my budget? Use the tool." }],
      tools: [{ name: "team_summary", description: "My draft budget.", input_schema: { type: "object", properties: {} } }] };
    if (cfg.thinking) body.thinking = cfg.thinking;
    const r = await claude(cfg, body, fetchImpl);
    out.tool_use_works = r.stop_reason === "tool_use";
    out.ok = true;
    if (!out.tool_use_works) out.problem = "The model answered but didn't call the tool; tool use may not be supported at this endpoint.";
  } catch (e) { out.ok = false; out.problem = e.message; }
  return out;
}

module.exports = { answer, health, config, rules, toolSpecs, cleanHistory, ApiError, LIMITS };
