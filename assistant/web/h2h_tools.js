/* Chat tools for the head-to-head boards (docs/h2h.html, h2h14.html, h2h_league2.html), computed by the
 * boards' own engine (board_engine.js), so every number matches what the board shows.
 *
 * Head-to-head terms (as on the board):
 *   live         market price: $1 per open spot plus the room's money split by value (all 9 categories)
 *   my_max       highest price at which buying him still beats spending that money at market
 *   my_gain      change in my objective if I buy him: expected net category wins (wins minus losses) per season vs
 *                an average opponent, counting only my target categories, playoff weeks weighted
 *   edge         my_max minus live: how far I can outbid the market
 *   net_wins     expected regular-season net category record vs the field (weeks 1-18, all 9 categories)
 *   targets      the categories I'm trying to win each week; turning one off = punting it
 */
"use strict";
const B = require("./board_engine.js");
const G = require("./gm_core.js");

const r = (x, n = 2) => (x === null || x === undefined || Number.isNaN(x) ? null : G.pyRound(Number(x), n));
const pct = x => (x === null || x === undefined ? null : Math.round(100 * x));
const CAT_ALIASES = { "FG%": "FG", "FT%": "FT", "3PTM": "3PM", "3P": "3PM", THREES: "3PM", "3S": "3PM", POINTS: "PTS", REBOUNDS: "REB",
  ASSISTS: "AST", STEALS: "STL", ST: "STL", BLOCKS: "BLK", TURNOVERS: "TO", TOV: "TO" };
const MUTATING = new Set(["record_sale", "undo_sale", "set_category_targets", "set_playoff_weight"]);

class H2HTools {
  constructor(fmt, state, extra) {
    this.fmt = fmt;
    const n = B.data(fmt).players.length, teams = B.data(fmt).settings.teams;
    for (const sl of (state && state.sales) || []) {
      if (!(Number.isInteger(sl.pid) && sl.pid >= 0 && sl.pid < n)) throw new Error(`a sale has an unknown player id (${JSON.stringify(sl.pid)})`);
      if (!(Number.isInteger(sl.team) && sl.team >= 0 && sl.team < teams)) throw new Error(`a sale has an unknown team (${JSON.stringify(sl.team)})`);
    }
    this.E = B.load(fmt, state);
    this.extra = extra;
    // name lookup and injury classification reuse gm_core (same normalisation as the roto tools)
    this.names = new Map(this.E.P.map(p => [G.normName(p.name), p]));
    this.newsCore = new G.News({ find: n => this.find(n), suggest: n => this.suggest(n) }, extra, { web: true });
  }
  get M() { return this.E.M; }
  get st() { return this.E.st; }
  get me() { return this.E.M.teams[this.E.st.me]; }
  exportState() { return JSON.parse(JSON.stringify(this.E.st)); }

  // ---------------------------------------------------------------- lookups
  find(name) {
    const k = G.normName(name);
    if (this.names.has(k)) return this.names.get(k);
    const hits = [...this.names].filter(([nk]) => k && (nk.includes(k) || nk.split(" ").pop() === k)).map(x => x[1]);
    return hits.length === 1 ? hits[0] : null;
  }
  suggest(name) { return G.closeMatches(G.normName(name), [...this.names.keys()], 5, 0.6).map(k => this.names.get(k).name); }
  player(name) {
    const p = this.find(name);
    if (!p) throw new Error(`No player called '${name}' on the board. Closest: [${this.suggest(name).map(x => "'" + x + "'").join(", ")}]`);
    return p;
  }
  cat(c) {
    let k = String(c).toUpperCase().trim(); k = CAT_ALIASES[k] || k;
    if (!this.E.CATS.includes(k)) throw new Error(`Unknown category '${c}'. Categories: ${this.E.CATS.join(", ")}`);
    return k;
  }
  teamIndex(team) {
    if (typeof team === "number" || /^\d+$/.test(String(team))) return parseInt(team, 10);
    const k = G.normName(team);
    if (["me", "my team", "mine"].includes(k)) return this.st.me;
    const i = this.st.teams.findIndex(t => G.normName(t.name) === k);
    if (i < 0) throw new Error(`Unknown team '${team}'. Teams: ${this.st.teams.map(t => t.name).join(", ")}`);
    return i;
  }
  targets() { return this.E.CATS.filter(c => this.st.targets[c]); }
  fitText(p) {
    const strong = this.E.CATS.filter(c => this.st.targets[c] && p["z_" + c] >= 0.7), hurts = this.E.CATS.filter(c => this.st.targets[c] && p["z_" + c] <= -0.7);
    return { strong_in: strong, hurts: hurts };
  }
  fillsNeed(p) {
    const ros = this.me.roster.map(x => x.p);
    return this.E.lineup([...ros, p]).missing.length < this.E.lineup(ros).missing.length;
  }
  verdict(p, bid) {
    if (bid > p.mymax) return "Stop: over your max.";
    if (bid < p.live + 0.5 * (p.mymax - p.live)) return "Undervalued: keep bidding.";
    return "Close to your max.";
  }
  row(p, price) {
    const sold = this.M.sold.get(p.id);
    const z = {}; for (const c of this.E.CATS) z[c] = r(p["z_" + c]);
    const out = { name: p.name, pos: p.pos, team: p.team, regular_season_games: r(p.reg_games, 1), playoff_games: r(p.po_games, 1), z,
      start_price: Math.round(p.base_price), live: Math.round(p.live) };
    if (sold) return Object.assign(out, { sold_to: this.st.teams[sold.team].name, sold_price: sold.price });
    Object.assign(out, { my_max: p.mymax, my_gain_at_live: r(p.dme), edge: p.edge === null || p.edge === undefined ? null : Math.round(p.edge),
      build_z: r(p.bz), fills_a_needed_slot: this.fillsNeed(p), fit: this.fitText(p) });
    if (price !== undefined && price !== null) Object.assign(out, { price, my_gain_at_price: r(this.E.deltaMe(p, price)) });
    return out;
  }
  scenario(mut) {   // a copy of the board with changed settings, leaving the real one alone
    const st = this.exportState(); mut(st);
    return new H2HTools(this.fmt, st, this.extra);
  }

  // ---------------------------------------------------------------- tools
  team_summary() {
    const me = this.me, M = this.M, E = this.E, REG = E.REG;
    const ranked = [...M.teams].sort((a, b) => b.out.reg - a.out.reg);
    const out = {
      league: B.FORMATS[this.fmt].label, team: me.name, spent: me.spent, budget_left: me.left, open_spots: me.open, max_single_bid: me.maxBid,
      roster: me.roster.map(x => ({ name: x.p.name, pos: x.p.pos, price: x.price })),
      lineup_slots_still_needed: M.need, target_categories: this.targets(), punted_categories: E.CATS.filter(c => !this.st.targets[c]),
      playoff_weeks_weight: this.st.poWeight,
      weekly_win_chance_by_category_pct: Object.fromEntries(E.CATS.map((c, i) => [c, pct(me.out.pc[i])])),
      expected_net_category_wins_regular_season: r(me.out.reg, 1), per_week: r(me.out.reg / REG, 2),
      playoff_odds_pct: pct(me.po), projected_rank: 1 + ranked.indexOf(me), playoff_spots: E.S.playoff_teams,
      league_money_left: M.money, league_spots_left: M.slots, inflation_pct: Math.round(100 * (M.inflation - 1)), sales_recorded: this.st.sales.length,
    };
    if (!this.st.sales.length) out.note = "No sales yet, so every team is projected the same; records and odds only mean something after the first sales.";
    if (this.targets().length < 5) out.warning = "Fewer than 5 target categories: you can't win a week on targets alone.";
    return out;
  }
  find_targets({ position, max_price, targets, limit = 8 } = {}) {
    const t = targets && targets.length ? this.scenario(st => { const set = targets.map(c => this.cat(c)); st.targets = Object.fromEntries(this.E.CATS.map(c => [c, set.includes(c)])); }) : this;
    const me = t.me, pos = position ? String(position).toUpperCase().trim() : null;
    const ok = ["PG", "SG", "SF", "PF", "C", "G", "F", "UTIL", "ANY"];
    if (pos && !ok.includes(pos)) throw new Error(`Position must be one of ${ok.join(", ")}.`);
    if (me.open <= 0) return { error: "No open roster spots." };
    const cap = max_price === undefined || max_price === null ? me.maxBid : Math.min(parseInt(max_price, 10), me.maxBid);
    const posOk = p => !pos || pos === "UTIL" || pos === "ANY" || (pos === "G" ? /PG|SG/.test(p.pos) : pos === "F" ? /SF|PF/.test(p.pos) : p.pos.split(",").includes(pos));
    const cands = t.M.avail.filter(p => posOk(p) && p.live > 0 && Math.round(p.live) <= cap);
    const rows = cands.map(p => t.row(p)).sort((a, b) => ((b.edge ?? -999) - (a.edge ?? -999)) || ((b.my_gain_at_live ?? -99) - (a.my_gain_at_live ?? -99)));
    return { scenario: { position: pos || "any", target_categories: t.targets(), budget_left: me.left, open_spots: me.open, price_cap: cap, hypothetical: t !== this },
      candidates_considered: cands.length, targets: rows.slice(0, parseInt(limit, 10)),
      how_ranked: "by edge (my max minus live), as the board sorts, then by my gain at the live price",
      note: rows.length ? null : `No available ${pos || ""} players with a live price of $${cap} or less.`.replace("  ", " ") };
  }
  player_card({ name, price } = {}) {
    const p = this.player(name), out = this.row(p, price);
    Object.assign(out, { ADP: p.ADP, minutes: r(p.MPG, 1), expected_games: r(p.exp_gp, 1), availability_pct: pct(p.avail),
      per_game: Object.fromEntries(["PTS", "REB", "AST", "STL", "BLK", "3PM", "TO"].map(k => [k, r(p[k], 1)])),
      fg_pct: p.FGA ? r(p.FGM / p.FGA, 3) : null, ft_pct: p.FTA ? r(p.FTM / p.FTA, 3) : null });
    if (!out.sold_to && p.live > 0 && p.mymax > 0) {
      const steps = [...new Set([1, 1.1, 1.2, 1.3, 1.4].map(f => Math.round(p.live * f)).concat([p.mymax]))].filter(x => x <= this.me.maxBid).sort((a, b) => a - b);
      out.price_ladder = steps.map(s => ({ price: s, my_gain: r(this.E.deltaMe(p, s)) }));
    }
    return out;
  }
  bid_check({ name, price } = {}) {
    const p = this.player(name);
    if (this.M.sold.has(p.id)) return this.row(p);
    price = parseInt(price, 10);
    const d = this.E.deltaMe(p, price), me = this.me;
    const out = { name: p.name, price, my_max: p.mymax, live: Math.round(p.live), my_gain_at_price: r(d),
      verdict: d === null ? `Over budget: your max single bid is $${me.maxBid}.` : this.verdict(p, price) };
    if (d !== null) Object.assign(out, { budget_after: me.left - price, spots_after: me.open - 1, below_my_max_by: p.mymax - price });
    return out;
  }
  compare_players({ names } = {}) { return { players: (names || []).map(n => this.player_card({ name: n })) }; }
  punt_scenario({ categories, limit = 8 } = {}) {
    const off = (categories || []).map(c => this.cat(c));
    const t = this.scenario(st => { for (const c of off) st.targets[c] = false; });
    const moves = this.M.avail.filter(p => p.live > 0).map(p => { const q = t.E.P[p.id];
      return { name: p.name, pos: p.pos, live: Math.round(p.live), my_max_now: p.mymax, my_max_if_punt: q.mymax, change: q.mymax - p.mymax }; });
    moves.sort((a, b) => b.change - a.change);
    return { punted: off, target_categories_if_punt: t.targets(), risers: moves.slice(0, limit), fallers: moves.slice().reverse().slice(0, limit),
      note: "Hypothetical. Market prices don't change (they value all 9 categories); what changes is what each player is worth to me. Use set_category_targets to apply it.",
      ...(t.targets().length < 5 ? { warning: "Fewer than 5 target categories: you can't win a week on targets alone." } : {}) };
  }
  list_builds({ limit = 8 } = {}) {
    return { builds: this.E.D.builds.slice(0, limit).map(b => ({ build: b.build, target_categories: b.n_targets, net_wins_per_week: r(b.wl_week),
      net_wins_season: r(b.wl_season, 1), categories_won_per_week: r(b.cats_won_week, 1), roster_at_start_prices: b.players })),
      note: "Builds were tested before the auction at start prices against a league-average team. Rivals bid on the same players, so prices move." };
  }
  standings() {
    const ts = [...this.M.teams].sort((a, b) => b.out.reg - a.out.reg);
    return { teams: ts.map((t, i) => ({ rank: i + 1, team: t.name, me: t.i === this.st.me, money_left: t.left, open_spots: t.open,
      expected_net_category_wins: r(t.out.reg, 1), playoff_odds_pct: pct(t.po),
      weekly_win_chance_pct: Object.fromEntries(this.E.CATS.map((c, k) => [c, pct(t.out.pc[k])])) })),
      playoff_spots: this.E.S.playoff_teams, note: "Projected: open spots filled with what each team's money buys at market." };
  }
  // trades: both teams' regular-season net category wins before and after; budgets don't change
  tradeOut(meI, pI, give, get) {
    const E = this.E, teams = this.M.teams;
    const newAgg = (t, out, inn) => { const ids = new Set(out.map(p => p.id));
      const ros = t.roster.map(x => x.p).filter(p => !ids.has(p.id)).concat(inn);
      return E.add(E.sumAgg(ros), E.filler(t.left, t.open)); };
    const aggs = teams.map(t => t.i === meI ? newAgg(t, give, get) : t.i === pI ? newAgg(t, get, give) : t.agg);
    const o = i => E.outlook(aggs[i], aggs.filter((_, k) => k !== i));
    // my side is also judged as the board judges me: net category wins in my target categories (playoff weeks weighted)
    return { me: o(meI), them: o(pI), myGain: E.myScore(aggs[meI]) - E.myScore(teams[meI].agg) };
  }
  tradeRow(meI, pI, give, get, res) {
    const teams = this.M.teams, cats = this.E.CATS;
    const side = (i, out) => { const t = teams[i];
      const d = cats.map((c, k) => [c, 100 * (out.pc[k] - t.out.pc[k])]);
      return { net_wins_before: r(t.out.reg, 1), net_wins_after: r(out.reg, 1), change: r(out.reg - t.out.reg, 1),
        weekly_win_chance_gains_pct: Object.fromEntries(d.filter(x => x[1] >= 1).sort((a, b) => b[1] - a[1]).map(([c, v]) => [c, Math.round(v)])),
        weekly_win_chance_losses_pct: Object.fromEntries(d.filter(x => x[1] <= -1).sort((a, b) => a[1] - b[1]).map(([c, v]) => [c, Math.round(v)])) }; };
    const me = side(meI, res.me);
    me.gain_in_my_target_categories = r(res.myGain, 1);
    return { partner: teams[pI].name, i_give: give.map(p => p.name), i_get: get.map(p => p.name), me, them: side(pI, res.them) };
  }
  find_trades({ partner = null, include_2_for_1 = false, min_gain = 1, limit = 5 } = {}) {
    const meI = this.st.me, mine = this.me.roster.map(x => x.p);
    if (!mine.length) return { trades: [], note: "My team has no players yet, so there's nothing to trade." };
    const partners = partner !== null && partner !== undefined ? [this.teamIndex(partner)] : this.M.teams.filter(t => t.i !== meI).map(t => t.i);
    if (partners.includes(meI)) throw new Error("Pick another team as the partner.");
    const offers = mine.map(p => [p]);
    const theirs = partners.reduce((n, pi) => n + this.M.teams[pi].roster.length, 0);
    let narrowed = null;
    if (include_2_for_1) {
      if ((mine.length * (mine.length + 1) / 2) * theirs > 3000) narrowed = "2-for-1 offers skipped across the whole league (too many to check quickly): name a partner to include them.";
      else mine.forEach((a, k) => mine.slice(k + 1).forEach(c => offers.push([a, c])));
    }
    const rows = []; let checked = 0;
    for (const pi of partners) for (const give of offers) for (const g of this.M.teams[pi].roster.map(x => x.p)) {
      checked++;
      const res = this.tradeOut(meI, pi, give, [g]);
      const dm = res.myGain, dt = res.them.reg - this.M.teams[pi].out.reg;
      if (dm >= min_gain && dt >= min_gain) rows.push([Math.min(dm, dt), dm, this.tradeRow(meI, pi, give, [g], res)]);
    }
    rows.sort((a, b) => (b[0] - a[0]) || (b[1] - a[1]));
    return { trades_checked: checked, trades_found: rows.length, ...(narrowed ? { narrowed } : {}), trades: rows.slice(0, limit).map(x => x[2]),
      target_categories: this.targets(),
      how_ranked: "by the smaller of the two gains: mine in my target categories (as the board values players for me), theirs in all 9 categories over the regular season",
      note: rows.length ? "Net category wins per season vs the field. Budgets don't change; lineup slots aren't checked."
        : `No trade found where both teams gain at least ${min_gain} net category wins. Try include_2_for_1 or a lower min_gain. Targeting all 9 categories makes mutual gains rare; trades usually come from sending away categories I punt.` };
  }
  evaluate_trade({ give = [], get = [], partner = null } = {}) {
    const meI = this.st.me, gv = give.map(n => this.player(n)), gt = get.map(n => this.player(n));
    const owner = new Map(this.st.sales.map(s => [s.pid, s.team]));
    for (const p of gv) if (owner.get(p.id) !== meI) throw new Error(`${p.name} isn't on my team.`);
    const tg = new Set(gt.map(p => owner.has(p.id) ? owner.get(p.id) : null));
    if (tg.has(null) || tg.has(meI) || tg.size !== 1) throw new Error("Everyone I get must come from one other team's roster.");
    const pi = [...tg][0];
    if (partner !== null && partner !== undefined && this.teamIndex(partner) !== pi) throw new Error(`Those players belong to ${this.M.teams[pi].name}.`);
    const row = this.tradeRow(meI, pi, gv, gt, this.tradeOut(meI, pi, gv, gt));
    const dm = row.me.gain_in_my_target_categories, dt = row.them.change;
    row.verdict = dm > 0 && dt > 0 ? "Both teams gain: a fair pitch." : dm > 0 ? "Good for me, bad for them: expect a no."
      : dt > 0 ? "Good for them, bad for me: decline or ask for more." : "Both teams lose: skip it.";
    return row;
  }
  record_sale({ player, team, price } = {}) {
    const p = this.player(player);
    if (this.M.sold.has(p.id)) throw new Error(`${p.name} is already sold.`);
    const ti = this.teamIndex(team), t = this.M.teams[ti];
    if (!t) throw new Error(`Unknown team '${team}'.`);
    if (t.open <= 0) throw new Error(`${t.name} has no open spots.`);
    price = parseInt(price, 10);
    if (!(price >= 1 && price <= t.maxBid)) throw new Error(`Price must be between $1 and $${t.maxBid} for ${t.name}.`);
    this.st.sales.push({ pid: p.id, team: ti, price });
    this.E.rebuild();
    return { player: p.name, team: t.name, price };
  }
  undo_sale({ player } = {}) {
    const p = this.find(player);
    if (!p || !this.M.sold.has(p.id)) throw new Error(`No recorded sale for '${player}'.`);
    this.st.sales = this.st.sales.filter(s => s.pid !== p.id);
    this.E.rebuild();
    return { removed: p.name };
  }
  set_category_targets({ targets, punt } = {}) {
    let set;
    if (targets && targets.length) set = targets.map(c => this.cat(c));
    else set = this.E.CATS.filter(c => !(punt || []).map(x => this.cat(x)).includes(c));
    this.st.targets = Object.fromEntries(this.E.CATS.map(c => [c, set.includes(c)]));
    this.E.rebuild();
    return { target_categories: this.targets(), ...(this.targets().length < 5 ? { warning: "Fewer than 5 target categories: you can't win a week on targets alone." } : {}) };
  }
  set_playoff_weight({ weight } = {}) {
    const w = Math.max(0, Math.min(3, Math.round(Number(weight) * 2) / 2));
    if (!Number.isFinite(w)) throw new Error("Give a weight from 0 to 3.");
    this.st.poWeight = w; this.E.rebuild();
    return { playoff_weeks_weight: w };
  }
  injury_history({ player } = {}) {
    const p = this.find(player), key = G.normName(p ? p.name : player), h = this.extra.injury_history[key];
    return h ? Object.assign({ player }, h) : { player, entries: [], note: "No official injury-report entries found." };
  }
  news_impact({ player, news_text = "", games_missed = null, minutes_change_pct = null } = {}) {
    const p = this.find(player);
    if (!p) return { error: `No player '${player}' on the board. Closest: [${this.suggest(player).map(x => "'" + x + "'").join(", ")}]` };
    const { info, est, basis } = this.newsCore.estimate({ news_text, games_missed });
    const share = p.exp_gp > 0 ? Math.max(0, p.exp_gp - est) / p.exp_gp : 1;
    const t = new H2HTools(this.fmt, this.exportState(), this.extra);
    t.E = B.load(this.fmt, this.exportState(), { dataOverride: d => {
      const players = d.players.map(x => Object.assign({}, x)), q = players[p.id];
      q.avail = q.avail * share; q.exp_gp = q.exp_gp * share;
      if (minutes_change_pct) for (const k of ["FGM", "FGA", "FTM", "FTA", "3PM", "PTS", "REB", "AST", "STL", "BLK", "TO"]) q[k] *= 1 + minutes_change_pct / 100;
      return Object.assign({}, d, { players }); } });
    const q = t.E.P[p.id];
    const snap = (tt, x) => ({ expected_games: r(x.exp_gp, 1), availability_pct: pct(x.avail), live: Math.round(x.live), start_price: Math.round(x.base_price),
      ...(tt.M.sold.has(x.id) ? {} : { my_max: x.mymax, my_gain_at_live: r(x.dme), edge: x.edge === null ? null : Math.round(x.edge) }) });
    const res = { player: p.name, injury: Object.keys(info).length ? info : null, games_missed_estimate: r(est, 1), estimate_basis: basis,
      minutes_change_pct, before: snap(this, p), after: snap(t, q),
      note: "Market prices don't move with news here (they come from the pre-season values); my max and gain do." };
    const sale = this.M.sold.get(p.id);
    if (sale && sale.team === this.st.me) res.my_team = { net_wins_before: r(this.me.out.reg, 1), net_wins_after: r(t.me.out.reg, 1),
      change: r(t.me.out.reg - this.me.out.reg, 1), playoff_odds_before_pct: pct(this.me.po), playoff_odds_after_pct: pct(t.me.po) };
    if (info.unparsed_timeline && (games_missed === null || games_missed === undefined)) res.needs_games_missed = true;
    return res;
  }
  // used by roster_news
  rosterNames() { return this.me.roster.map(x => x.p.name); }
  newsImpact(name, text) {
    const imp = this.news_impact({ player: name, news_text: text });
    return { games_missed_estimate: imp.games_missed_estimate, estimate_basis: imp.estimate_basis,
      exp_games_before: imp.before.expected_games, exp_games_after: imp.after.expected_games,
      my_team_net_wins_change: (imp.my_team || {}).change ?? null, _change: (imp.my_team || {}).change || 0 };
  }
  call(name, args) {
    if (typeof this[name] !== "function" || name.startsWith("_") || ["constructor", "call", "row", "scenario", "find", "suggest", "player",
      "cat", "teamIndex", "targets", "fitText", "fillsNeed", "verdict", "tradeOut", "tradeRow", "exportState", "rosterNames", "newsImpact"].includes(name))
      throw new Error(`Unknown tool ${name}`);
    return this[name](args || {});
  }
}

const CATS_DESC = "Categories: FG, FT, 3PM, PTS, REB, AST, STL, BLK, TO.";
const TOOL_SPECS = [
  { name: "team_summary", description: "My head-to-head draft situation: budget, open spots, max single bid, roster, lineup slots still needed, target categories, weekly win chance per category, expected regular-season net category wins, playoff odds, rank.",
    input_schema: { type: "object", properties: {} } },
  { name: "find_targets", description: "Rank available players for my team by edge (my max minus live price), then my gain (net category wins in my target categories). Optional position (PG, SG, SF, PF, C, G, F, UTIL), price cap, and a hypothetical set of target categories. " + CATS_DESC,
    input_schema: { type: "object", properties: { position: { type: "string" }, max_price: { type: "integer" }, targets: { type: "array", items: { type: "string" } }, limit: { type: "integer", default: 8 } } } },
  { name: "player_card", description: "One player's line, games (regular season and playoffs), z-scores, live and start price, my max, my gain, edge, fit with my targets, a price ladder. Optional price to evaluate.",
    input_schema: { type: "object", properties: { name: { type: "string" }, price: { type: "integer" } }, required: ["name"] } },
  { name: "bid_check", description: "Verdict for the current bid on a nominated player: keep bidding, close to max, or stop (the head-to-head board's rule).",
    input_schema: { type: "object", properties: { name: { type: "string" }, price: { type: "integer" } }, required: ["name", "price"] } },
  { name: "compare_players", description: "Side-by-side player cards for 2-5 players.",
    input_schema: { type: "object", properties: { names: { type: "array", items: { type: "string" } } }, required: ["names"] } },
  { name: "punt_scenario", description: "Hypothetical: stop targeting (punt) these categories. Shows whose value to me rises or falls. Does not change the board. " + CATS_DESC,
    input_schema: { type: "object", properties: { categories: { type: "array", items: { type: "string" } }, limit: { type: "integer" } }, required: ["categories"] } },
  { name: "list_builds", description: "The pre-tested builds (target-category plans with an example $200 roster at start prices) and how many net category wins each earns per week.",
    input_schema: { type: "object", properties: { limit: { type: "integer", default: 8 } } } },
  { name: "standings", description: "Projected standings for all teams: expected net category wins, playoff odds, weekly win chance per category.",
    input_schema: { type: "object", properties: {} } },
  { name: "find_trades", description: "Find trades between my team and another where BOTH teams gain: me in net category wins in my target categories, them in all 9. Optional partner, 2-for-1 offers, minimum gain (default 1 net win).",
    input_schema: { type: "object", properties: { partner: { type: "string" }, include_2_for_1: { type: "boolean" }, min_gain: { type: "number" }, limit: { type: "integer", default: 5 } } } },
  { name: "evaluate_trade", description: "Judge one specific trade or counteroffer (I give these, I get those, all from one other team): both teams' net category wins before/after, my gain in my target categories, and weekly win-chance changes by category.",
    input_schema: { type: "object", properties: { give: { type: "array", items: { type: "string" } }, get: { type: "array", items: { type: "string" } }, partner: { type: "string" } }, required: ["give", "get"] } },
  { name: "record_sale", description: "Record that a player was sold to a team (name or index; 'me' for my team) for a price.",
    input_schema: { type: "object", properties: { player: { type: "string" }, team: { type: "string" }, price: { type: "integer" } }, required: ["player", "team", "price"] } },
  { name: "undo_sale", description: "Remove a recorded sale.", input_schema: { type: "object", properties: { player: { type: "string" } }, required: ["player"] } },
  { name: "set_category_targets", description: "Apply my target categories on the board: give the targets, or the categories to punt. " + CATS_DESC,
    input_schema: { type: "object", properties: { targets: { type: "array", items: { type: "string" } }, punt: { type: "array", items: { type: "string" } } } } },
  { name: "set_playoff_weight", description: "How much playoff weeks 19-21 count versus a regular week (0 to 3, steps of 0.5; default 1).",
    input_schema: { type: "object", properties: { weight: { type: "number" } }, required: ["weight"] } },
  { name: "injury_history", description: "A player's official NBA injury-report history: longest absences, reports listed Out by season, latest entries.",
    input_schema: { type: "object", properties: { player: { type: "string" } }, required: ["player"] } },
  { name: "news_impact", description: "Re-value a player after news: classifies injury text, estimates games missed (stated timeline or historical median), lowers his availability (or applies a minutes change), and returns my max, my gain and edge before and after; for my own players, my team's net category wins and playoff odds before and after.",
    input_schema: { type: "object", properties: { player: { type: "string" }, news_text: { type: "string" }, games_missed: { type: "number" }, minutes_change_pct: { type: "number" } }, required: ["player"] } },
];

module.exports = { H2HTools, TOOL_SPECS, MUTATING };
