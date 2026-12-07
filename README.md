# Fantasy Basketball Auction Model and GM Assistant

> Team project for AI Edge (15.071), with Gaspard Cheng, Caleb Drake, Elliot Forman and Prashant Kumar.
> Fork of [gaspardcheng/fantasy-auction-model](https://github.com/gaspardcheng/fantasy-auction-model).
>
> * **Project 1: auction model.** Player values, auction prices and five live draft boards (below).
> * **Project 2: GM assistant.** A Claude agent on top of the model, live at
>   **[fantasy-auction-model.vercel.app](https://fantasy-auction-model.vercel.app)**. Architecture, setup and usage:
>   [Project 2](#project-2-gm-assistant-draft-room).

## Project 1: auction model

Predicts 2026-27 NBA per-game stats and games played, turns them into auction dollar values for a 14-team,
9-category rotisserie league, and measures the gain in league standings by replaying a past season. Trained on
30 seasons of box scores (1996-97 to 2025-26) plus the free text of the NBA's official injury reports.
Full method, every table and all caveats: [METHODS.md](METHODS.md).

### Reproduce (about 70 minutes, CPU only)

```bash
python3 -m pip install -r requirements.txt
bash run_all.sh          # full pipeline: model selection → backtest → figures → boards
open docs/index.html     # live auction board
```

All data is in `data/`. `Project1_data_package/scripts/` and `src/fetch_injury_reports.py` rebuild it from
public sources (optional, about 1 hour each).

### Data

* `Data 1 extended.csv`: per-game stats for every player, 1996-97 to 2025-26 (14,569 player-seasons). It
  matches the original `Data 1.csv` (2021-22 to 2025-26) on all 2,867 shared rows.
* `player_season_extra.csv`: usage, efficiency, pace, height, teams and team games played.
* `injury_reports.csv`, `injury_reports_pre2021.csv`: official game-day injury reports, Dec 2018 to the 2026 Finals.
* `Data 2.xlsx`: third-party 2026-27 projections and positions (used only for the 2026-27 board).
  `Data 3.xlsx`: games per team per week (head-to-head boards only).

### Method

* **Task.** For each season *t*, use only what is known on draft day (seasons *t-1* to *t-3*) to predict
  season *t*. Players are scored as the sum of 9 category z-scores per game. Season value adds games played.
* **Validation.** Rolling origin: validate on each season from 2015-16 to 2024-25, training on all earlier
  seasons. 22 candidate models are compared on these folds only. **2025-26** is tested once, at the end.
* **Selected model.** Ridge regression for per-game stats, gradient boosting for games played. It beat both
  benchmarks (*Naive*: last season repeats; *Marcel*: weighted 3-year average with age curve) in all 10 folds.
* **Injury text.** A sentence encoder plus keyword rules sort report reasons into body region and type.
  Knee injuries and surgery cost 6 to 9 games the next season. The text adds little to the forecast once
  30 seasons of history are used.

### Results (hold-out 2025-26, 353 players)

| Model | Value/game MAE | Games MAE | Season-value Spearman |
|---|---|---|---|
| Naive (last season) | 1.874 | 18.67 | 0.664 |
| Marcel (weighted avg) | 1.843 | 17.56 | 0.651 |
| **Ridge + boosting (selected)** | **1.712** | **16.52** | **0.696** |

Against Marcel, value/game error falls 7.1% [95% CI 2.0%, 12.2%] (bootstrap by player).

**Auction backtest.** 1,000 simulated 14-team $200 auctions for 2025-26 in each of three rival rooms, scored on
actual stats:

| Rivals bid with | Our roto points (of 126) | vs a GM bidding like the room | Win league |
|---|---|---|---|
| Marcel | 76.2 | +9.3 | 17.9% |
| Naive | 77.7 | +11.0 | 31.8% |
| Half and half | 74.7 | +7.0 to +8.9 | 21.8% |

### Limitations

The auction gain rests on one replayed season. Rookies fall back to Data 2. Rivals are simple and nominations
are not strategic. The 2026-27 board blends our model 50/50 with Data 2, a judgment call.

## Project 2: GM assistant (draft room)

The assistant answers a manager's questions mid-auction ("Is $45 too much for Maxey?", "What if I punt FT%?",
"Any news on my roster?", "Find me a trade where both teams gain") by calling tools that run the Project 1
valuation code. **Claude chooses the tools and explains the results; every number comes from the model.** The
web app puts the original board and the assistant side by side for all five league formats; both read and
write the same saved draft.

### Architecture

```mermaid
flowchart LR
  U[Manager: typed or spoken question] --> W[Draft room page<br/>assistant/web/app.html]
  W <-->|same saved draft per league<br/>browser localStorage| BD[Original board<br/>docs/*.html, in a frame]
  W -->|question + draft state + league| API[api/chat.js<br/>Vercel function]
  API --> AG[server_agent.js<br/>Claude tool-use loop]
  AG <-->|Messages API| LLM[Claude via MIT Parley]
  AG --> R[Roto tools: gm_core.js]
  AG --> H[Head-to-head tools: h2h_tools.js<br/>board's own engine, board_engine.js]
  AG --> N[News tools: news_live.js<br/>RSS feeds, optional search API]
  AG -->|answer + updated draft| W
```

* **Agent loop** (`assistant/web/server_agent.js`): the system prompt requires every number to come from a
  tool result in the same answer; up to 8 rounds of tool calls per question. The server keeps no state: the
  browser sends the draft with each question and gets the updated draft back.
* **Roto tools** (`gm_core.js`): a JavaScript port of the board's valuation (live price, max bid, roto
  points), plus what-if, news re-valuation and trades. The 12-team board adds lineup slots and a $1 minimum.
* **Head-to-head tools** (`h2h_tools.js`): `board_engine.js` runs each head-to-head board's own JavaScript in
  a Node sandbox, so weekly win chances, net category wins and playoff odds are the board's numbers.
* **News** (`news_live.js`): Google News, ESPN, CBS, Yahoo and RotoWire feeds, plus the official injury-report
  history from Project 1. An injury becomes games missed (stated timeline, or the historical median for that
  injury type), and the player is re-priced.
* **Usage limits** (`limiter.js`): per-visitor hourly and site-wide daily caps; Upstash Redis if configured.
* **Python version** (`assistant/agent.py`, `cli.py`, `mcp_server.py`): the same roto tools in Python, for the
  terminal or a Claude subscription over MCP (14-team roto only).

### Setup

Node 18 or later; no npm packages. You need an Anthropic-compatible key (an MIT Parley key works).

```bash
cp assistant/.env.example .env      # set ANTHROPIC_BASE_URL=https://parley.api.mit.edu and ANTHROPIC_API_KEY
node assistant/web/build_site.js    # writes public/: the draft room, the boards, the data
node assistant/web/dev_server.js    # http://localhost:3000
```

**Deploy on Vercel:** import the repo (framework "Other"; `vercel.json` sets the build), add
`ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY` as environment variables, and deploy. Optional: `APP_PASSWORD`,
`ANTHROPIC_MODEL` (default `claude-sonnet-5` on Parley), `TAVILY_API_KEY` / `BRAVE_API_KEY` / `EXA_API_KEY` for
web news search, and Upstash Redis for the limits (`RATE_LIMIT_PER_HOUR`, default 20; `DAILY_LIMIT`, default
200). Check `/api/health`: it should return `"ok": true`.

**Python, terminal:** `python3 -m pip install -r assistant/requirements.txt`, then `python3 -m assistant.cli`.
`python3 -m assistant.cli --tool bid_check --args '{"name":"Tyrese Maxey","price":45}'` runs one tool with no
key. MCP setup for Claude Code or the Claude desktop app: [assistant/README.md](assistant/README.md).

### Usage

Pick a league at the top (roto 14 or 12 teams; head-to-head 12, 14 or league 2). Use the board as in Project 1,
and ask the assistant in the panel on the right, or click the mic to ask out loud. **Fresh draft** clears the
league's sales; **Sample draft** records two rounds at start prices for a quick demo.

| Ask about | Example | Tools |
|---|---|---|
| A bid | "Is $45 too much for Tyrese Maxey?" | `bid_check`, `player_card` |
| Targets | "Best centers for me under $30?" | `find_targets` |
| A strategy | "What if I punt FT%?" | `punt_scenario`, then `set_category_weights` (roto) or `set_category_targets` (head-to-head) |
| Head-to-head plan | "Which build should I go for? What are my playoff odds?" | `list_builds`, `team_summary`, `standings` |
| News | "Jokic is out 2-3 weeks. What does that do to his value?" / "Any news on my roster?" | `rss_news`, `news_impact`, `roster_news`, `injury_history` |
| Trades | "Find me a trade where both teams gain" | `find_trades`, `evaluate_trade` |
| Recording | "Record Maxey to me for $45" | `record_sale`, `undo_sale` |

### Tests

```bash
node assistant/web/test_formats.js        # 5 leagues, head-to-head tools, draft round trips: 15/15
node assistant/web/board_parity_test.js   # roto tools vs the boards' own code: 8,930/8,930 values match
node assistant/web/test_server.js         # server, news parsing, limits, password: 10/10
python3 -m assistant.web.parity_test      # JavaScript tools vs Python tools: 180/180 cases
python3 -m assistant.tests.test_engine_parity   # Python engine vs the board
```

All run offline, with no key. The Python agent was also scored on 24 questions and 10 scripted conversations
with Claude ([assistant/eval/RESULTS.md](assistant/eval/RESULTS.md)); those sets were used while fixing bugs,
so they check for regressions rather than measure unseen performance.

### Limitations

Built on last season's data, so prices are not this season's. Trade ideas ignore positions and assume budgets
don't change. News comes from free feeds, and an injury estimate from a headline is rough. The draft is saved
in one browser, with no sync to a live draft platform and no push alerts. Voice uses the browser's speech
recognition (best in Chrome and Edge).

## Repo map

`src/` holds the scoring, features, models and injury text. `docs/` holds the five auction boards:
`index.html` (roto, 14 teams), `roto12.html`, `h2h.html`, `h2h14.html`, `h2h_league2.html`. `results/` holds
every output table and figure. `assistant/` is Project 2: `web/` (draft room, server agent, tools, tests),
`tools/` and `engine.py` (Python tools), `eval/` (evaluation). `api/` holds the Vercel functions.
